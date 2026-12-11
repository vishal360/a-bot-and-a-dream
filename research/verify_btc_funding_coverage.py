"""Independently check pinned public funding responses against the development candle clock."""
import argparse
import hashlib
import json
from pathlib import Path
import re
from decimal import Decimal
from statistics import median

HOUR = 3600
FIVE_MINUTES_MS = 300_000
SHA = re.compile(r"[0-9a-f]{64}")
MAGNITUDE = re.compile(r"[0-9]+(?:\.[0-9]{1,18})?")
ROOT_URL = "https://mainnet.zklighter.elliot.ai/api/v1/fundings?market_id=1&resolution=1h"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def pinned_json(path, pin, limit):
    require(isinstance(pin, str) and SHA.fullmatch(pin), "Missing independent SHA-256")
    require(path.is_file() and 0 < path.stat().st_size <= limit, f"Missing or oversized {path.name}")
    raw = path.read_bytes()
    require(0 < len(raw) <= limit and hashlib.sha256(raw).hexdigest() == pin, f"Digest mismatch for {path.name}")
    return json.loads(raw, parse_float=Decimal), len(raw)


def project_hourly(raw, start, end):
    require(raw.get("code") == 200 and raw.get("resolution") == "1h" and
            isinstance(raw.get("fundings"), list) and len(raw["fundings"]) <= 750, "Invalid funding response")
    projected = {}
    for row in raw["fundings"]:
        t = row["timestamp"]
        require(type(t) is int and t >= 0 and t % HOUR == 0 and t not in projected and
                row["direction"] in ("long", "short") and all(isinstance(row[key], str) and
                len(row[key]) <= 60 and MAGNITUDE.fullmatch(row[key]) for key in ("value", "rate")), "Invalid or duplicate raw funding row")
        projected[t] = {key: row[key] for key in ("timestamp", "value", "direction")}
    times = sorted(t for t in projected if start <= t <= end)
    require(times == list(range(start, end + HOUR, HOUR)), "Incomplete raw funding clock")
    return [projected[t] for t in times]


def verify_page(root, meta, directory, start, end):
    require(meta["directory"] == directory and meta["from"] == start and meta["to"] == end and meta["rows"] == 720,
            "Funding page boundaries or order differ")
    path = root / directory
    manifest, _ = pinned_json(path / "manifest.json", meta["manifestSha256"], 8192)
    source = f"{ROOT_URL}&start_timestamp={start - HOUR}&end_timestamp={end + HOUR}&count_back=0"
    require(manifest["schema"] == "algory-lighter-public-funding-bundle-v1" and manifest["source"] == source and
            manifest["request"] == {"marketId": 1, "symbol": "BTC", "from": start, "to": end} and
            manifest["observedAt"] >= end + HOUR and manifest["rows"] == 720 and manifest["settlementVerified"] is False,
            "Funding manifest scope differs")
    raw, length = pinned_json(path / "response.json", manifest["responseSha256"], 2 * 1024 * 1024)
    history, _ = pinned_json(path / "history.json", manifest["historySha256"], 256 * 1024)
    rows = project_hourly(raw, start, end)
    require(length == manifest["responseBytes"] and manifest["sourceDigest"] == meta["sourceDigest"] == history["sourceDigest"] and
            history["rows"] == rows and history["from"] == start and history["to"] == end and history["source"] == source,
            "Raw and normalized funding rows differ")
    rates = {r["timestamp"]: Decimal(r["rate"]) for r in raw["fundings"]}
    return [{**row, "rate": rates[row["timestamp"]]} for row in rows]


def compare_implied_index(rows, trade_opens):
    """Diagnostic under the percent-rate hypothesis. Trade opens are not settlement marks."""
    deviations = []
    for row, opening in zip(rows, trade_opens, strict=True):
        require(Decimal(opening).is_finite() and opening > 0, "Invalid trade-open price")
        if row["rate"]:
            implied = Decimal(row["value"]) * 100 / row["rate"]
            deviations.append(abs(implied / Decimal(opening) - 1) * 10000)
    deviations.sort()
    count = len(deviations)
    return {"nonzeroRateHours": count, "zeroRateHours": len(rows) - count,
            "medianAbsoluteBps": str(round(median(deviations), 3)) if count else None,
            "p95AbsoluteBps": str(round(deviations[(count * 95 + 99) // 100 - 1], 3)) if count else None,
            "maxAbsoluteBps": str(round(deviations[-1], 3)) if count else None}


def read_coverage(receipt_path, receipt_pin, candle_path):
    receipt, _ = pinned_json(receipt_path, receipt_pin, 64 * 1024)
    start, end = (receipt["window"][key] for key in ("fromMs", "toMs"))
    require(receipt["schema"] == "algory-btc-public-development-funding-coverage-v1" and
            receipt["marketId"] == 1 and receipt["symbol"] == "BTC" and receipt["coveredHours"] == 2160 and
            start % (24 * HOUR * 1000) == 0 and end - start == 2160 * HOUR * 1000 and
            len(receipt["pages"]) == 3 and all(receipt[key] is False for key in
            ("accountSettlementVerified", "stageATapeQualified", "confirmationRead")), "Unexpected funding coverage scope")
    candles, _ = pinned_json(candle_path, receipt["candles"]["sha256"], 8 * 1024 * 1024)
    pinned_json(candle_path.with_name("manifest.json"), receipt["candles"]["sourceManifestSha256"], 4 * 1024 * 1024)
    require(receipt["candles"]["count"] == len(candles) == 25920 and all(
        c["openTime"] == start + i * FIVE_MINUTES_MS and c["closeTime"] == start + (i + 1) * FIVE_MINUTES_MS - 1
        for i, c in enumerate(candles)), "Candle UTC sequence differs")
    rows = []
    for index, meta in enumerate(receipt["pages"]):
        start_sec = start // 1000 + index * 720 * HOUR
        rows.extend(verify_page(receipt_path.parent, meta, f"page-{index + 1:02d}", start_sec, start_sec + 719 * HOUR))
    require(all(r["timestamp"] * 1000 == candles[i * 12]["openTime"] for i, r in enumerate(rows)), "Candle and funding clocks differ")
    return receipt, candles, rows


def verify_coverage(receipt_path, receipt_pin, candle_path):
    _, candles, rows = read_coverage(receipt_path, receipt_pin, candle_path)
    diagnostic = compare_implied_index(rows, [c["open"] for c in candles[::12]])
    return {"coveredHours": len(rows), "candleCount": len(candles), "accountSettlementVerified": False,
            "stageATapeQualified": False, "impliedIndexVsTradeOpen": diagnostic}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", type=Path)
    parser.add_argument("receipt_sha256")
    parser.add_argument("candles", type=Path)
    args = parser.parse_args()
    print(json.dumps(verify_coverage(args.receipt, args.receipt_sha256, args.candles)))
