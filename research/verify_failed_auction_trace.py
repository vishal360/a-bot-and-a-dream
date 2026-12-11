"""Read-only, retrospective trace of the archived failed-auction development candidate."""
import hashlib
import json
import sqlite3
import subprocess
import uuid
import zipfile
from contextlib import closing
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
ARCHIVE = DATA / "funding-evidence/btc-stage-a-funded-candidate-family-20261205"
JOB = DATA / "item58-stage-a-job-PpQ8Mx"
REVIEW = DATA / "item58-stage-a-checkpoint-review.json"
PORTFOLIO = DATA / "item58-stage-a-checkpoint-portfolio.json"
REGISTRY = DATA / "research-trials.sqlite"
BUN = ROOT.parent / ".tools/bun-1.4.4/bun-windows-x64/bun.exe"
RULE = "btc-hourly-failed-auction-v1"
TRIAL = "e2f71c7c-ef25-b479-751e-5aba8b72f11c"


def check(condition, message):
    if not condition:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def canonical(data):
    return json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=False,
                      allow_nan=False).encode("utf8")


def registry_state():
    wal = REGISTRY.with_name(REGISTRY.name + "-wal")
    with closing(sqlite3.connect(REGISTRY.as_uri() + "?mode=ro", uri=True)) as db:
        count, = db.execute("SELECT COUNT(*) FROM trial_groups").fetchone()
    return {"trialGroups": count, "registrySha256": sha(REGISTRY.read_bytes()),
            "registryWalSha256": sha(wal.read_bytes()) if wal.exists() else None}


def readback(script, *args):
    result = subprocess.run([str(BUN), str(ROOT / "scripts" / script), *map(str, args)],
                            stdin=subprocess.DEVNULL, cwd=ROOT, capture_output=True, timeout=120)
    check(result.returncode == 0, result.stderr.decode(errors="replace"))
    return result.stdout


def trace():
    before = registry_state()
    bundle = ARCHIVE / "reproduction-complete.zip"
    bundle_hash = sha(bundle.read_bytes())
    check(bundle_hash == "41aac7f81ca38039ee5d8468e1b3bdba86aac82637f2a572af5d2e04d6ec39f2", "archive pin")
    report_path = ARCHIVE / "development-report.json"
    registry_path = ARCHIVE / "trial-registry-receipt.json"
    seal = json.loads(registry_path.read_bytes())
    plan = json.loads((ARCHIVE / "plan.json").read_bytes())
    engine = plan["engine"]
    proposal_bytes = (ARCHIVE / "proposal.json").read_bytes()
    proposal = json.loads(proposal_bytes)
    inputs = {v["ref"]: v["sha256"] for v in seal["inputs"]}
    plan_pin = inputs["plan.json"]
    check(set(proposal) == {"schema", "market", "family", "policy", "development", "confirmation"}, "proposal fields")
    check(canonical({**proposal, "engine": engine}) + b"\n" == (ARCHIVE / "plan.json").read_bytes(),
          "proposal does not reproduce the frozen plan")
    check(sha(canonical({k:v for k,v in engine.items() if k != "hash"})) == engine["hash"], "engine identity")
    check(seal["identity"]["engine"] == engine and seal["identity"]["membership"]["sourceSha256"] == plan_pin,
          "registered engine/family membership")
    expected_trial = uuid.UUID(sha(canonical({"schema":plan["schema"], "planSha256":plan_pin, "phase":"development"}))[:32])
    check(str(expected_trial) == seal["id"] == TRIAL, "deterministic development trial identity")
    source = json.loads((ARCHIVE / "development-source.json").read_bytes())
    check(source["tapeSha256"] == plan["development"]["sha256"] == inputs["development-tape.json"] and
          plan["development"]["sourceEvidenceSha256"] == inputs["development-source.json"], "development pins")
    rule_path = "src/btc-stage-a-candidates.ts"
    rationale_path = "docs/BTC_FUNDED_DEVELOPMENT.md"
    with zipfile.ZipFile(bundle) as z:
        rationale = z.read(rationale_path)
        paragraph, = [s for s in rationale.decode().splitlines() if s.startswith("- **Hourly failed auction.**")]
        rule_sources = {s["file"]:s["sha256"] for s in engine["sources"]}
        for member, expected in rule_sources.items():
            check(sha(z.read(member)) == expected == sha((ARCHIVE / "reproduction-checkout" / member).read_bytes()),
                  "frozen engine source: " + member)
        for name in [*inputs, "proposal.json", report_path.name, registry_path.name]:
            check(z.read((ARCHIVE / name).relative_to(ROOT).as_posix()) == (ARCHIVE / name).read_bytes(), name)
        for key, member in [("coverageReceiptSha256","stage-a-development-20260830-20261128-024925/coverage.json"),
                            ("indexInventorySha256","lighter-btc-index-samples-52dc1d25/sources.json")]:
            check(sha(z.read("data/funding-evidence/"+member)) == source[key], member)

    job = json.loads((JOB / "receipt.json").read_bytes())
    check(job["trialId"] == TRIAL and job["inputs"] == seal["inputs"] and job["registryReceiptSha256"] ==
          sha(registry_path.read_bytes()) and job["planSha256"] == plan_pin, "job/registry pins")
    for name, expected in inputs.items():
        check(sha((ARCHIVE / name).read_bytes()) == sha((JOB / "development" / name).read_bytes()) == expected, name)
    candidate, = [c for c in seal["candidates"] if c["strategyId"] == RULE]
    check([c["strategyId"] for c in seal["candidates"]] == proposal["family"], "frozen family order")
    check(candidate == job["candidate"] and candidate["params"] == {} and
          candidate["artifactHash"] == sha(canonical({"strategyId":RULE,"engine":engine["hash"]})), "strategy artifact")
    with closing(sqlite3.connect(REGISTRY.as_uri()+"?mode=ro",uri=True)) as db:
        row, = db.execute("SELECT identity,evaluation_hash,terminal,status FROM trial_groups WHERE id=?", (TRIAL,))
        check(json.loads(row[0]) == seal["identity"] and row[1] == job["evaluationHash"] == seal["evaluationHash"]
              and json.loads(row[2]) == seal["terminal"] and row[3] == "completed", "original trial")
        check(db.execute("SELECT role,ref,sha256 FROM trial_inputs WHERE group_id=? ORDER BY ordinal",(TRIAL,)).fetchall()
              == [(i["role"],i["ref"],i["sha256"]) for i in seal["inputs"]], "original registered inputs")
        cfg, artifact, params = db.execute("SELECT config_id,artifact_hash,params FROM trial_candidates WHERE "
                                            "group_id=? AND strategy_id=?", (TRIAL,RULE)).fetchone()
        check((cfg,artifact,json.loads(params)) == (candidate["configId"],candidate["artifactHash"],{}), "registered config")
    report_hash = sha(report_path.read_bytes())
    evaluation = json.loads(report_path.read_bytes())["evaluation"]
    evaluation_bytes = (JOB / "evaluation.json").read_bytes()
    check(evaluation == json.loads(evaluation_bytes) and sha(evaluation_bytes) == job["replayedEvaluationSha256"]
          and report_hash == seal["terminal"]["resultSha256"] == job["sealedReportSha256"], "sealed evaluation")
    check(job["newAdmissions"] == 0 and job["outcome"] == seal["terminal"]["outcome"] == "parked", "job disposition")
    scope = [JOB, job["jobId"], job["completedCheckpoint"], sha(evaluation_bytes)]
    review_bytes = readback("workbench-stage-a-job-review.ts", *scope)
    check(review_bytes == REVIEW.read_bytes(), "job-bound review byte replay")
    review = json.loads(review_bytes)
    check(review["candidate"] == candidate, "review candidate")
    preview = json.loads(readback("workbench-portfolio-preview.ts", "reviewed-job", *scope, REVIEW, sha(review_bytes)))
    retained = json.loads(PORTFOLIO.read_bytes())
    check(preview == retained["portfolio"], "portfolio readback")
    archived_job_pins = retained["before"]["jobFiles"]
    check(archived_job_pins == retained["after"]["jobFiles"], "portfolio job pins changed")
    for name in ("receipt.json", "evaluation.json", "checkpoints.sqlite"):
        check(sha((JOB / name).read_bytes()) == archived_job_pins[name], "portfolio job file: " + name)
    evaluated_rule, = [t for t in evaluation["trials"] if t["rule"] == RULE]
    required_scenarios = [
        {"costBps": s["cost"], **{k: s[k] for k in ("closedCycles", "excessCashMicros", "excessMatchedMicros", "passed")}}
        for s in evaluated_rule["scenarios"] if s["cost"] in (5, 10)
    ]
    check(required_scenarios == job["scenarios"], "receipt differs from sealed cost scenarios")
    packet, response = preview["packet"], preview["response"]
    check(packet["reviewReceiptSha256"] == sha(review_bytes) and packet["strategySha256"] == artifact and
          packet["trialId"] == TRIAL and response["disposition"] == "parked" and
          response["allocation"] == "no allocation from development evidence", "parked portfolio decision")
    decisions = [(d["candidate"],d["costBps"],d["reason"]) for d in packet["decisions"]]
    check(decisions == [(RULE,5,"cash-floor"),(RULE,10,"cash-floor")], "mandatory cost decisions")
    check(set(inputs) == {"plan.json","development-tape.json","development-source.json"} and
          seal["identity"]["refs"] == {}, "reassess provenance gap: registered refs have changed")
    after = registry_state()
    check(before == after, "registry changed")
    return {"schema":"algory-failed-auction-retrospective-trace-v1", "archiveSha256":bundle_hash,
            "rationale":{"member":rationale_path,"sha256":sha(rationale),"text":paragraph},
            "proposalSha256":sha(proposal_bytes),"planSha256":plan_pin,"ruleFile":rule_path,
            "ruleFileSha256":rule_sources[rule_path],"engineSha256":engine["hash"],"engineSourcesChecked":len(rule_sources),
            "sourceEvidenceSha256":inputs["development-source.json"],"tapeSha256":source["tapeSha256"],
            "coverageSha256":source["coverageReceiptSha256"],"indexInventorySha256":source["indexInventorySha256"],
            "trialId":TRIAL,"trialAdmittedAt":seal["admittedAt"],"registeredInputs":seal["inputs"],
            "registeredReferences":seal["identity"]["refs"],"candidate":candidate,"registryEvaluationHash":row[1],
            "jobId":job["jobId"],"jobReceiptSha256":sha((JOB/"receipt.json").read_bytes()),
            "completedCheckpoint":job["completedCheckpoint"],"evaluationFileSha256":sha(evaluation_bytes),
            "sealedReportSha256":report_hash,"jobReviewFileSha256":sha(review_bytes),
            "reviewerResponseSha256":review["responseSha256"],"portfolioResponseSha256":preview["responseSha256"],
            "portfolioEvidenceFileSha256":sha(PORTFOLIO.read_bytes()),"scenarios":job["scenarios"],
            "disposition":response["disposition"],"allocation":response["allocation"],
            "linkStatus":{"proposalToPlan":"content verified; proposal file digest not an admission input",
                          "rationaleToRule":"retrospective semantic match, not an admitted rationale digest",
                          "preAdmissionSpecApproval":"not evidenced; no approver receipt linking hypothesis and spec",
                          "planThroughPortfolio":"verified on development data; deterministic retrospective review"},
            "registryBefore":before,"registryAfter":after}


if __name__ == "__main__":
    print(json.dumps(trace(), indent=2))
