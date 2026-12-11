"""Independently recount a frozen hourly dip family's opportunity blocks from the pinned tape."""
import argparse
from decimal import Decimal
import hashlib
import json
from pathlib import Path

from statistics import median

# rule: (minimum close-to-close fall in bps, funding condition)
RULES = {
    "btc-hourly-dip-funding-v1": (50, "nonnegative"),
    "btc-hourly-dip-price-v1": (50, None),
    "btc-hourly-dip-funding-relief-v1": (25, "at-least-prior-24-median"),
    "btc-hourly-dip-shallow-price-v1": (25, None),
    # (None: a close above the six prior hourly highs)
    "btc-hourly-breakout6-funding-v1": (None, "at-least-prior-24-median"),
    "btc-hourly-breakout6-price-v1": (None, None),
    # (negative: a close above the prior N hourly highs)
    "btc-hourly-breakout3-funding-v1": (-3, "at-least-prior-24-median"),
    "btc-hourly-breakout3-price-v1": (-3, None),
    # ("squeeze": an up-close after the 6 prior hours spanned at most 40% of the 24 prior hours' range)
    "btc-hourly-squeeze-funding-v1": ("squeeze", "at-least-prior-24-median"),
    "btc-hourly-squeeze-price-v1": ("squeeze", None),
    # ("strong": close in the top fifth of a range at least the median of the 24 prior ranges)
    "btc-hourly-strong-close-funding-v1": ("strong", "at-least-prior-24-median"),
    "btc-hourly-strong-close-price-v1": ("strong", None),
}
FAMILIES = (["btc-hourly-dip-funding-v1", "btc-hourly-dip-price-v1"],
            ["btc-hourly-dip-funding-relief-v1", "btc-hourly-dip-shallow-price-v1"],
            ["btc-hourly-breakout6-funding-v1", "btc-hourly-breakout6-price-v1"],
            ["btc-hourly-breakout3-funding-v1", "btc-hourly-breakout3-price-v1"],
            ["btc-hourly-squeeze-funding-v1", "btc-hourly-squeeze-price-v1"],
            ["btc-hourly-strong-close-funding-v1", "btc-hourly-strong-close-price-v1"])


def pinned(path, digest):
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != digest:
        raise SystemExit(f"{path.name}: SHA-256 mismatch")
    return json.loads(raw)


def closed_cycles(hours, rule):
    """Decision at close i, flat: the close fell by the rule's bps and its funding condition holds."""
    drop, condition = RULES[rule]
    squeeze, strong = drop == "squeeze", drop == "strong"
    lookback = 0 if squeeze or strong else 6 if drop is None else -drop if drop < 0 else 0
    long_at_open, held = [], None
    def span(rows):
        return max(row[2] for row in rows) - min(row[3] for row in rows)

    for i, (close, funding, high, low) in enumerate(hours):
        long_at_open.append(held is not None)
        if held is not None:
            if i - held >= 3:
                held = None
        elif i >= 24 and ((high - low > 0 and (high - low) >= median(r[2] - r[3] for r in hours[i - 24:i]) and
                           (close - low) * 5 >= (high - low) * 4) if strong
                          else (span(hours[i - 6:i]) * 10 <= span(hours[i - 24:i]) * 4 and close > hours[i - 1][0]) if squeeze
                          else close > max(row[2] for row in hours[i - lookback:i]) if lookback
                          else close * 10_000 <= hours[i - 1][0] * (10_000 - drop)):
            prior = [row[1] for row in hours[i - 24:i]]
            if (condition is None or (condition == "nonnegative" and funding >= 0) or
                    (condition == "at-least-prior-24-median" and funding >= median(prior))):
                held = i
    return sum(1 for a, b in zip(long_at_open, long_at_open[1:]) if a and not b)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("plan_sha256")
    parser.add_argument("opportunities_sha256")
    args = parser.parse_args()
    plan = pinned(args.directory / "plan.json", args.plan_sha256)
    report = pinned(args.directory / "opportunities.json", args.opportunities_sha256)
    tape = pinned(args.directory / "development-tape.json", plan["development"]["sha256"])
    if plan["family"] not in FAMILIES or report["planSha256"] != args.plan_sha256 or tape["window"] != plan["development"]["window"]:
        raise SystemExit("Plan, report and tape scope differ")
    bars = tape["bars"]
    start = tape["window"]["fromMs"]
    if [b["time"] for b in bars] != [start + i * 3_600_000 for i in range(2160)]:
        raise SystemExit("Expected 2,160 contiguous hours")
    hours = [(int(Decimal(b["close"]) * 1_000_000), int(b["funding"]["lowMicrosPerBtc"]), int(Decimal(b["high"]) * 1_000_000),
              int(Decimal(b["low"]) * 1_000_000)) for b in bars]
    expected = []
    for offset in range(0, len(hours), 720):
        expected.append({"fromMs": start + offset * 3_600_000, "toMs": start + (offset + 720) * 3_600_000,
                         "candidates": [{"rule": r, "closedCycles": (n := closed_cycles(hours[offset:offset + 720], r)),
                                         "at75Percent": n * 3 // 4} for r in plan["family"]]})
    if expected != report["blocks"]:
        raise SystemExit("Independent counts differ from the sealed preview")
    for rule in plan["family"]:
        counts = [c["closedCycles"] for b in expected for c in b["candidates"] if c["rule"] == rule]
        at75 = [n * 3 // 4 for n in counts]
        print(f"{rule}: {counts}; blocks at or above 25: {sum(n >= 25 for n in counts)}/3; "
              f"at 75%: {at75}, {sum(n >= 25 for n in at75)}/3")


if __name__ == "__main__":
    main()
