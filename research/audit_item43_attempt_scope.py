"""Join retained Stage A bootstrap records to the development registry. No scoring or tape reads."""
import hashlib
import json
import sqlite3
from contextlib import closing
from pathlib import Path

DATA = Path(__file__).resolve().parents[1] / "data"
CAMPAIGN = DATA / "funding-evidence/btc-stage-a-funded-candidate-family-20261205"
PLAN = "2a22a22d556bcfe49a6932ca66c7f860bdefc733af988773c4490b42eb75ae9e"
REPORT = "79d58620ab2513ae047871fbf88760bfc1f780f5fff6f98935e8cb6cea8714af"
RECEIPT = "57ad8a650357fe45992c12f41ef06e44ae8a213b332c547c8c955c69aa02c09b"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def pinned(path, digest):
    raw = path.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == digest, f"Hash mismatch: {path.name}")
    return raw


def development_groups(db, cutoff):
    groups = []
    for row in db.execute("""SELECT seq, id, status, terminal, candidate_count, evaluation_hash,
                                    json_extract(identity, '$.config') AS config
                             FROM trial_groups WHERE seq <= ? AND lane = 'history-walkforward'
                             AND kind = 'execution' ORDER BY seq""", (cutoff,)):
        members = [dict(configId=c["config_id"], strategyId=c["strategy_id"], ordinal=c["ordinal"],
                        artifactHash=c["artifact_hash"], params=json.loads(c["params"]))
                   for c in db.execute("SELECT * FROM trial_candidates WHERE group_id=? ORDER BY ordinal", (row["id"],))]
        require(len(members) == row["candidate_count"], "Registry candidate count mismatch")
        config = json.loads(row["config"])
        terminal = json.loads(row["terminal"])
        groups.append(dict(seq=row["seq"], trialId=row["id"], status=row["status"], outcome=terminal["outcome"],
                           resultSha256=terminal.get("resultSha256"), evaluationHash=row["evaluation_hash"],
                           retryOf=config.get("retryOf"), sample=config.get("sample", config.get("stageAWindow")),
                           candidates=members))
    return groups


def audit():
    plan = json.loads(pinned(CAMPAIGN / "plan.json", PLAN))
    report = json.loads(pinned(CAMPAIGN / "development-report.json", REPORT))
    receipt = json.loads(pinned(CAMPAIGN / "trial-registry-receipt.json", RECEIPT))
    pins = {s["file"]: s["sha256"] for s in plan["engine"]["sources"]}
    for name in ("src/btc-stage-a.ts", "research/btc_trial_statistics.py"):
        pinned(CAMPAIGN / "reproduction-checkout" / name, pins[name])
    source = json.loads(pinned(CAMPAIGN / "development-source.json", plan["development"]["sourceEvidenceSha256"]))
    coverage = json.loads(pinned(DATA / "funding-evidence/stage-a-development-20260830-20261128-024925/coverage.json",
                                 source["coverageReceiptSha256"]))
    require(coverage["window"] == plan["development"]["window"] and source["tapeSha256"] == report["tapeSha256"]
            == plan["development"]["sha256"], "Development source mismatch")
    trial_id = receipt["id"]
    require(report["trialId"] == trial_id and report["phase"] == "development" and report["planSha256"] == PLAN
            and receipt["identity"]["membership"] == {"mode": "enumerated", "sourceSha256": PLAN},
            "Development identity mismatch")
    uri = (DATA / "research-trials.sqlite").as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute("BEGIN")
        groups = development_groups(db, receipt["seq"])
        inputs = dict(db.execute("SELECT role,sha256 FROM trial_inputs WHERE group_id=?", (trial_id,)))
    target = groups[-1]
    require(target["trialId"] == trial_id and target["resultSha256"] == REPORT and target["outcome"] == "parked"
            and target["evaluationHash"] == report["evaluationHash"] == receipt["evaluationHash"]
            and target["candidates"] == receipt["candidates"]
            and inputs == {i["role"]: i["sha256"] for i in receipt["inputs"]}
            and inputs == {"stage-a-plan": PLAN, "stage-a-tape": report["tapeSha256"],
                           "stage-a-source": plan["development"]["sourceEvidenceSha256"]}, "Registry binding mismatch")
    family = plan["family"]
    trials = report["evaluation"]["trials"]
    require([c["strategyId"] for c in target["candidates"]] == family == [t["rule"] for t in trials],
            "Family membership mismatch")
    requests = []
    for candidate, trial in zip(target["candidates"], trials, strict=True):
        require([s["cost"] for s in trial["scenarios"]] == [2, 5, 10], "Unexpected cost grid")
        for scenario in trial["scenarios"]:
            blocks = [7, 14] if scenario["cost"] == 5 else []
            for block, interval in zip(blocks, scenario["intervals"], strict=True):
                w = interval["worker"]
                settings = dict(confidenceBps=10000 - 500 // len(family), meanBlockPeriods=block, replications=5000,
                                seed=plan["policy"]["seed"], minimumPeriods=90, minimumTrades=25)
                require(w["inputSha256"] == interval["inputSha256"] and w["bootstrap"] == settings
                        and w["periods"] == 90 and w["periodMs"] == 86400000 and w["status"] == "estimated"
                        and w["closedRoundTrips"] == scenario["closedCycles"] and set(w["intervals"]) == {"flat", "fundedHold"},
                        "Worker binding mismatch")
                requests.append(dict(configId=candidate["configId"], costBps=scenario["cost"], meanBlockDays=block,
                                     inputSha256=w["inputSha256"], confidenceBps=settings["confidenceBps"]))
    require(len(set(r["inputSha256"] for r in requests)) == len(requests), "Duplicate worker request")
    for group in groups:
        group["inBootstrapFamily"] = group["trialId"] == trial_id
        sample = group["sample"]
        group["sharesDevelopmentCandles"] = group["inBootstrapFamily"] or (
            sample.get("candleSha256") == coverage["candles"]["sha256"] and
            all(sample.get(k) == v for k, v in coverage["window"].items()))
    return dict(planSha256=PLAN, reportSha256=REPORT, receiptSha256=RECEIPT, throughRegistrySequence=receipt["seq"],
                enginePins={k: pins[k] for k in ("src/btc-stage-a.ts", "research/btc_trial_statistics.py")},
                registeredDevelopmentRows=sum(len(g["candidates"]) for g in groups), groups=groups,
                correctionDenominator=len(family), requests=requests, globalErrorControlVerified=False)


if __name__ == "__main__":
    print(json.dumps(audit(), indent=2))
