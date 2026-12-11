"""Reproduce the bounded public Binance mark-proxy diagnostic from retained bytes."""

import hashlib
import json
import sys
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

FUNDING = "/fapi/v1/fundingRate"
MARK = "/fapi/v1/markPriceKlines"
MINUTE_MS = 60_000
DAYS = ("2021-01-01", "2022-01-01", "2023-01-01", "2026-06-01", "2026-07-01")


def replay(records):
    mark_bars, events = {}, {day: [] for day in DAYS}
    urls = set()
    for record in records:
        url = record["url"]
        parsed = urlsplit(url)
        if url in urls or parsed.scheme != "https" or parsed.netloc != "fapi.binance.com":
            raise ValueError("Repeated or unexpected source")
        urls.add(url)
        body = record["body"].encode()
        if len(body) != record["bytes"] or hashlib.sha256(body).hexdigest() != record["sha256"]:
            raise ValueError("Public source bytes differ from their digest")
        query = parse_qs(parsed.query)
        if query.get("symbol") != ["BTCUSDT"]:
            raise ValueError("Wrong market")
        start = int(query["startTime"][0])
        rows = json.loads(body)
        if parsed.path == FUNDING:
            day = datetime.fromtimestamp(start / 1000, timezone.utc).date().isoformat()
            if day not in events or events[day] or not rows or len(rows) > 10:
                raise ValueError("Unexpected funding-day response")
            for row in rows:
                if row["symbol"] != "BTCUSDT" or not start <= row["fundingTime"] < start + 86_400_000:
                    raise ValueError("Funding event outside its source scope")
            events[day] = rows
        elif parsed.path == MARK and query.get("interval") == ["1m"]:
            if [row[0] for row in rows] != [start, start + MINUTE_MS]:
                raise ValueError("Expected two adjacent mark bars")
            if start + MINUTE_MS in mark_bars:
                raise ValueError("Repeated mark boundary")
            mark_bars[start + MINUTE_MS] = (rows[1][1], rows[0][4])
        else:
            raise ValueError("Unexpected public endpoint")
    if not all(events.values()) or sum(map(len, events.values())) != len(mark_bars):
        raise ValueError("Missing or extra samples")
    result = []
    for day, rows in events.items():
        for row in rows:
            t = row["fundingTime"]
            minute = t // MINUTE_MS * MINUTE_MS
            minute_open, previous_close = mark_bars.pop(minute)
            exact = Decimal(row["markPrice"]) if row.get("markPrice") else None
            if exact is not None and (not exact.is_finite() or exact <= 0):
                raise ValueError("Invalid settlement mark")
            marks = {"minute_open": Decimal(minute_open), "previous_close": Decimal(previous_close)}
            if any(not v.is_finite() or v <= 0 for v in marks.values()):
                raise ValueError("Invalid mark bar")
            result.append({
                "day": day, "event_offset_ms": t - minute,
                "mark_missing": exact is None,
                "boundary_matches": {k: v == exact for k, v in marks.items()} if exact else {},
                "boundary_error_bps": {k: float((v / exact - 1) * 10_000) for k, v in marks.items()} if exact else {},
            })
    return result


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python research/algory_funding_mark_probe.py <retained-public-responses.json>")
    print(json.dumps(replay(json.loads(Path(sys.argv[1]).read_bytes())), indent=2, allow_nan=False))
