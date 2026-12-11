"""Admissibility upper bounds from the complete November 28-December 8 development clock audits."""
from datetime import datetime, timedelta, timezone
from itertools import groupby
from pathlib import Path

from verify_btc_funding_coverage import pinned_json, require

DATA = Path(__file__).resolve().parents[1] / "data"
START = datetime(2026, 11, 28, tzinfo=timezone.utc)
INPUTS = [
    ("lighter-free-depth-week-20261128-20261204", "9c79af410d21cb92acc310401d59a3132b1dd2fb38770b96bb5f24531beb59da", 168),
    ("lighter-free-depth-20261205", "984a01c625e22a5a3bb71a0e980cf284ec91e8e956f933aa91dbee190a70671d", 24),
    ("lighter-free-depth-20261206-20261208", "9155d10bcf29c94a338c91bceea9eb9e6e1f4ae06644414f94895f8bfac67c0f", 72),
]


def intervals(flags):
    index = 0
    for passed, group in groupby(flags):
        count = sum(1 for _ in group)
        if passed:
            yield count, index
        index += count


def main():
    scheduled, clean, cutoffs, gap_ok = [], [], [], []
    for directory, pin, hours in INPUTS:
        audit, _ = pinned_json(DATA / directory / "clock-and-nonce-audit-v2.json", pin, 1 << 20)
        require(audit["schema"] == "algory-lighter-depth-range-clock-audit-v2" and audit["market"] == 1
                and audit["authority"]["developmentOnly"] is True and len(audit["hours"]) == hours,
                "Unexpected development audit")
        policy = audit["policy"]
        require(policy == {"decisionCadenceNs": 300_000_000_000, "earlierEndpointNs": 30_000_000_000,
                           "maxPublicationAgeNs": 1_500_000_000, "maxReceiptGapNs": 1_500_000_000}, "Policy mismatch")
        for row in audit["hours"]:
            hour = START + timedelta(hours=len(scheduled))
            require((row["date"], row["hour"]) == (hour.date().isoformat(), hour.hour), "Calendar gap or overlap")
            rows = row["decisions"]
            require([r["timeMs"] for r in rows] == [int(hour.timestamp()) * 1000 + 300_000 * j for j in range(1, 13)]
                    and all(r["usableClockAndNonce"] is (not r["reasons"]) for r in rows), "Unexpected cutoff clock")
            cutoffs.extend(r["usableClockAndNonce"] for r in rows)
            scheduled.append(all(r["usableClockAndNonce"] for r in rows))
            gap_ok.append(row["state"] == "available" and row["maxReceiptGapNs"] <= policy["maxReceiptGapNs"])
            # A passing hour can still lack an independently corroborated cross-file join.
            clean.append(scheduled[-1] and row["state"] == "available" and not row["issues"]
                         and row["maxReceiptGapNs"] <= policy["maxReceiptGapNs"])
    for name, flags in [("all-twelve-cutoffs", scheduled), ("plus-full-hour-clock-and-nonce-checks", clean)]:
        spans = list(intervals(flags))
        length = max(n for n, _ in spans)
        print(name, f"{sum(flags)}/{len(flags)} hours", "longest", length)
        for n, i in spans:
            if n == length:
                print("  longest UTC [start,end):", START + timedelta(hours=i), START + timedelta(hours=i + n))
        for n in (24, 25):
            print(f"  {n}h hour-aligned windows:", sum(max(0, length - n + 1) for length, _ in spans),
                  "/", len(flags) - n + 1)

    gap_run = max(length for length, _ in intervals(gap_ok))
    witness_width = gap_run + 1
    print(f"Receipt-gap criterion: {sum(gap_ok)}/{len(gap_ok)} source hours pass; longest run {gap_run}.")
    print(f"0/{len(gap_ok) - witness_width + 1} consecutive {witness_width}-hour blocks pass.")
    print(f"Every interval of at least {witness_width + 1} hours contains a failing full hour, at any start time.")

    # Source hours own decisions in (start, end]; this includes starts between
    # UTC hours without dropping a window that crosses a source-file boundary.
    runs = list(intervals(cutoffs))
    for hours in (24, 25):
        width = hours * 12
        starts = [slot for length, first in runs for slot in range(first, first + length - width + 1)]
        count = len(starts)
        print(f"{hours}h five-minute-aligned scheduled windows: {count}/{len(cutoffs) - width + 1}")
        # For a shifted start, a refusal in a partial edge hour can fall
        # outside the window. Reject here only on fully contained source hours.
        survivors = sum(all(clean[(slot + 11) // 12:(slot + width) // 12]) for slot in starts)
        print("  surviving fully contained source-hour checks (upper bound):", survivors)
        for length, first in runs:
            if length >= width:
                start = START + timedelta(minutes=5 * first)
                last = start + timedelta(minutes=5 * (length - width))
                print("  eligible starts (scheduled checks only), first and last UTC:", start, last)


if __name__ == "__main__":
    main()
