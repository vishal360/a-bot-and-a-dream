"""Verify the two retained runs of the offline shadow veto crash-gap fixture."""

import argparse
from contextlib import closing
from datetime import timedelta
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import sys

if __package__:
    from .verify_shadow_counterfactual_fixture import (
        CONSUMER, canonical, digest, instant, match_fields, require, unique_keys,
    )
else:
    from verify_shadow_counterfactual_fixture import (
        CONSUMER, canonical, digest, instant, match_fields, require, unique_keys,
    )


DEFAULT_DIRECTORY = (Path(__file__).resolve().parents[1] / "data" /
                     "item66-shadow-veto-crash-gap")
RESERVED = "2026-01-01T00:00:00.100Z"
DECIDED = "2026-01-01T00:00:01.000Z"
STAGE = "usage-committed-before-decision-write"


def parse(raw):
    if isinstance(raw, bytes):
        raw = raw.decode("utf-8")
    return json.loads(raw, object_pairs_hook=unique_keys)


def regular(path):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and
            not getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT,
            f"expected an ordinary fixture file: {path.name}")
    return path


def pinned_json(directory, name, pin):
    raw = regular(directory / name).read_bytes()
    require(len(raw) <= 16 * 1024 and hashlib.sha256(raw).hexdigest() == pin,
            f"{name} byte length or digest mismatch")
    return parse(raw)


def check_usage(directory, receipt, reservation_id):
    path = regular(directory / "usage.sqlite")
    for suffix in ("-wal", "-shm", "-journal"):
        require(not os.path.lexists(str(path) + suffix), "unexpected SQLite sidecar")
    raw = path.read_bytes()
    require(raw.startswith(b"SQLite format 3\0") and raw[18:20] == b"\x01\x01",
            "expected rollback-mode SQLite")
    scope = receipt["scope"]
    require(hashlib.sha256(raw).hexdigest() == scope["snapshotSha256"], "usage.sqlite digest mismatch")
    match_fields(scope, {"role": "shadow-crash-fixture", "from": "2026-01-01T00:00:00.000Z",
                         "to": DECIDED}, "usageReceipt.scope")
    require(instant(scope["from"]) <= instant(RESERVED) < instant(scope["to"]),
            "reservation outside the cost receipt window")

    uri = path.as_uri() + "?mode=ro&immutable=1"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA trusted_schema=OFF")
        table = db.execute("SELECT type, sql FROM sqlite_master WHERE name='agent_model_attempts'").fetchone()
        require(table and table["type"] == "table" and table["sql"].upper().startswith("CREATE TABLE "),
                "missing raw attempts table")
        rows = db.execute("""
            SELECT id, day, created_at, provider, model, role, policy_version, rate,
                   reserved_micros, outcome, usage, estimated_micros
            FROM agent_model_attempts LIMIT 2
        """).fetchall()
    require(path.read_bytes() == raw, "usage.sqlite changed during readback")
    require(len(rows) == 1, "expected exactly one raw attempt")
    row = rows[0]
    require(row["id"] == reservation_id and row["day"] == RESERVED[:10] and row["created_at"] == RESERVED
            and row["provider"] == "gemini" and row["role"] == scope["role"] and row["outcome"] == "response",
            "raw attempt identity or outcome mismatch")
    require(row["model"] == "fixture" and row["policy_version"] == "fixture-v1", "unexpected fixture model or policy")
    tokens, rate = parse(row["usage"]), parse(row["rate"])
    require(canonical(tokens) == canonical({"prompt": 3, "output": 4, "thoughts": 0, "cached": 0}),
            "unexpected raw token counts")
    fixture_rate = {"inputMicrosPerMillion": 1_000_000, "outputMicrosPerMillion": 1_000_000,
                    "cachedMicrosPerMillion": 0, "reserveMicros": 10}
    require(canonical(rate) == canonical(fixture_rate) and row["reserved_micros"] == rate["reserveMicros"],
            "invalid stored rate or reservation")
    weighted = tokens["prompt"] * rate["inputMicrosPerMillion"] + tokens["output"] * rate["outputMicrosPerMillion"]
    estimate = (weighted + 999_999) // 1_000_000
    require(estimate == 7 and type(row["estimated_micros"]) is int and row["estimated_micros"] == estimate,
            "raw charge differs from the seven-micro token estimate")

    attempt = {"id": reservation_id, "createdAt": RESERVED, "provider": row["provider"], "model": row["model"],
               "policyVersion": row["policy_version"], "outcome": row["outcome"], "usage": tokens,
               "rate": rate, "estimatedMicros": estimate}
    match_fields(receipt, {"schema": "algory-shadow-model-cost-receipt-v1", "attempts": [attempt],
                           "currency": "USD", "unpriced": 0, "costMicros": str(estimate),
                           "billedCostVerified": False}, "usageReceipt")
    require(receipt["sha256"] == digest({k: v for k, v in receipt.items() if k != "sha256"}),
            "usage receipt digest mismatch")
    return estimate


def verify_run(directory, run, interrupted):
    ready = run["ready"]
    require(ready["stage"] == STAGE, "incorrect ready stage")
    pair = pinned_json(directory, "pair.json", ready["pairSha256"])
    transport = pinned_json(directory, "transport.json", ready["transportSha256"])
    response = pinned_json(directory, "response.bin", ready["responseSha256"])
    match_fields(pair, {"schema": CONSUMER + "-pair-v1", "deterministic": "allow", "decidedAt": DECIDED,
                        "protocolSha256": hashlib.sha256(b"crash-gap-fixture-v1").hexdigest(),
                        "pairId": "veto"}, "pair")
    reservation = ready["reservationId"]
    require(re.fullmatch(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", reservation),
            "invalid reservation id")
    match_fields(transport, {"schema": CONSUMER + "-transport-v1", "reservationId": reservation,
                             "reservedAt": RESERVED, "pairSha256": ready["pairSha256"],
                             "delivery": {"responseSha256": ready["responseSha256"], "delayMs": 899}},
                 "transport")
    require(response == {"action": "block"}, "fixture response differs from block")
    estimate = check_usage(directory, run["usageReceipt"], reservation)

    code, signal = run["termination"]["code"], run["termination"]["signal"]
    if interrupted:
        require((code is None and signal == "SIGKILL") or
                (type(code) is int and code != 0 and signal is None), "expected interrupted termination")
        require(not os.path.lexists(directory / "decision.json") and run["decisionSha256"] is None
                and run["consumption"] == "unknown", "interrupted decision or consumption claim")
        match_fields(run, {"decisionRefusal": "No persisted fixture decision; response consumption is unknown",
                           "chargeAsDecisionRefusal": "Fixture decision identity mismatch"}, "interrupted")
    else:
        require(type(code) is int and code == 0 and signal is None, "expected successful completion")
        decision = pinned_json(directory, "decision.json", run["decisionSha256"])
        match_fields(decision, {"schema": CONSUMER + "-record-v1", "scope": "fixture-only",
                                "pairId": pair["pairId"], "protocolSha256": pair["protocolSha256"],
                                "deterministic": pair["deterministic"], "pairSha256": ready["pairSha256"],
                                "transportSha256": ready["transportSha256"], "reservationId": reservation,
                                "reservedAt": RESERVED, "decidedAt": DECIDED, "model": response["action"],
                                "effectiveAction": "block", "consumedResponseSha256": ready["responseSha256"]},
                     "decision")
        completed_at = instant(decision["observedCompletedAt"])
        duration = timedelta(milliseconds=transport["delivery"]["delayMs"])
        require(completed_at == instant(RESERVED) + duration and completed_at < instant(DECIDED),
                "decision completion differs from delivery time")
        require(run["consumption"] == "verified-block", "unexpected completed consumption claim")
    return {"costMicros": str(estimate), "consumption": run["consumption"]}


def verify(directory):
    directory = Path(directory).absolute()
    require(directory.resolve(strict=True) == directory, "expected a direct fixture directory")
    evidence = parse(regular(directory / "evidence.json").read_bytes())
    match_fields(evidence, {"schema": "btc-shadow-veto-crash-gap-v1", "fixtureOnly": True}, "evidence")
    summary = {"verified": True}
    for name in ("interrupted", "completed"):
        run_dir = directory / name
        require(run_dir.resolve(strict=True) == run_dir and run_dir.is_dir(), f"expected fixture directory: {name}")
        summary[name] = verify_run(run_dir, evidence[name], name == "interrupted")
    interrupted, completed = (evidence[name]["ready"] for name in ("interrupted", "completed"))
    require(interrupted["reservationId"] != completed["reservationId"], "reservation reused across runs")
    for pin in ("pairSha256", "responseSha256"):
        require(interrupted[pin] == completed[pin], f"runs disagree on {pin}")
    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", nargs="?", type=Path, default=DEFAULT_DIRECTORY)
    try:
        print(json.dumps(verify(parser.parse_args().directory), sort_keys=True))
    except (OSError, sqlite3.Error, ValueError, KeyError, TypeError, AttributeError) as error:
        sys.exit(f"verification failed: {error}")
