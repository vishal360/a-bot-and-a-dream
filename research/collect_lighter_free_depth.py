"""Collect a fixed contiguous development range of free Lighter BTC hourly archives."""
import argparse
from datetime import date, datetime, timedelta, timezone
import hashlib
import json
from os import fsync, link, name as os_name
from pathlib import Path
from tempfile import TemporaryDirectory
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from verify_btc_funding_coverage import require
from verify_lighter_alternate_archive import MAX_PARQUET, checked_bytes

ORIGIN = "https://api.cryptohftdata.com/v1/download"
STORAGE = "e5de051a8af1332b58a11bd5b2e40258.r2.cloudflarestorage.com"
MIN_PACING = 1.25


def canonical(value):
    return (json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n").encode()


def download_url(day, hour):
    return ORIGIN + "?" + urlencode({"file": f"lighter/{day}/{hour:02d}/BTC_orderbook.parquet"})


def checked_storage(location, day, hour):
    parts = urlsplit(location or "")
    require(parts.scheme == "https" and parts.netloc == STORAGE and
            parts.path == f"/cryptohftdata-processed/lighter/{day}/{hour:02d}/BTC_orderbook.parquet" and
            bool(parts.query) and not parts.fragment, "Unexpected archive storage destination")
    return location


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def fetch_hour(opener, day, hour, pace):
    for attempt in range(3):
        pace(MIN_PACING)
        try:
            try:
                with opener.open(Request(download_url(day, hour)), timeout=30):
                    raise ValueError("Expected an archive storage redirect")
            except HTTPError as redirect:
                if redirect.code != 302:
                    raise
                with redirect:
                    location = checked_storage(redirect.headers.get("Location"), day, hour)
            with opener.open(Request(location), timeout=30) as body:
                require(body.status == 200, "Unexpected archive HTTP response")
                data = body.read(MAX_PARQUET + 1)
            require(8 <= len(data) <= MAX_PARQUET and data[:4] == data[-4:] == b"PAR1", "Invalid or oversized Parquet response")
            return data, None
        except HTTPError as error:
            with error:
                code = error.code
                after = error.headers.get("Retry-After", "")
            if code == 404:
                return None, "archive-http-404"
            if code not in {408, 429, 500, 502, 503, 504}:
                raise ValueError(f"Archive HTTP {code} at {day} {hour:02d}:00 UTC") from None
            if attempt < 2:
                if code == 429 and (not after.isdecimal() or len(after) > 3 or int(after) > 120):
                    raise ValueError("Archive rate limit requires a later resume") from None
                pace(max(5 * (attempt + 1), int(after) if after.isdecimal() and len(after) <= 3 else 0))
        except (TimeoutError, URLError):
            if attempt < 2:
                pace(5 * (attempt + 1))
    raise ValueError(f"Archive request retries exhausted at {day} {hour:02d}:00 UTC")


def validate_range(first, days, now=None):
    now = now or datetime.now(timezone.utc).date()
    require(type(days) is int and 1 <= days <= 31 and first <= now - timedelta(days=days), "Expect 1–31 completed UTC days")
    return [(str(first + timedelta(days=d)), h) for d in range(days) for h in range(24)]


def retained(directory, day, hour):
    require(directory.is_dir() and directory.resolve() == directory.absolute(), "Unsafe or missing hour directory")
    receipt = directory / "receipt.json"
    require(receipt.resolve() == receipt.absolute() and receipt.is_file() and 0 < receipt.stat().st_size <= 8192, "Hour receipt missing")
    row = json.loads(receipt.read_bytes())
    require(row["date"] == day and row["hour"] == hour and row["market"] == 1 and
            row["url"] == download_url(day, hour), "Hour receipt has a different identity")
    target = directory / "book.parquet"
    if row["status"] == "available":
        require(row["file"] == target.name and target.resolve() == target.absolute(), "Unexpected archive member")
        body = checked_bytes(target, row["sha256"], MAX_PARQUET)
        require(row["bytes"] == len(body) and body[:4] == body[-4:] == b"PAR1", "Invalid retained Parquet hour")
    else:
        require(row["status"] == "unavailable" and row["reason"] == "archive-http-404" and not target.exists(),
                "Unknown hour availability")
    return row


def write_new(path, body):
    with path.open("xb") as out:
        out.write(body)
        out.flush()
        fsync(out.fileno())


def bind_file(path, value):
    body = canonical(value)
    with TemporaryDirectory(prefix=".pin-", dir=path.parent) as scratch:
        staged = Path(scratch) / path.name
        write_new(staged, body)
        try:
            if os_name == "nt":
                staged.rename(path)
            else:
                link(staged, path)
        except FileExistsError:
            require(path.resolve() == path.absolute() and path.stat().st_size == len(body) and path.read_bytes() == body, "Retained inventory or plan differs")
    return hashlib.sha256(body).hexdigest()


def collect(root, first, days, fetch):
    slots = validate_range(first, days)
    root = root.absolute()
    require(root.resolve() == root, "Archive root resolves through an alias")
    root.mkdir(parents=True, exist_ok=True)
    plan = {"schema": "algory-lighter-free-depth-plan-v1", "market": 1, "from": slots[0][0], "days": days,
            "scope": "development-only-calendar-coverage"}
    plan_pin = bind_file(root / "plan.json", plan)
    hours = []
    for day, hour in slots:
        directory = root / f"{day}T{hour:02d}"
        if not directory.exists():
            data, reason = fetch(day, hour)
            row = {"date": day, "hour": hour, "market": 1, "url": download_url(day, hour)}
            with TemporaryDirectory(prefix=".pending-", dir=root) as scratch:
                stage = Path(scratch) / "hour"
                stage.mkdir()
                if data is not None:
                    require(8 <= len(data) <= MAX_PARQUET and data[:4] == data[-4:] == b"PAR1", "Invalid archive response")
                    row.update(status="available", bytes=len(data), sha256=hashlib.sha256(data).hexdigest(), file="book.parquet")
                    write_new(stage / "book.parquet", data)
                else:
                    require(reason == "archive-http-404", "Missing hour requires an explicit archive reason")
                    row.update(status="unavailable", reason=reason)
                write_new(stage / "receipt.json", canonical(row))
                try:
                    stage.rename(directory)
                except FileExistsError:
                    require(retained(directory, day, hour) == row, "Concurrent archive copy differs")
        hours.append(retained(directory, day, hour))
    inventory = {"schema": "algory-lighter-free-depth-range-v1", "planSha256": plan_pin, "market": 1, "hours": hours}
    inventory_pin = bind_file(root / "sources.json", inventory)
    return {"inventorySha256": inventory_pin, "planSha256": plan_pin, "scheduledHours": len(hours),
            "availableHours": sum(row["status"] == "available" for row in hours)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("first_utc_day", type=date.fromisoformat)
    parser.add_argument("days", type=int)
    args = parser.parse_args()
    transport = build_opener(NoRedirect)
    result = collect(args.directory, args.first_utc_day, args.days, lambda day, hour: fetch_hour(transport, day, hour, time.sleep))
    print(json.dumps(result))
