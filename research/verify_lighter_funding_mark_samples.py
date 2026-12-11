"""Corroborate public BTC funding amounts with pinned pre-boundary provider marks."""
import argparse
from datetime import date, datetime, time, timezone
from decimal import Decimal
import json
from pathlib import Path
from urllib.parse import quote

from prepare_btc_stage_a_development import compare_snapshot
from verify_btc_funding_coverage import HOUR, ROOT_URL, pinned_json, project_hourly, require
from verify_lighter_alternate_archive import checked_bytes

SAMPLES = [("2026-11-29", 23), ("2026-12-01", 8), ("2026-12-04", 23)]
NS_PER_MS = 1_000_000
MAX_AGE_MS = 5_000


def read_funding(root, pin):
    manifest, _ = pinned_json(root / "manifest.json", pin, 8192)
    start, end = 1795824000, 1796428800
    source = f"{ROOT_URL}&start_timestamp={start - HOUR}&end_timestamp={end + HOUR}&count_back=0"
    require(manifest["schema"] == "algory-lighter-public-funding-bundle-v1" and
            manifest["request"] == {"marketId": 1, "symbol": "BTC", "from": start, "to": end} and
            manifest["source"] == source and manifest["observedAt"] >= end + HOUR and
            manifest["rows"] == 169 and manifest["settlementVerified"] is False, "Wrong weekly public funding scope")
    raw, length = pinned_json(root / "response.json", manifest["responseSha256"], 2 * 1024 * 1024)
    history, _ = pinned_json(root / "history.json", manifest["historySha256"], 256 * 1024)
    rows = project_hourly(raw, start, end)
    require(length == manifest["responseBytes"] and history["rows"] == rows and
            history["sourceDigest"] == manifest["sourceDigest"] and history["from"] == start and
            history["to"] == end and history["market"] == {"marketId": 1, "symbol": "BTC"},
            "Weekly public funding response and history differ")
    rates = {row["timestamp"]: Decimal(row["rate"]) for row in raw["fundings"]}
    return {row["timestamp"]: {**row, "rate": rates[row["timestamp"]]} for row in rows}


def compare_latest(rows, boundary, public):
    require(rows and (len(rows) == 1 or rows[0][0] > rows[1][0]), "Missing or ambiguous latest pre-boundary mark")
    received, published, symbol, mark, index, rate, next_funding = rows[0]
    boundary_ms = boundary * 1000
    require(type(received) is int and type(published) is int and symbol == "BTC" and next_funding == boundary_ms and
            boundary_ms - MAX_AGE_MS <= published and published * NS_PER_MS <= received < boundary_ms * NS_PER_MS,
            "Funding mark timing or market differs")
    require(all(isinstance(value, str) and 0 < len(value) <= 40 for value in (mark, index, rate)),
            "Missing fixed-point funding mark fields")
    comparison = compare_snapshot(boundary, {"index_price": index, "mark_price": mark, "funding_rate": rate,
                                             "timestamp": published * 1000, "local_timestamp": received // 1000}, public)
    require(Decimal(rate) == public["rate"] / 100 * (1 if public["direction"] == "long" else -1),
            "Provider decimal funding rate differs")
    return {**comparison, "receivedNs": received, "fundingRateFraction": rate}


def verify(samples_path, samples_pin, funding_root, funding_pin):
    import duckdb

    samples, _ = pinned_json(samples_path, samples_pin, 8192)
    require(samples["schema"] == "algory-lighter-public-funding-mark-samples-v1" and samples["market"] == 1 and
            samples["scope"] == "development-only-provider-samples" and
            [(item["day"], item["hour"]) for item in samples["retained"]] == SAMPLES, "Wrong funding sample scope")
    funding = read_funding(funding_root, funding_pin)
    comparisons = []
    with duckdb.connect(":memory:", config={"autoload_known_extensions": "false", "autoinstall_known_extensions": "false"}) as database:
        for item in samples["retained"]:
            day, hour = item["day"], item["hour"]
            filename = f"{day}T{hour:02d}.parquet"
            key = quote(f"lighter/{day}/{hour:02d}/BTC_mark_price.parquet", safe="")
            require(item["file"] == filename and item["url"] == f"https://api.cryptohftdata.com/v1/download?file={key}",
                    "Wrong provider source identity")
            source = samples_path.with_name(filename)
            body = checked_bytes(source, item["sha256"], 1024 * 1024)
            require(len(body) == item["bytes"] and body[:4] == body[-4:] == b"PAR1", "Wrong Parquet size or format")
            start = int(datetime.combine(date.fromisoformat(day), time(hour), timezone.utc).timestamp())
            boundary = start + HOUR
            rows = database.execute("""
                SELECT received_time, event_time, symbol, mark_price, index_price, funding_rate, next_funding_time
                FROM read_parquet(?) WHERE received_time >= ? AND received_time < ?
                ORDER BY received_time DESC LIMIT 2
            """, [str(source), start * 1_000_000_000, boundary * 1_000_000_000]).fetchall()
            checked_bytes(source, item["sha256"], 1024 * 1024)
            comparisons.append({"sourceSha256": item["sha256"], **compare_latest(rows, boundary, funding[boundary])})
    return {"schema": "algory-lighter-public-funding-mark-check-v1", "scope": "development-only-provider-samples",
            "samplesSha256": samples_pin, "fundingManifestSha256": funding_pin, "matchedBoundaries": len(comparisons),
            "accountSettlementVerified": False, "stageATapeQualified": False, "comparisons": comparisons}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("samples", type=Path)
    parser.add_argument("samples_sha256")
    parser.add_argument("funding_root", type=Path)
    parser.add_argument("funding_manifest_sha256")
    args = parser.parse_args()
    print(json.dumps(verify(args.samples, args.samples_sha256, args.funding_root, args.funding_manifest_sha256), sort_keys=True))
