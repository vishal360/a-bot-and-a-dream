"""Measure native-snapshot receipt spans in the three pinned complete Tardis development days."""
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

from audit_lighter_raw_holds import DATES, day_ms, raw_frames, verify_raw_inventory
from collect_lighter_free_depth import bind_file
from probe_lighter_raw_holding_ioc import DEADLINE_NS, decision_frames
from verify_btc_funding_coverage import pinned_json, require
from verify_lighter_book_state_parity import MAX_AGE_NS, MILLISECOND_NS, replay

ARCHIVE = Path(__file__).resolve().parents[1] / "data/btc-trade-flow-full-denominator-20261206"
PLAN = "705b08bd7fb6184592dbd22358f4996e8edaa23dfe25e9f3e91f0d26771df45b"
INVENTORY = "db7f5253dcecfd03b97482a9d07a9cf14b3705d846ca2d6ff65252ea130827c0"
ADMISSION = "0f7e3ad7d2ef5d4b337a482425d21353d81adfeef768e672dccbf8aac1fd4070"


def receipt_utc(ns):
    second, fraction = divmod(ns, 10**9)
    return datetime.fromtimestamp(second, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S") + f".{fraction:09d}Z"


def measure(day, pages, prior):
    spans = []

    def observe(root, frame):
        if frame.kind == "snapshot":
            spans.append({"root": root, "firstReceiptNs": frame.receipt_ns, "snapshotNonce": frame.nonce,
                          "messages": 0})
        span = spans[-1]
        span["lastReceiptNs"] = frame.receipt_ns
        span["lastNonce"] = frame.nonce
        span["messages"] += 1

    start = day_ms(day) * MILLISECOND_NS
    end = start + 86_400 * 10**9
    # Retain the pinned audit's requested-state count without evaluating the intents.
    schedule = {row[key] * 1000: {"reference": None, "candidates": []}
                for row in prior["paths"] for key in ("decisionUs", "exitUs")
                if row[key] * 1000 + DEADLINE_NS <= end}
    requested = set()
    frames = decision_frames(raw_frames(ARCHIVE, day, pages), schedule, requested)
    _, summary = replay(frames, requested, start, end, by_receipt=True, on_rooted=observe)
    require(summary == prior["rawReplay"], f"{day}: replay counts differ from pinned admission audit")
    require(len(spans) == summary["snapshotRoots"] and
            sum(s["messages"] for s in spans) == len(spans) + summary["rootedUpdates"], "Missing rooted frames")
    for span in spans:
        span["durationNs"] = span["lastReceiptNs"] - span["firstReceiptNs"]
        span["firstReceiptUtc"] = receipt_utc(span["firstReceiptNs"])
        span["lastReceiptUtc"] = receipt_utc(span["lastReceiptNs"])
    best = max(spans, key=lambda s: s["durationNs"])
    return {"slices": len(pages), "decodedBytes": sum(p["bytes"] for p in pages), "rawReplay": summary,
            "roots": spans, "longestRoot": best["root"], "longestDurationNs": best["durationNs"]}


def main():
    proposal, _ = pinned_json(ARCHIVE / "plan.json", PLAN, 64 * 1024)
    require(all(proposal["prefixMinutes"][day] == 1440 for day in DATES), "Incomplete development days")
    pages = verify_raw_inventory(ARCHIVE, proposal, PLAN, INVENTORY)
    prior, _ = pinned_json(ARCHIVE / "admission-with-partials.json", ADMISSION, 128 * 1024)
    require(prior["rawInventorySha256"] == INVENTORY, "Admission audit uses another inventory")
    with ProcessPoolExecutor(max_workers=len(DATES)) as pool:
        runs = {day: pool.submit(measure, day, [p for p in pages if p["date"] == day], prior["days"][day])
                for day in DATES}
        days = {day: run.result() for day, run in runs.items()}
    receipt = {"schema": "algory-tardis-native-snapshot-receipt-spans-v1", "marketId": 1, "days": days,
               "metric": "last accepted receipt minus native snapshot receipt on one strict replay root",
               "maximumReceiptGapNs": MAX_AGE_NS, "maximumPublicationAgeNs": MAX_AGE_NS,
               "planSha256": PLAN, "rawInventorySha256": INVENTORY, "admissionWithPartialsSha256": ADMISSION,
               "authority": {"developmentOnly": True, "admissionAuthorized": False, "strategyScored": False}}
    output = ARCHIVE / "native-snapshot-receipt-spans.json"
    print(output, bind_file(output, receipt))


if __name__ == "__main__":
    main()
