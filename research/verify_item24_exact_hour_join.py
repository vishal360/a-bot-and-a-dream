"""Offline Item 24: bind published exact-hour replay evidence to retained public funding reads."""
import hashlib
import json
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path

from verify_btc_funding_coverage import HOUR, ROOT_URL, pinned_json, project_hourly, require

DATA = Path(__file__).resolve().parents[1] / "data"
AZURE = DATA / "verified-evidence/roadmap-operator-kit/azure-hour-ad59441a"
FUNDING = DATA / "funding-evidence"
START = 1796374800
END = START + HOUR
# Retained independently in docs/BTC_OPERATOR_RUNBOOK.md and docs/LIGHTER_FUNDING_EVIDENCE.md.
ARCHIVE_PINS = {
    "status.json": "2a4495e9e293ad3713542054a9afb61af1e6cd3a7b96f142ca8f2f6067b926ec",
    "archive-audit.json": "4d0238cb13f5e50046988cf74e57b82f778e59647ca0d1b342c5170f14dbd449",
    "watch.json": "62777a3aadbefa3803914efc5dd8ae979b38a08f867030448f68bfe3d6d38d61",
}
CONTINUITY = FUNDING / "btc-public-continuity-20261128T0000Z-20261209T2100Z.json"
CONTINUITY_PIN = "7055dbfc20ca8b7e381f24942a39dd7f232e16373628b0be6cf842daa732779b"
BUNDLES = {
    "02adc7bf3f4b93c2d24d5da9aab5d0efd6b45afe5bb357269cdd2f59f88d25ff": "btc-public-history-20261203T1600Z-20261204T0900Z",
    "0dc1dcedd1bfa39c58be532d5566407a0714163375214f2f9c2fdf36de6b7779": "lighter-btc-week-20261128-20261205",
    "730289071b264859b7aa3f597aa32d898976fab8e58b139ecd22560719647f57": "btc-public-history-20261204T0900Z-20261205T1200Z",
    "7cbc57a66148913d7c902ef1c265291ab876dff0ebe9063b781e85533b4e0d69": "btc-public-full-reread-20261209T2202Z",
}


def digest(obj, sort=False):
    return hashlib.sha256(json.dumps(obj, separators=(",", ":"), sort_keys=sort,
                                     ensure_ascii=False).encode()).hexdigest()


def pinned(path, pin):
    return pinned_json(path, pin, 2 * 1024 * 1024)[0]


def utc(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat()


def verify_window(status, audit, watch):
    require(status["state"] == "verified", "Recorder did not pass")
    bounds = (START * 1000, END * 1000)
    for report in (status, watch):
        require((report["targetStartMs"], report["targetEndMs"]) == bounds, "Wrong target hour")
    require(watch["sourceSha256"] == ARCHIVE_PINS["status.json"] and
            watch["state"] == watch["recorderState"] == "verified" and watch["diskReplayVerified"] is True,
            "Watch did not verify pinned recorder")
    replay = status["replay"]
    require(replay["digest"] == audit["reportSha256"] ==
            digest({k: v for k, v in audit.items() if k != "reportSha256"}, sort=True),
            "Replay audit digest mismatch")
    coverage, = audit["coverage"]
    window = coverage["coverageWindow"]
    require(coverage["identity"] == "BTC:1:p1:s5" and
            window == dict(fromMs=bounds[0], toMs=bounds[1], coveredByOneQualifiedRun=True) and
            coverage["gaps"]["bookAndStats"]["count"] == 0, "Exact qualified coverage missing")
    entries = audit["captures"]["entries"]
    require(len(entries) == replay["qualifiedCaptures"] == audit["integrity"]["qualified"] and
            sum(c["frames"] for c in entries) == replay["archivedFrames"] ==
            status["counts"]["accepted"] == watch["counts"]["accepted"], "Archive counts differ")
    return {"directory": AZURE.relative_to(DATA.parent).as_posix(), "sha256": ARCHIVE_PINS,
            "reportSha256": audit["reportSha256"], "state": status["state"], "window": window,
            "acceptedFrames": replay["archivedFrames"], "qualifiedCaptures": len(entries),
            "watchCheckedAt": watch["checkedAt"], "archiveRawReplayRepeatedLocally": False}


def read_bundle(source):
    pin = source["manifestSha256"]
    directory = FUNDING / BUNDLES[pin]
    manifest = pinned(directory / "manifest.json", pin)
    raw, size = pinned_json(directory / "response.json", manifest["responseSha256"], 2 * 1024 * 1024)
    history = pinned(directory / "history.json", manifest["historySha256"])
    a, b, seen = (source[k] for k in ("from", "to", "observedAt"))
    url = f"{ROOT_URL}&start_timestamp={a-HOUR}&end_timestamp={b+HOUR}&count_back=0"
    market = {"marketId": 1, "symbol": "BTC"}
    require(manifest["source"] == url and manifest["request"] == {**market, "from": a, "to": b}
            and manifest["observedAt"] == seen and seen >= b + HOUR and manifest["responseBytes"] == size
            and manifest["settlementVerified"] is False, "Manifest scope or maturity differs")
    rows = project_hourly(raw, a, b)
    canonical = {"version": 1, "market": market, "resolution": "1h", "from": a, "to": b,
                 "observedAt": seen, "source": url, "rows": rows}
    require(all(history[k] == v for k, v in canonical.items()) and len(rows) == manifest["rows"] ==
            source["coveredHours"] and digest(canonical) == history["sourceDigest"] ==
            source["sourceDigest"] == manifest["sourceDigest"], "Normalized history differs from raw")
    proof = {"directory": directory.relative_to(DATA.parent).as_posix(), "manifestSha256": pin,
             "url": url, **{k: manifest[k] for k in ("responseSha256", "historySha256", "sourceDigest")}}
    return proof, {row["timestamp"]: row for row in raw["fundings"] if a <= row["timestamp"] <= b}


def verify_observation(hour, raw, index, seen, pin):
    require(raw["timestamp"] == hour == index["timestamp"], "Wrong funding boundary")
    require(seen >= hour + HOUR, "Immature row")
    require(Decimal(raw["value"]) * 10**8 == int(index["valueE8"]) and
            raw["direction"] == index["direction"], "Public amount or payer changed")
    return {**raw, "manifestSha256": pin, "observedAt": seen, "observedUtc": utc(seen),
            "ageSeconds": seen - hour}


def funding():
    continuity = pinned(CONTINUITY, CONTINUITY_PIN)
    require((continuity["marketId"], continuity["symbol"], continuity["unit"]) ==
            (1, "BTC", "1e-8-usdc-per-btc"), "Wrong funding market or units")
    boundary_rows = [r for r in continuity["rows"] if START <= r["timestamp"] <= END]
    require([r["timestamp"] for r in boundary_rows] == [START, END], "Missing or duplicate boundary")
    sources = [s for s in continuity["sources"] if s["from"] <= END and s["to"] >= START]
    require(len(sources) == len(BUNDLES) and {s["manifestSha256"] for s in sources} == BUNDLES.keys(),
            "Contributing sources differ")
    proofs = []
    observations = {START: [], END: []}
    for source in sources:
        proof, rows = read_bundle(source)
        proofs.append(proof)
        seen, pin = source["observedAt"], source["manifestSha256"]
        require(seen <= continuity["asOf"], "Future observation")
        for index in boundary_rows:
            t = index["timestamp"]
            if t in rows:
                observations[t].append(verify_observation(t, rows[t], index, seen, pin))
    boundaries = []
    for index in boundary_rows:
        t = index["timestamp"]
        reads = sorted(observations[t], key=lambda r: r["observedAt"])
        require([{k: r[k] for k in ("observedAt", "manifestSha256")} for r in reads] ==
                index["observations"], "Observation lineage differs")
        rates = {r["rate"] for r in reads}
        require(len(rates) == 1 and len(reads) >= 2, "Missing repeat or raw rate revision")
        boundaries.append({"timestamp": t, "utc": utc(t), "valueE8": index["valueE8"],
                           "payer": index["direction"], "rawRate": reads[0]["rate"],
                           "firstToLastSeconds": reads[-1]["observedAt"] - reads[0]["observedAt"],
                           "observedRevisions": 0, "observations": reads, "priorEligibleInventory": "unknown"})
    return {"continuityPath": CONTINUITY.relative_to(DATA.parent).as_posix(), "continuitySha256": CONTINUITY_PIN,
            "asOfUtc": utc(continuity["asOf"]), "valueE8Unit": continuity["unit"],
            "maturitySeconds": HOUR, "sources": proofs, "boundaries": boundaries}


def refusal(check, reason):
    try:
        check()
    except ValueError as exc:
        if str(exc) == reason:
            return reason
        raise
    raise ValueError("Negative control unexpectedly accepted: " + reason)


def verify():
    status, audit, watch = [pinned(AZURE / name, ARCHIVE_PINS[name])
                            for name in ("status.json", "archive-audit.json", "watch.json")]
    archive = verify_window(status, audit, watch)
    history = funding()
    opening, closing = history["boundaries"]
    # Catalog-pinned genuine failed December 3 Windows interval.
    failed = pinned(DATA / "verified-evidence/btc-archive-probes/c361bbca-c31f-46b5-8551-db9d3c2acd2d/status.json",
                    "446b9f3a1a2bb8caf4ea4ed6d2ca4c12c0761b26f5f318a79b756640e85a40af")
    wrong_row = closing["observations"][0]
    negatives = {
        "failedInterval": refusal(lambda: verify_window(failed, audit, watch), "Recorder did not pass"),
        "shiftedTarget": refusal(lambda: verify_window({**status, "targetStartMs": END*1000}, audit, watch),
                                 "Wrong target hour"),
        "closingRowForOpening": refusal(lambda: verify_observation(START, wrong_row, opening,
                                         wrong_row["observedAt"], wrong_row["manifestSha256"]), "Wrong funding boundary"),
        "normalizedBytesForRaw": refusal(lambda: pinned(FUNDING / BUNDLES[wrong_row["manifestSha256"]] /
                                          "history.json", next(s["responseSha256"] for s in history["sources"]
                                          if s["manifestSha256"] == wrong_row["manifestSha256"])),
                                         "Digest mismatch for history.json"),
    }
    return {"schema": "item24-exact-hour-public-funding-join-v1", "publicBoundaryJoin": "passed",
            "archive": archive, "publicFunding": history, "halfOpenEventBoundaries": [START],
            "throughClosingValuationBoundaries": [START, END],
            "inventoryRule": "Each public boundary requires eligible inventory immediately before that instant. "
                             "Neither account inventory nor ordering of same-time fills is observed.",
            "interpretation": "Retrospective same-endpoint reads; no evidence these values were available in-window.",
            "settlementVerified": False, "venueRevisionDeadlineKnown": False, "item24Complete": False,
            "registry": "Not applicable: offline public-data verification, no scored trial.",
            "negativeControls": negatives}


if __name__ == "__main__":
    result = verify()
    raw = (json.dumps(result, indent=2) + "\n").encode()
    output = DATA / "item24-exact-hour-join/receipt.json"
    output.parent.mkdir(exist_ok=True)
    try:
        with output.open("xb") as file:
            file.write(raw)
    except FileExistsError:
        require(output.read_bytes() == raw, "Existing receipt differs; refusing overwrite")
    print(output, hashlib.sha256(raw).hexdigest())
