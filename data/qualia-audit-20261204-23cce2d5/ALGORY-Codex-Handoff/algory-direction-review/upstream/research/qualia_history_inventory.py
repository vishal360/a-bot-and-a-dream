"""Collect and audit 2021-2025 public BTCUSDT hourly USD-M futures candles."""
import calendar
import csv
import hashlib
import io
import json
import math
import sys
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import urlopen


HOUR = 3_600_000
BASE = "https://data.binance.vision/data/futures/um/monthly/klines/BTCUSDT/1h/"


def decode(raw, year, month):
    stem = f"BTCUSDT-1h-{year}-{month:02}"
    start = int(datetime(year, month, 1, tzinfo=timezone.utc).timestamp()) * 1000
    expected = calendar.monthrange(year, month)[1] * 24
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        if archive.namelist() != [stem + ".csv"] or archive.infolist()[0].file_size > 2_000_000:
            raise ValueError(f"Unexpected archive layout: {stem}")
        lines = archive.read(stem + ".csv").decode("utf-8").splitlines()
    bars = []
    for i, row in enumerate(csv.reader(lines)):
        if i == 0 and row[0] == "open_time":
            continue
        ts, end = int(row[0]), int(row[6])
        o, h, l, c, v = map(float, row[1:6])
        if (not start <= ts < start + HOUR * expected or ts % HOUR or end != ts + HOUR - 1
                or (bars and ts <= bars[-1]["openTime"]) or not all(map(math.isfinite, (o,h,l,c,v)))
                or not 0 < l <= min(o,c) <= max(o,c) <= h or v < 0):
            raise ValueError(f"Invalid bar: {stem}, {ts}")
        bars.append(dict(openTime=ts, open=o, high=h, low=l, close=c, volume=v, closeTime=end))
    return bars, expected - len(bars)


def collect(root, period):
    year, month = period
    name = f"BTCUSDT-1h-{year}-{month:02}.zip"
    url = BASE + name
    with urlopen(url + ".CHECKSUM", timeout=30) as response:
        digest, declared_name = response.read(512).decode().split()
    if declared_name.lstrip("*") != name:
        raise ValueError(f"Checksum filename mismatch: {name}")
    path = root / name
    if path.exists():
        raw = path.read_bytes()
    else:
        with urlopen(url, timeout=30) as response:
            raw = response.read(2_000_001)
    if len(raw) > 2_000_000 or hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError(f"Checksum mismatch: {name}")
    bars, missing = decode(raw, year, month)
    if not path.exists():
        with path.open("xb") as out:
            out.write(raw)
    return dict(url=url, sha256=digest, bars=len(bars), missing=missing), bars


def main(root):
    root.mkdir(parents=True, exist_ok=True)
    periods = [(year, month) for year in range(2021, 2026) for month in range(1, 13)]
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda p: collect(root, p), periods))
    months = [meta for meta, _ in results]
    for name, value in (("bars.json", [b for _, rows in results for b in rows]),
                        ("manifest.json", months)):
        dest = root / name
        tmp = root / (name + ".tmp")
        tmp.write_text(json.dumps(value, separators=(",", ":")), encoding="utf-8")
        tmp.replace(dest)
    print(f"{len(months)} verified months, {sum(m['bars'] for m in months)} hourly bars, "
          f"{sum(m['missing'] for m in months)} missing hours")


if __name__ == "__main__":
    main(Path(sys.argv[1] if len(sys.argv) > 1 else "data/qualia-btc-history"))
