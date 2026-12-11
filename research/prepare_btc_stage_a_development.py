"""Rebuild the public Lighter BTC development tape with independently checked funding units."""
import argparse
import csv
from datetime import date, datetime, time, timezone
from decimal import Decimal, ROUND_CEILING, ROUND_FLOOR
import gzip
import hashlib
import io
import json
from pathlib import Path

from verify_btc_funding_coverage import HOUR, pinned_json, read_coverage, require

MICROS = 1_000_000
POLICY = {"absolutePaddingMicrosPerBtc": 1, "relativePaddingBpsOfFundingValue": 100, "maxSnapshotAgeUs": 15 * MICROS}
TICKER_FIELDS = ("exchange", "symbol", "timestamp", "local_timestamp", "funding_timestamp", "funding_rate",
                 "predicted_funding_rate", "open_interest", "last_price", "index_price", "mark_price")


def sha256(raw):
    return hashlib.sha256(raw).hexdigest()


def encode(value):
    return (json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n").encode()


def signed_public_funding(row):
    value = Decimal(row["value"])
    require(value.is_finite() and value >= 0 and row["direction"] in ("long", "short") and
            (row["rate"] != 0 or value == 0), "Inconsistent public funding direction, rate or value")
    return -value if row["direction"] == "long" else value


def funding_bounds(row):
    amount = signed_public_funding(row) * MICROS
    padding = Decimal(POLICY["absolutePaddingMicrosPerBtc"]) + abs(amount) * POLICY["relativePaddingBpsOfFundingValue"] / 10_000
    return {"lowMicrosPerBtc": str(int((amount - padding).to_integral_value(rounding=ROUND_FLOOR))),
            "highMicrosPerBtc": str(int((amount + padding).to_integral_value(rounding=ROUND_CEILING)))}


def causal_hourly_snapshots(rows, day_start):
    start = day_start * MICROS
    end = start + 24 * HOUR * MICROS
    boundary = start + HOUR * MICROS
    snapshots, previous, received = [], None, start - 1
    for count, row in enumerate(rows, 1):
        require(count <= 500_000 and row.get("exchange") == "lighter" and row.get("symbol") == "1" and
                None not in row, "Ticker sample exceeds its cap or differs in identity")
        publication, local = int(row["timestamp"]), int(row["local_timestamp"])
        require(start <= local < end and received <= local and 0 <= publication <= local, "Invalid ticker chronology")
        received = local
        while boundary < end and boundary <= local:
            require(previous is not None and 0 < boundary - int(previous["timestamp"]) <= POLICY["maxSnapshotAgeUs"],
                    f"Missing or stale pre-boundary index at {boundary // MICROS}")
            snapshots.append((boundary // MICROS, previous))
            boundary += HOUR * MICROS
        if row["index_price"] and row["mark_price"] and row["funding_rate"]:
            previous = row
    require(len(snapshots) == 23, "Incomplete intraday index boundary sample")
    return snapshots


def compare_snapshot(timestamp, tick, public):
    value = signed_public_funding(public)
    rate = public["rate"] / 100 * (1 if public["direction"] == "long" else -1)
    index = Decimal(tick["index_price"])
    mark = Decimal(tick["mark_price"])
    ticker_rate = Decimal(tick["funding_rate"])
    require(all(x.is_finite() for x in (ticker_rate, index, mark)) and index > 0 and mark > 0, "Invalid index or funding snapshot")
    require(abs(ticker_rate - rate) <= Decimal("1e-16") and -rate * index == value, f"Funding unit or rate mismatch at {timestamp}")
    return {"timestamp": timestamp, "publicationUs": int(tick["timestamp"]), "receivedUs": int(tick["local_timestamp"]),
            "signedPublicValuePerBtc": format(value, "f"), "indexPrice": tick["index_price"], "markPrice": tick["mark_price"],
            "markAbsoluteDifferencePerBtc": format(abs(-rate * mark - value), "f")}


def calibrate(samples, pin, funding, days=3):
    inventory, _ = pinned_json(samples, pin, 64 * 1024)
    require(inventory["schema"] == "algory-lighter-public-index-source-probe-v1", "Unsupported index sample inventory")
    tickers = [entry for entry in inventory["receipts"] if entry["file"].endswith(".csv.gz")]
    if days == 0:
        # Record the unavailability itself: every probed first-of-month date was refused, with its pinned response body.
        probes = inventory["receipts"]
        require(not tickers and probes, "Zero-day mode needs a probe inventory with only refused dates")
        for entry in probes:
            day = entry["file"].removesuffix(".unavailable.json")
            require(entry["file"].endswith(".unavailable.json") and date.fromisoformat(day).day == 1 and entry["status"] == 400 and
                    entry["url"] == f"https://datasets.tardis.dev/v1/lighter/derivative_ticker/{day.replace('-', '/')}/1.csv.gz",
                    "Unexpected index probe")
            path = samples.parent / entry["file"]
            require(path.is_file() and path.stat().st_size == entry["bytes"] <= 64 * 1024 and sha256(path.read_bytes()) == entry["sha256"],
                    "Index probe response differs from its pin")
        return []
    require(len(tickers) == days and len({entry["file"] for entry in tickers}) == days,
            "Expected three distinct monthly BTC ticker samples" if days == 3 else f"Expected exactly {days} monthly BTC ticker sample")
    boundaries = []
    for entry in sorted(tickers, key=lambda value: value["file"]):
        sample_date = date.fromisoformat(entry["file"].removesuffix(".csv.gz"))
        slug = sample_date.strftime("%Y/%m/%d")
        require(sample_date.day == 1 and entry["status"] == 200 and
                entry["url"] == f"https://datasets.tardis.dev/v1/lighter/derivative_ticker/{slug}/1.csv.gz", "Unexpected BTC ticker source")
        day_start = int(datetime.combine(sample_date, time(), timezone.utc).timestamp())
        require(all(day_start + h * HOUR in funding for h in range(1, 24)), "Ticker sample falls outside the development tape")
        path = samples.parent / entry["file"]
        require(path.is_file() and 0 < path.stat().st_size == entry["bytes"] <= 8 * 1024 * 1024, "Invalid compressed ticker sample size")
        raw = path.read_bytes()
        require(sha256(raw) == entry["sha256"], "Compressed ticker sample differs from its pin")
        with gzip.GzipFile(fileobj=io.BytesIO(raw)) as compressed:
            text = compressed.read(32 * 1024 * 1024 + 1)
        require(0 < len(text) <= 32 * 1024 * 1024, "Ticker sample exceeds its decoded byte limit")
        records = csv.DictReader(io.StringIO(text.decode("ascii"), newline=""))
        require(tuple(records.fieldnames or ()) == TICKER_FIELDS, "Unexpected ticker columns")
        boundaries.extend(compare_snapshot(t, tick, funding[t]) for t, tick in causal_hourly_snapshots(records, day_start))
    return boundaries


def aggregate(candles, rows):
    def price(value):
        require(Decimal(value).is_finite() and Decimal(value) > 0 and Decimal(value) * MICROS % 1 == 0, "Unsupported candle price precision")
        return format(Decimal(value).normalize(), "f")

    bars = []
    for i, funding in enumerate(rows):
        group = candles[12 * i:12 * (i + 1)]
        bars.append({"time": group[0]["openTime"], "open": price(group[0]["open"]), "high": price(max(c["high"] for c in group)),
                     "low": price(min(c["low"] for c in group)), "close": price(group[-1]["close"]), "funding": funding_bounds(funding)})
    return bars


def build(coverage, coverage_pin, candle_path, samples, sample_pin, index_days=3):
    require(index_days in (0, 1, 3), "Index corroboration uses three days, or one or zero explicitly labeled days")
    receipt, candles, rows = read_coverage(coverage, coverage_pin, candle_path)
    boundaries = calibrate(samples, sample_pin, {row["timestamp"]: row for row in rows}, index_days)
    bars = aggregate(candles, rows)
    tape = encode({"schema": "algory-btc-stage-a-tape-v1", "market": "lighter-btc-1", "window": receipt["window"], "bars": bars})
    bounds = {**POLICY, "claim": "sample-corroborated public funding value with modelling sensitivity; no account settlement qualification"}
    # The default three-day manifest is unchanged. A reduced sample is named in the claim and in its own field.
    reduced = {} if index_days == 3 else {"indexCorroboration": {"days": index_days, "policyDays": 3,
        "reason": "independent index archive starts after the other first-of-month dates in this window" if index_days
        else "independent index archive unavailable for every first-of-month date in this window"}}
    if index_days == 1:
        bounds["claim"] = "single-day sample-corroborated public funding value with modelling sensitivity; no account settlement qualification"
    elif index_days == 0:
        bounds["claim"] = "uncorroborated public funding value with modelling sensitivity; no independent index sample; no account settlement qualification"
    source = encode({"schema": "algory-lighter-btc-stage-a-development-source-v1", "scope": "historical-development-only",
                     "tapeSha256": sha256(tape), "coverageReceiptSha256": coverage_pin, "indexInventorySha256": sample_pin,
                     "fundingBounds": bounds, **reduced, "verifiedIndexBoundaries": boundaries,
                     "confirmationRead": False, "accountSettlementVerified": False})
    pads = []
    for funding, bar in zip(rows, bars, strict=True):
        amount = signed_public_funding(funding) * MICROS
        pads.append(max(Decimal(bar["funding"]["highMicrosPerBtc"]) - amount, amount - Decimal(bar["funding"]["lowMicrosPerBtc"])))
    return tape, source, {"hours": len(rows), "indexDays": index_days, "exactIndexMatches": len(boundaries),
                          "maxPublicationAgeUs": max((row["timestamp"] * MICROS - row["publicationUs"] for row in boundaries), default=None),
                          "markPriceExactMatches": sum(Decimal(row["markAbsoluteDifferencePerBtc"]) == 0 for row in boundaries),
                          "wholeWindowOneSideSensitivityQuotePerBtc": format(sum(pads) / MICROS, "f"),
                          "tapeSha256": sha256(tape), "sourceSha256": sha256(source)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("build", "verify"))
    parser.add_argument("coverage_receipt", type=Path)
    parser.add_argument("coverage_sha256")
    parser.add_argument("candles", type=Path)
    parser.add_argument("index_inventory", type=Path)
    parser.add_argument("index_sha256")
    parser.add_argument("directory", type=Path)
    parser.add_argument("--index-days", type=int, choices=(0, 1, 3), default=3,
                        help="1 or 0 only when fewer archived ticker days exist; the source manifest then records it")
    args = parser.parse_args()
    tape, source, result = build(args.coverage_receipt, args.coverage_sha256, args.candles, args.index_inventory, args.index_sha256,
                                 args.index_days)
    outputs = [(args.directory / "development-tape.json", tape), (args.directory / "development-source.json", source)]
    if args.action == "build":
        args.directory.mkdir()
        for path, payload in outputs:
            with path.open("xb") as file:
                file.write(payload)
    else:
        for path, payload in outputs:
            require(path.is_file() and path.stat().st_size == len(payload) and path.read_bytes() == payload, f"Rebuilt {path.name} differs")
    print(json.dumps(result))
