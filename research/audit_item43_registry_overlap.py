"""Read-only, as-of-admission comparison of registered development windows and candle lineage."""
import hashlib
import json
import sqlite3
from contextlib import closing
from pathlib import Path

from audit_item43_attempt_scope import CAMPAIGN, DATA, PLAN, RECEIPT, pinned, require

COVERAGE = DATA / "funding-evidence/stage-a-development-20260830-20261128-024925/coverage.json"
MANIFEST = DATA / "btc-roadmap/btc-5m-20260830-20261128-sealed-034918/manifest.json"
ATTEMPTS = DATA / "item43-development-attempt-scope/evidence.json"
ATTEMPTS_PIN = "1a510f342b4db515a9dd99de55287c943661c5533d307bc152f7763f570eda2b"
QUERY = """SELECT seq,id,status,kind,evaluation_hash,identity,terminal FROM trial_groups
           WHERE lane='history-walkforward' AND seq<=? ORDER BY seq"""


def digest(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def census(cutoff):
    """One SQLite read transaction: groups, normalized candidate rows and source inputs."""
    result = []
    with closing(sqlite3.connect((DATA / "research-trials.sqlite").as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        for g in db.execute(QUERY, (cutoff,)):
            identity = json.loads(g["identity"])
            candidates = [dict(ordinal=c["ordinal"], strategyId=c["strategy_id"], configId=c["config_id"],
                               artifactHash=c["artifact_hash"], params=json.loads(c["params"]))
                          for c in db.execute("SELECT * FROM trial_candidates WHERE group_id=? ORDER BY ordinal", (g["id"],))]
            inputs = [dict(row) for row in db.execute(
                "SELECT ordinal,role,ref,sha256,bytes,count FROM trial_inputs WHERE group_id=? ORDER BY ordinal", (g["id"],))]
            for key, values in (("candidates", candidates), ("inputs", inputs)):
                require(identity[key] == {"count": len(values), "sha256": digest(values)}, f"Unbound {key}: {g['seq']}")
            require(g["evaluation_hash"] == identity["evaluationHash"], "Evaluation identity mismatch")
            result.append(dict(seq=g["seq"], trialId=g["id"], kind=g["kind"], status=g["status"],
                               outcome=json.loads(g["terminal"])["outcome"], inputDigest=identity["inputDigest"],
                               evaluationHash=g["evaluation_hash"], engineHash=identity["engine"]["hash"],
                               config=identity["config"], candidates=candidates, inputs=inputs))
    return result


def compare(target, other, target_source, other_source):
    """Half-open clock comparison; a temporal intersection alone never establishes common data."""
    if not other or not target:
        return "window-unknown", None
    start = max(target["fromMs"], other["fromMs"])
    end = min(target["toMs"], other["toMs"])
    if start >= end:
        return "disjoint", None
    common = {"fromMs": start, "toMs": end}
    if other_source is None or target_source is None or target_source != other_source:
        return "clock-overlap-source-unresolved", common
    return "shared-candle-source", common


def audit():
    receipt = json.loads(pinned(CAMPAIGN / "trial-registry-receipt.json", RECEIPT))
    prior = json.loads(pinned(ATTEMPTS, ATTEMPTS_PIN))
    groups = census(receipt["seq"])
    require([(g["trialId"], g["evaluationHash"], g["candidates"]) for g in groups] ==
            [(g["trialId"], g["evaluationHash"], g["candidates"]) for g in prior["groups"]], "Development census changed")
    target = groups[-1]
    require(target["trialId"] == receipt["id"] and target["outcome"] == "parked", "Wrong target")
    plan = json.loads(pinned(CAMPAIGN / "plan.json", PLAN))
    dev = plan["development"]
    target_inputs = {i["role"]: i["sha256"] for i in target["inputs"]}
    require(target_inputs == {"stage-a-plan": PLAN, "stage-a-source": dev["sourceEvidenceSha256"],
                              "stage-a-tape": dev["sha256"]}, "Unbound Stage A inputs")
    source = json.loads(pinned(CAMPAIGN / "development-source.json", target_inputs["stage-a-source"]))
    coverage = json.loads(pinned(COVERAGE, source["coverageReceiptSha256"]))
    candles = coverage["candles"]
    manifest = json.loads(pinned(MANIFEST, candles["sourceManifestSha256"]))
    registered_window = target["config"]["stageAWindow"]
    window = {k: registered_window[k] for k in ("fromMs", "toMs")}
    n = candles["count"]
    require(window == coverage["window"] == dev["window"] == {k: manifest["range"][k] for k in window}
            and registered_window["phase"] == "development" and registered_window["market"] == plan["market"] == "lighter-btc-1"
            and source["tapeSha256"] == dev["sha256"] and source["scope"] == "historical-development-only"
            and coverage["marketId"] == manifest["market"]["marketId"] == 1 and manifest["market"]["symbol"] == "BTC"
            and manifest["resolution"] == "5m" and manifest["range"]["interval"] == "[from, to)"
            and manifest["status"] == "sealed" and manifest["allExpectedPresent"] is True
            and manifest["klines"]["sha256"] == candles["sha256"] and manifest["klines"]["count"] == n
            and manifest["counts"]["returnedUniqueBuckets"] == n and manifest["counts"]["missingBuckets"] == 0
            and window["toMs"] - window["fromMs"] == n * 300000, "Broken development candle lineage")
    common_source = (candles["sha256"], candles["sourceManifestSha256"])
    rows = []
    for group in groups:
        config = group["config"]
        sample = config.get("sample", config.get("stageAWindow", {}))
        span = {k: sample[k] for k in ("fromMs", "toMs")} if {"fromMs", "toMs"} <= sample.keys() else None
        inputs = {i["role"]: i for i in group["inputs"]}
        lineage = None
        if group["trialId"] == target["trialId"]:
            lineage = common_source
        elif "lighter-candles" in inputs and "lighter-candle-manifest" in inputs:
            c = inputs["lighter-candles"]
            m = inputs["lighter-candle-manifest"]
            if (c["sha256"], m["sha256"], c["count"]) == (sample.get("candleSha256"), sample.get("manifestSha256"), n):
                lineage = (c["sha256"], m["sha256"])
        verdict, intersection = compare(window, span, common_source, lineage)
        rows.append(dict(seq=group["seq"], trialId=group["trialId"], window=span, intersection=intersection,
                         relationship=verdict, sharedCandleCount=n if verdict == "shared-candle-source" and span == window else None,
                         admissionKind=group["kind"], status=group["status"], outcome=group["outcome"], inputDigest=group["inputDigest"],
                         evaluationHash=group["evaluationHash"], engineHash=group["engineHash"], inputs=group["inputs"],
                         configIds=[c["configId"] for c in group["candidates"]], retryOf=config.get("retryOf")))
    required = [{"trialId": r["trialId"], "configId": c} for r in rows if r["intersection"] for c in r["configIds"]]
    declared = [{"trialId": target["trialId"], "configId": c["configId"]} for c in target["candidates"]]
    missing = [m for m in required if m not in declared]
    original, retry = groups[1:3]
    require(retry["config"]["retryOf"] == original["trialId"] and original["evaluationHash"] != retry["evaluationHash"]
            and rows[1]["configIds"] == rows[2]["configIds"], "Retry identity changed")
    unresolved = any(r["relationship"] in ("window-unknown", "clock-overlap-source-unresolved") for r in rows)
    return dict(scope="read-only historical development snapshot through funded admission", throughSequence=receipt["seq"],
                registryQuery=QUERY, targetTrialId=target["trialId"], receiptSha256=RECEIPT, previousCensusSha256=ATTEMPTS_PIN,
                planSha256=PLAN, sourceSha256=dev["sourceEvidenceSha256"], coverageSha256=source["coverageReceiptSha256"],
                candleManifestSha256=common_source[1], candleSha256=common_source[0], candleSource=manifest["source"],
                comparisons=rows, unresolvedWindowOrCandleSource=unresolved, missingFromFundedFamily=missing,
                fundedFamilyCoversRegisteredOverlap=not missing and not unresolved,
                unverified=["Common funding or index observations across screens: no corresponding inputs on boundary screens.",
                            "Identical normalized scoring rows or fills: common upstream candles do not establish either.",
                            "Qualification for exact-retry exemption: linked configuration repeat has different engine and evaluation hashes."])


if __name__ == "__main__":
    print(json.dumps(audit(), indent=2))
