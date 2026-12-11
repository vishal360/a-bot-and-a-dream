"""Paired latency sensitivity on all scheduled December 6-8 development cutoffs."""
from collections import Counter
import json

from attribute_lighter_cutoff_ioc import REPORT, REPORT_SHA
from replay_lighter_book_ioc_pairs import REQUESTED_ATOMS, leg
from verify_btc_funding_coverage import pinned_json, require

PLAN_SHA = "f4def314e76607eb8aad0b44fcc8fd92d4ba7e1f5916900dd519e86f32940604"
QUOTES_SHA = "4ccb642a6ac1373799bdecdf534ac88a75ed73c64985ae09b4f54ed899af5a34"


def main():
    baseline, _ = pinned_json(REPORT, REPORT_SHA, 1 << 20)
    plan, _ = pinned_json(REPORT.with_name("plan.json"), PLAN_SHA, 1 << 20)
    quotes, _ = pinned_json(REPORT.with_name("quotes.json"), QUOTES_SHA, 2 << 20)
    require(quotes["planSha256"] == baseline["planSha256"] == PLAN_SHA and
            baseline["quotesSha256"] == QUOTES_SHA, "Quote/plan lineage differs")
    rows = baseline["observations"]
    start, end = plan["fromMs"], plan["toMs"]
    calendar = list(range(start + 300_000, end + 1, 300_000))
    require([row["timeMs"] for row in rows] == plan["probeTimesMs"] == calendar and len(rows) == 864,
            "Fixed-cutoff calendar differs")
    hours = {hour["hourStartMs"]: hour for hour in quotes["hours"]}
    require(list(hours) == list(range(start, end, 3_600_000)), "Incomplete projected hours")
    for delay in (300, 700, 1500):
        for side in ("buy", "sell"):
            counts, changed = Counter(), Counter()
            for row in rows:
                t = row["timeMs"]
                old = row["sides"][side]
                if row["depthReasons"]:
                    status, within, fill, reason = "unavailable", None, None, "depth-refused"
                else:
                    probe = leg(t, side, REQUESTED_ATOMS, delay, hours, {t: None}, (start, end))
                    status, fill, reason = probe["status"], probe["fill"], probe["reason"]
                    within = probe.get("withinMidCostBps", {}).get("5")
                if delay == 700:
                    require((status, within, fill, reason) == (old["status"], old["within5Bps"], old["fill"], old["reason"]),
                            f"Baseline differs at {t} {side}")
                passed = status == "filled" and within is True
                prior_pass = old["status"] == "filled" and old["within5Bps"] is True
                if passed != prior_pass:
                    changed["gained" if passed else "lost"] += 1
                label = ("fullWithin5" if passed else "fullOutside5") if status == "filled" else status
                counts[label] += 1
            print(json.dumps({"delayMs": delay, "side": side, "scheduled": len(rows), "counts": counts,
                              "gainedVs700": changed["gained"], "lostVs700": changed["lost"]}, sort_keys=True))


if __name__ == "__main__":
    main()
