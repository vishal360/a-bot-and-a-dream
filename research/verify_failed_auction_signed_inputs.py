"""Read back the original signed BTC fixture without opening any archived SQLite store."""

import json
import shutil
import sqlite3
import subprocess
import tempfile
from contextlib import closing
from pathlib import Path


from verify_failed_auction_trace import DATA, REGISTRY, canonical, check, sha

ARCHIVE = DATA / "item58-btc-spec-approval-bmtfsp58"
FIXTURE = ARCHIVE / "fixture-iD9rQ7"
# Independent receipt from the original approval drill, including issuer and trial ID.
EVIDENCE_SHA256 = "03ad58da35211b16bf9288fe51d6505235749be7459ccdbb69deb3eb5a4bd247"


def _verified_bytes(path, expected):
    data = path.read_bytes()
    check(sha(data) == expected, f"SHA-256 mismatch: {path.name}")
    return data


def _copy_store(workspace, scratch, name):
    # Preserve committed WAL frames. SQLite may build a fresh shared-memory index
    # in scratch; it never receives a path into the retained workspace.
    source = workspace / name
    target = Path(scratch) / name
    shutil.copyfile(source, target)
    wal = workspace / (name + "-wal")
    if wal.exists():
        shutil.copyfile(wal, target.with_name(name + "-wal"))
    return closing(sqlite3.connect(target.as_uri() + "?mode=ro", uri=True))


def protected_state():
    """Hash protected file bytes and count operator trial groups on a private database copy."""
    stage_a = DATA / "funding-evidence/btc-stage-a-funded-candidate-family-20261205"
    archives = ("trial-registry-receipt.json", "plan.json", "proposal.json", "development-report.json")
    wal = REGISTRY.with_name(REGISTRY.name + "-wal")
    pins = {"main": sha(REGISTRY.read_bytes()), "wal": sha(wal.read_bytes()) if wal.exists() else None}
    with tempfile.TemporaryDirectory() as scratch:
        with _copy_store(REGISTRY.parent, scratch, REGISTRY.name) as db:
            count, = db.execute("SELECT COUNT(*) FROM trial_groups").fetchone()
    return {"archivedArtifacts": {file: sha((stage_a / file).read_bytes()) for file in archives},
            "operatorRegistry": {"pins": pins, "trialCount": count}}


def verify_signed_inputs():
    """Return {pins, spec, trialId} after verifying the retained development fixture."""
    evidence = json.loads(_verified_bytes(ARCHIVE / "evidence.json", EVIDENCE_SHA256))
    accepted = evidence["accepted"]
    workspace = FIXTURE / "ws"
    sentinel = json.loads((workspace / "workbench.json").read_bytes())
    check(sentinel["workspaceId"] == accepted["workspaceId"]
           and sentinel["approvalKey"] == accepted["issuer"], "workspace or issuer mismatch")

    proposal_pin = evidence["btcHypothesisDocumentSha256"]
    spec_pin = evidence["frozenBtcSpecificationSha256"]
    approval_pin = evidence["beforeAdmission"]["approvalFileSha256"]
    _verified_bytes(FIXTURE / "hypothesis.json", proposal_pin)
    spec = json.loads(_verified_bytes(FIXTURE / "spec.json", spec_pin))
    approval = json.loads(_verified_bytes(FIXTURE / "approval.json", approval_pin))
    plan = json.loads((FIXTURE / "frozen-plan.json").read_bytes())
    plan_pin = sha(canonical(plan))
    refs = [{"id": "fixture:btc-proposal", "sha256": proposal_pin},
            {"id": "fixture:btc-spec", "sha256": spec_pin}]
    check(spec["proposalSha256"] == proposal_pin and plan["references"] == refs,
           "frozen document references mismatch")
    check(plan_pin == evidence["approvedJobPlanSha256"] == approval["planSha256"],
           "approved plan mismatch")
    hypothesis_pin = approval["hypothesisSha256"]
    check(plan["hypothesisSha256"] == hypothesis_pin, "approved hypothesis mismatch")

    body = {"schema": "synthetic-job-approval-v1", "workspaceId": sentinel["workspaceId"],
            "run": plan["run"], "hypothesisSha256": hypothesis_pin, "planSha256": plan_pin,
            "cutoff": approval["cutoff"]}
    verify = """
const {createPublicKey, verify} = require('node:crypto');
const [der, message, signature] = process.argv.slice(1);
const key = createPublicKey({key: Buffer.from(der, 'hex'), format: 'der', type: 'spki'});
if (key.asymmetricKeyType !== 'ed25519' ||
    !verify(null, Buffer.from(message, 'hex'), key, Buffer.from(signature, 'hex'))) process.exit(1);
"""
    subprocess.run(["node", "-e", verify, sentinel["approvalKey"], canonical(body).hex(),
                    approval["signature"]], check=True)
    decision_pin = sha(canonical({**body, "signature": approval["signature"]}))
    check(decision_pin == evidence["signedDecisionSha256"], "signed decision mismatch")
    refs.extend([{"id": "fixture:approved-hypothesis", "sha256": hypothesis_pin},
                 {"id": "fixture:approved-plan", "sha256": plan_pin},
                 {"id": "fixture:approval-decision", "sha256": decision_pin}])

    trial_id = accepted["trialId"]
    with tempfile.TemporaryDirectory() as scratch:
        with _copy_store(workspace, scratch, "jobs.sqlite") as jobs:
            (job_id, submitted, raw), = jobs.execute("SELECT job_id, submitted_at, request FROM job_requests")
            request = json.loads(raw)
            hypothesis = request["hypothesis"]
            check(job_id == accepted["jobId"] and submitted == accepted["submittedAt"] < approval["cutoff"]
                   and request["workspaceId"] == body["workspaceId"] and request["run"] == plan["run"]
                   and request["approval"] == approval and hypothesis["references"] == refs,
                   "submitted job mismatch")
            check(sha(canonical({**hypothesis, "references": []})) == hypothesis_pin,
                   "submitted hypothesis mismatch")
        with _copy_store(workspace, scratch, "trials.sqlite") as registry:
            trials = registry.execute("SELECT id, status, admitted_at FROM trial_groups").fetchall()
            check(trials == [(trial_id, "completed", accepted["admittedAt"])], "closed trial mismatch")
            rows = registry.execute(
                "SELECT ref, sha256 FROM trial_inputs WHERE group_id=? AND role='reference' ORDER BY ordinal",
                (trial_id,),
            ).fetchall()
            check(rows == [("reference:" + ref["id"], ref["sha256"]) for ref in refs],
                   "registered trial references mismatch")

    return {
        "pins": {"btcHypothesisDocumentSha256": proposal_pin, "frozenBtcSpecificationSha256": spec_pin,
                 "approvedHypothesisSha256": hypothesis_pin, "approvedJobPlanSha256": plan_pin,
                 "approvalFileSha256": approval_pin, "signedDecisionSha256": decision_pin},
        "spec": spec,
        "trialId": trial_id,
    }
