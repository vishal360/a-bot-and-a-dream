"""Independently reproduce a pinned Tardis depth pilot with exact rational pricing."""
import argparse
from bisect import bisect_left
from datetime import datetime, timezone
from fractions import Fraction
from hashlib import sha256
import json
from pathlib import Path

TICKS_PER_MS = 10_000
MICROS = 1_000_000
BASE_ATOMS = 100_000
EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(value):
    return sha256(value).hexdigest()


def receive_ticks(value):
    second, _, fraction = value[:-1].partition(".")
    elapsed = datetime.fromisoformat(second + "+00:00") - EPOCH
    return (elapsed.days * 86_400 + elapsed.seconds) * 10_000_000 + int(fraction.ljust(7, "0"))


def read_rows(raw):
    rows = []
    for index, line in enumerate(raw.decode().splitlines(), start=1):
        stamp, text = line.split(" ", 1)
        event = json.loads(text)
        require(event["channel"] == "order_book:1", "Unexpected Lighter channel")
        require(event["type"] == ("subscribed/order_book" if index == 1 else "update/order_book"), "Unexpected snapshot")
        ticks = receive_ticks(stamp)
        require(ticks >= event["timestamp"] * TICKS_PER_MS and (not rows or ticks >= rows[-1][0]), "Receipt clock differs")
        rows.append((ticks, event, {"line": index, "nonce": event["order_book"]["nonce"], "receivedAt": stamp,
                                    "publishedMs": event["timestamp"]}))
    return rows


def selected_books(rows, requested_indices, levels):
    bids, asks, views = {}, {}, {}
    last_nonce = None
    for index, (_, event, _) in enumerate(rows):
        data = event["order_book"]
        nonce = data["nonce"]
        require(last_nonce is None or (data["begin_nonce"] == last_nonce and nonce >= last_nonce), "Broken nonce chain")
        for book, key in ((bids, "bids"), (asks, "asks")):
            for row in data[key]:
                price, size = Fraction(row["price"]), Fraction(row["size"])
                require(price > 0 and size >= 0, "Invalid price or size")
                if size:
                    book[price] = size
                else:
                    book.pop(price, None)
        last_nonce = nonce
        if index in requested_indices:
            require(max(bids) < min(asks), "Crossed reference book")
            views[index] = (sorted(bids.items(), reverse=True)[:levels], sorted(asks.items())[:levels])
    return views


def ceil(value):
    return -(-value.numerator // value.denominator)


def rounded_cost(cash, filled, benchmark, sign):
    delta = sign * (cash - filled * benchmark * MICROS)
    num = abs(delta) * 10_000_000 / (filled * benchmark * MICROS)
    rounded = (num + Fraction(1, 2)).numerator // (num + Fraction(1, 2)).denominator
    return -rounded if delta < 0 else rounded


def fill_oracle(side, quantity, levels, mid, candle, fee_bps):
    requested = Fraction(quantity)
    remaining, gross = requested, Fraction(0)
    best = levels[0][0]
    for price, size in levels:
        if abs(price - best) > best / 200:
            break
        executed = min(size, remaining)
        gross += price * executed
        remaining -= executed
        if not remaining:
            break
    filled = requested - remaining
    if not filled:
        return {"side": side, "requested": quantity, "status": "no-depth", "filledAtoms": "0", "quoteMicros": "0",
                "feeMicros": "0", "costVsMidMilliBps": None, "costVsCandleMilliBps": None}
    quote = ceil(gross * MICROS) if side == "buy" else (gross * MICROS).__floor__()
    fee = ceil(gross * MICROS * fee_bps / 10_000)
    sign = 1 if side == "buy" else -1
    cash = quote + sign * fee
    return {"side": side, "requested": quantity, "status": "partial" if remaining else "filled",
            "filledAtoms": str(int(filled * BASE_ATOMS)), "quoteMicros": str(quote), "feeMicros": str(fee),
            "costVsMidMilliBps": rounded_cost(cash, filled, mid, sign),
            "costVsCandleMilliBps": None if candle is None else rounded_cost(cash, filled, candle, sign)}


def verify(report, book_bytes, candle_bytes):
    require(digest(book_bytes) == report["bookSha256"] and digest(candle_bytes) == report["candleSha256"], "Pilot input digests differ")
    rows = read_rows(book_bytes)
    ticks = [row[0] for row in rows]
    policy = report["policy"]
    boundaries = [report["from"] * TICKS_PER_MS, *ticks, report["to"] * TICKS_PER_MS]
    gaps = [b - a for a, b in zip(boundaries, boundaries[1:])]
    require(min(gaps) >= 0 and max(gaps) == int(report["maximumGap100ns"]), "Coverage interval differs")
    opens = {row["openTime"]: Fraction(str(row["open"])) for row in json.loads(candle_bytes)}
    report_decisions = report["decisions"]
    times = range(report["from"] + policy["decisionCadenceMs"], report["to"], policy["decisionCadenceMs"])
    require(list(times) == [item["timeMs"] for item in report_decisions], "Decision schedule differs")
    needed, schedules = set(), []
    for decision in times:
        previous = bisect_left(ticks, decision * TICKS_PER_MS) - 1
        if previous < 0 or decision - rows[previous][2]["publishedMs"] > policy["maxQuoteAgeMs"]:
            previous = None
        choices = []
        end = bisect_left(ticks, (decision + policy["deadlineAfterDecisionMs"]) * TICKS_PER_MS)
        for delay in policy["latencyMs"]:
            start = bisect_left(ticks, (decision + delay) * TICKS_PER_MS)
            index = next((i for i in range(start, end) if rows[i][2]["publishedMs"] > decision and
                          rows[i][0] - rows[i][2]["publishedMs"] * TICKS_PER_MS <= policy["maxQuoteAgeMs"] * TICKS_PER_MS), None)
            choices.append(index if previous is not None else None)
        needed |= {i for i in [previous, *choices] if i is not None}
        schedules.append((previous, choices))
    views = selected_books(rows, needed, policy["levels"])
    probes = 0
    for decision, (previous, choices) in zip(report_decisions, schedules):
        candle = opens.get(decision["timeMs"]) if decision["timeMs"] + 300_000 <= report["to"] else None
        require(candle == (None if decision["candleOpen"] is None else Fraction(str(decision["candleOpen"]))), "Candle pairing differs")
        if previous is None:
            require(decision["reference"] is None, "Unexpected reference")
            mid = None
        else:
            bids, asks = views[previous]
            require(decision["reference"] == {**rows[previous][2], "bid": float(bids[0][0]), "ask": float(asks[0][0])},
                    "Decision reference differs")
            mid = (bids[0][0] + asks[0][0]) / 2
        require([row["delayMs"] for row in decision["scenarios"]] == policy["latencyMs"], "Latency scenarios differ")
        for actual, observed in zip(decision["scenarios"], choices):
            expected = []
            if observed is not None:
                bids, asks = views[observed]
                expected = [fill_oracle(side, qty, asks if side == "buy" else bids, mid, candle, policy["feeBps"])
                            for side in policy["sides"] for qty in policy["orderQuantities"]]
            require(actual["source"] == (None if observed is None else rows[observed][2]), "First eligible quote differs")
            require(actual["fills"] == expected, "Exact IOC fill or cost differs")
            probes += len(expected)
    require(len(rows) == report["frames"] and rows[0][2] == report["first"] and rows[-1][2] == report["last"], "Source inventory differs")
    return {"frames": len(rows), "decisions": len(report_decisions), "hypotheticalProbes": probes}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    parser.add_argument("book", type=Path)
    parser.add_argument("candles", type=Path)
    parser.add_argument("expected_report_sha256")
    args = parser.parse_args()
    report = json.loads(args.report.read_bytes())
    report_pin = report.pop("reportSha256")
    require(report_pin == args.expected_report_sha256 and
            digest(json.dumps(report, separators=(",", ":"), sort_keys=True).encode()) == report_pin, "Pilot report differs from the external pin")
    print(json.dumps({"verified": True, "reportSha256": report_pin, **verify(report, args.book.read_bytes(), args.candles.read_bytes())}))


if __name__ == "__main__":
    main()
