"""Cross-check activity near fixed Lighter BTC exits using the public trade tape."""
import argparse
from datetime import datetime, timedelta, timezone
import gzip
import hashlib
import json
from os import fsync
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import Request, build_opener

from collect_lighter_free_depth import NoRedirect, bind_file, canonical
from verify_btc_funding_coverage import pinned_json, require


HOST = "https://aws-public-blockchain.s3.us-east-2.amazonaws.com"
FOLDER = "v1.1/lighter/core/mainnet/trades"
FILE_BYTES = 512 * 1024 * 1024
PARQUET = "trades.parquet"
EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)
NEAR_NS = 2_500_000_000
FLOW_LOOKBACK_US = 30_000_000
SAMPLE_MAX_BYTES = 32 * 1024 * 1024


def source_url(day):
    return f"{HOST}/{FOLDER}/date={day}/{PARQUET}"


def elapsed_ms(value):
    delta = value - EPOCH
    return delta // timedelta(milliseconds=1)


def plan_cases(diagnostic_path, diagnostic_pin):
    diag, _ = pinned_json(diagnostic_path, diagnostic_pin, 64 * 1024)
    exits = diag["exits"]
    require(diag["developmentOnly"] is True and diag["modeledFillsAdded"] == 0 and
            type(exits) is list and 1 <= len(exits) <= 16 and diag["missingReferenceExitCount"] == len(exits),
            "Expected a pinned missing-reference exit diagnostic")
    cases = []
    for row in exits:
        at = datetime.fromisoformat(row["exitUtc"])
        require(at.utcoffset() == timedelta(0) and at.second == 0 and at.microsecond == 0,
                "Expected an exact UTC minute in the exit diagnostic")
        before = row.get("lastEventBefore")
        after = row.get("firstEventAtOrAfter")
        gap = [before["offsetNs"], after["offsetNs"]] if before is not None and after is not None else None
        if gap is not None:
            require(all(type(n) is int for n in gap) and -3_600_000_000_000 <= gap[0] < 0 <= gap[1] <= 3_600_000_000_000,
                    "Invalid neighboring depth receipt clocks")
        date = at.date().isoformat()
        require(0 < elapsed_ms(at) <= 4_000_000_000_000, "Exit timestamp outside its bounded UTC range")
        offset_ns = ((at.hour * 60 + at.minute) * 60) * 1_000_000_000
        low, high = min(-NEAR_NS, gap[0]) if gap else -NEAR_NS, max(NEAR_NS, gap[1]) if gap else NEAR_NS
        require(0 <= offset_ns + low and offset_ns + high <= 86_400_000_000_000,
                "Exit diagnostic crosses a day boundary")
        cases.append({"date": date, "exitUtc": at.isoformat(), "exitMs": elapsed_ms(at), "neighborReceiptOffsetsNs": gap,
                      "depthSourceSha256": row["sourceSha256"]})
    require([row["exitMs"] for row in cases] == sorted({row["exitMs"] for row in cases}), "Duplicate or reordered diagnostic exits")
    return {"schema": "algory-lighter-exit-activity-plan-v1", "market": 1, "symbol": "BTC", "sourceExitDiagnosticSha256": diagnostic_pin,
            "iocReportSha256": diag["iocReportSha256"], "nearWindowNs": NEAR_NS, "cases": cases, "scope": "development-activity-only"}


def digest_parquet(path, output=None):
    digest = hashlib.sha256()
    total = 0
    first = last = b""
    while block := path.read(1024 * 1024):
        total += len(block)
        require(total <= FILE_BYTES, "Daily trade object exceeds its byte budget")
        first = (first + block[:4])[:4]
        last = (last + block[-4:])[-4:]
        digest.update(block)
        if output is not None:
            output.write(block)
    require(8 <= total <= FILE_BYTES and first == last == b"PAR1", "Invalid daily trade Parquet bytes")
    return total, digest.hexdigest()


def local_day(root, date):
    directory = root / date
    manifest_path, file = directory / "receipt.json", directory / PARQUET
    require(directory.resolve() == directory and manifest_path.resolve() == manifest_path and file.resolve() == file and
            manifest_path.is_file() and manifest_path.stat().st_nlink == 1 and 0 < manifest_path.stat().st_size <= 8192 and
            file.is_file() and file.stat().st_nlink == 1, "Invalid local trade object or receipt")
    receipt = json.loads(manifest_path.read_bytes())
    require(receipt["date"] == date and receipt["url"] == source_url(date) and receipt["file"] == PARQUET,
            "Daily trade receipt refers to a different object")
    with file.open("rb") as data:
        size, pin = digest_parquet(data)
    require(size == receipt["bytes"] and pin == receipt["sha256"], "Daily trade object differs from the retained receipt")
    return receipt


def collect(root, plan, fetch):
    root.mkdir(parents=True, exist_ok=True)
    plan_pin = bind_file(root / "plan.json", plan)
    objects = []
    for date in sorted({row["date"] for row in plan["cases"]}):
        require(date < datetime.now(timezone.utc).date().isoformat(), "Trade collection requires completed UTC dates")
        directory = root / date
        if not directory.exists():
            with TemporaryDirectory(prefix=".trade-download-", dir=root) as scratch:
                staging = Path(scratch) / date
                staging.mkdir()
                with fetch(Request(source_url(date), headers={"Accept-Encoding": "identity"}), timeout=60) as response:
                    expected = response.headers.get("Content-Length", "")
                    require(response.status == 200 and response.url == source_url(date) and expected.isdecimal() and
                            8 <= int(expected) <= FILE_BYTES, "Unexpected daily trade archive response")
                    with (staging / PARQUET).open("xb") as out:
                        size, pin = digest_parquet(response, out)
                        require(size == int(expected), "Truncated daily trade object")
                        out.flush()
                        fsync(out.fileno())
                    receipt = {"date": date, "url": source_url(date), "file": PARQUET, "bytes": size, "sha256": pin,
                               "etag": response.headers.get("ETag")}
                bind_file(staging / "receipt.json", receipt)
                try:
                    staging.rename(directory)
                except FileExistsError:
                    require(local_day(root, date) == receipt, "Concurrent trade object differs from the retained source")
        objects.append(local_day(root, date))
        print(f"Retained the public trade object for {date}", flush=True)
    inventory = {"schema": "algory-lighter-exit-trade-sources-v1", "planSha256": plan_pin, "objects": objects}
    return {"planSha256": plan_pin, "inventorySha256": bind_file(root / "sources.json", inventory),
            "objects": len(objects), "bytes": sum(row["bytes"] for row in objects)}


def load_native(db, file, date, *, expected_public_market_index=1):
    require(expected_public_market_index is None or (type(expected_public_market_index) is int and expected_public_market_index == 1),
            "BTC requires public market index 1 or the explicitly selected legacy null format")
    day_ms = elapsed_ms(datetime.fromisoformat(date).replace(tzinfo=timezone.utc))
    fields = {row[0]: row[1] for row in db.execute("DESCRIBE SELECT * FROM read_parquet(?)", [str(file)]).fetchall()}
    expected = {"id": "BIGINT", "timestamp": "BIGINT", "transaction_time": "BIGINT", "price": "BIGINT", "size": "BIGINT",
                "trade_type": "VARCHAR", "market_id": "SMALLINT", "public_market_index": "BIGINT", "is_maker_ask": "BOOLEAN"}
    require(all(fields.get(field) == kind for field, kind in expected.items()), "Unexpected types in the native trade schema")
    db.execute("""CREATE OR REPLACE TEMP TABLE native AS
        SELECT id, timestamp AS venue_ms, transaction_time AS transaction_us, price, size, trade_type, is_maker_ask,
               public_market_index FROM read_parquet(?) WHERE market_id=1""", [str(file)])
    rows, unique_ids, invalid, min_gap, max_gap = db.execute("""SELECT count(*), count(DISTINCT id), count(*) FILTER (WHERE
          id IS NULL OR id <= 0 OR public_market_index IS DISTINCT FROM ? OR
          venue_ms IS NULL OR venue_ms < ? OR venue_ms >= ? OR transaction_us IS NULL OR transaction_us < ? OR transaction_us >= ? OR
          size IS NULL OR size <= 0 OR price IS NULL OR price <= 0 OR is_maker_ask IS NULL OR
          trade_type IS NULL OR trade_type NOT IN ('trade','liquidation','deleverage','market-settlement')),
          min(transaction_us - venue_ms*1000), max(transaction_us - venue_ms*1000) FROM native""",
        [expected_public_market_index, day_ms, day_ms + 86_400_000, day_ms * 1000, (day_ms + 86_400_000) * 1000]).fetchone()
    require(0 < rows <= 5_000_000 and rows == unique_ids and invalid == 0,
            "Native BTC day has duplicate IDs, invalid market fields or out-of-partition trade clocks")
    return {"rows": rows, "byKind": dict(db.execute("SELECT trade_type, count(*) FROM native GROUP BY 1 ORDER BY 1").fetchall()),
            "transactionMinusVenueClockUs": {"min": min_gap, "max": max_gap}}


def summarize_window(db, cutoff_us, low_ns, high_ns):
    low_us, high_us = ((value + 999) // 1000 for value in (low_ns, high_ns))
    count, regular, min_at, max_at = db.execute("""SELECT count(*), count(*) FILTER (WHERE trade_type='trade'),
        min(transaction_us), max(transaction_us) FROM native WHERE transaction_us>=? AND transaction_us<?""",
        [cutoff_us + low_us, cutoff_us + high_us]).fetchone()
    return {"fromOffsetNs": low_ns, "toOffsetNsExclusive": high_ns, "nativeTrades": count, "regularNativeTrades": regular,
            "firstTradeOffsetUs": None if min_at is None else min_at - cutoff_us,
            "lastTradeOffsetUs": None if max_at is None else max_at - cutoff_us}


def diagnose_case(db, case):
    cutoff_us = case["exitMs"] * 1000
    gap = case["neighborReceiptOffsetsNs"]
    return {**case, "nearExit": summarize_window(db, cutoff_us, -NEAR_NS, NEAR_NS),
            "afterCutoffToIocDeadline": summarize_window(db, cutoff_us, 0, NEAR_NS),
            "betweenNeighborDepthReceipts": summarize_window(db, cutoff_us, *gap) if gap else None}


def sample_identity(manifest_path, manifest_pin, dates):
    source, _ = pinned_json(manifest_path, manifest_pin, 8192)
    receipts = source["receipts"]
    require(source["schema"] == "algory-lighter-btc-public-trade-sample-v1" and len(receipts) == 1,
            "Expected a single pinned Lighter BTC trade sample")
    row = receipts[0]
    matches = [day for day in dates if day.endswith("-01") and row["file"] == f"{day}.csv.gz"]
    require(len(matches) == 1, "Trade sample must be on one of the fixed exit dates")
    date = matches[0]
    url = f"https://datasets.tardis.dev/v1/lighter/trades/{date.replace('-', '/')}/1.csv.gz"
    require(row["url"] == url and row["status"] == 200 and type(row["bytes"]) is int and
            0 < row["bytes"] <= SAMPLE_MAX_BYTES, "Invalid Tardis trade sample receipt")
    return date, manifest_path.parent / row["file"], row


def check_sample(file, receipt):
    file = file.absolute()
    require(file.resolve() == file and file.is_file() and file.stat().st_nlink == 1 and file.stat().st_size == receipt["bytes"],
            "Unexpected sample file or size")
    with file.open("rb") as data:
        require(hashlib.file_digest(data, "sha256").hexdigest() == receipt["sha256"], "Tardis trade sample differs from its pin")


def match_sample(db, file, receipt, date, cases):
    check_sample(file, receipt)
    with gzip.open(file, "rb") as stream:
        require(stream.readline(256).rstrip(b"\r\n") == b"exchange,symbol,timestamp,local_timestamp,id,side,price,amount",
                "Unexpected trade CSV columns")
    db.execute("""CREATE TEMP TABLE sample AS SELECT * FROM read_csv(?, auto_detect=false, header=true, columns={
        'exchange':'VARCHAR', 'symbol':'VARCHAR', 'venue_us':'BIGINT', 'receipt_us':'BIGINT', 'id':'BIGINT', 'side':'VARCHAR',
        'price':'DECIMAL(28,12)', 'amount':'DECIMAL(28,12)'}) LIMIT 5000001""", [str(file)])
    day_us = elapsed_ms(datetime.fromisoformat(date).replace(tzinfo=timezone.utc)) * 1000
    daily = 86_400_000_000
    sample_rows, unique_ids, invalid = db.execute("""SELECT count(*), count(DISTINCT id), count(*) FILTER (WHERE
        exchange IS DISTINCT FROM 'lighter' OR symbol IS DISTINCT FROM '1' OR id IS NULL OR id<=0 OR
        venue_us IS NULL OR venue_us<? OR venue_us>=? OR receipt_us IS NULL OR receipt_us<? OR receipt_us>=? OR
        side IS NULL OR side NOT IN ('buy','sell','unknown') OR price IS NULL OR price<=0 OR amount IS NULL OR amount<=0)
        FROM sample""", [day_us, day_us+daily, day_us, day_us+daily]).fetchone()
    require(0 < sample_rows <= 5_000_000 and unique_ids == sample_rows and invalid == 0, "Trade sample has invalid rows or duplicate IDs")
    db.execute("""CREATE TEMP TABLE joined AS SELECT n.*, s.id AS sample_id, s.receipt_us,
        n.venue_ms * 1000 = s.venue_us AS same_venue_time,
        n.transaction_us = s.venue_us AS same_transaction_time,
        n.price = s.price * 10 AS same_price, n.size = s.amount * 100000 AS same_size,
        s.side <> 'unknown' AND n.is_maker_ask = (s.side='buy') AS same_aggressor,
        s.receipt_us - n.transaction_us AS lag_us FROM native AS n LEFT JOIN sample AS s USING(id)""")
    db.execute("""ALTER TABLE joined ADD COLUMN exact BOOLEAN""")
    db.execute("""UPDATE joined SET exact=coalesce(same_venue_time AND same_price AND same_size AND same_aggressor AND lag_us>=0, false)""")
    matched, venue_clock, transaction_clock, price, size, side, exact, early = db.execute("""SELECT count(sample_id),
        count(*) FILTER (WHERE same_venue_time), count(*) FILTER (WHERE same_transaction_time), count(*) FILTER (WHERE same_price),
        count(*) FILTER (WHERE same_size), count(*) FILTER (WHERE same_aggressor), count(*) FILTER (WHERE exact),
        count(*) FILTER (WHERE lag_us<0) FROM joined""").fetchone()
    p50, p95, p99, maximum = db.execute("""SELECT quantile_disc(lag_us,0.5), quantile_disc(lag_us,0.95),
        quantile_disc(lag_us,0.99), max(lag_us) FROM joined WHERE exact""").fetchone()
    unmatched = dict(db.execute("SELECT trade_type,count(*) FROM joined WHERE sample_id IS NULL GROUP BY 1 ORDER BY 1").fetchall())
    cutoffs = []
    for case in cases:
        cutoff = case["exitMs"] * 1000
        native, ready, late, ready_buy, ready_sell = db.execute("""SELECT count(*), count(*) FILTER (WHERE exact AND receipt_us<?),
            count(*) FILTER (WHERE exact AND receipt_us>=?), count(*) FILTER (WHERE exact AND receipt_us<? AND is_maker_ask),
            count(*) FILTER (WHERE exact AND receipt_us<? AND NOT is_maker_ask) FROM joined WHERE trade_type='trade' AND
            transaction_us>=? AND transaction_us<?""", [cutoff, cutoff, cutoff, cutoff, cutoff-FLOW_LOOKBACK_US, cutoff]).fetchone()
        cutoffs.append({"exitUtc": case["exitUtc"], "lookbackUs": FLOW_LOOKBACK_US, "nativeRegularTrades": native,
                        "corroboratedAndReceivedBefore": ready, "corroboratedButReceivedAtOrAfter": late,
                        "unmatchedOrInconsistent": native-ready-late, "observedAggressorBuyCount": ready_buy,
                        "observedAggressorSellCount": ready_sell})
    check_sample(file, receipt)
    return {"date": date, "sampleSha256": receipt["sha256"], "sampleRows": sample_rows, "matchedById": matched,
            "matchedVenueClock": venue_clock, "matchedTransactionClock": transaction_clock, "matchedPrice": price,
            "matchedAmount": size, "matchedAggressor": side, "matchedAllCausalFields": exact,
            "matchedWithArrivalBeforeTransaction": early, "nativeOnlyByKind": unmatched, "sampleOnly": sample_rows-matched,
            "receiptMinusNativeTransactionUs": {"p50": p50, "p95": p95, "p99": p99, "max": maximum}, "cutoffs": cutoffs}


def verify(root, diagnostic_path, diagnostic_pin, plan_pin, inventory_pin, sample=None):
    import duckdb

    plan = plan_cases(diagnostic_path, diagnostic_pin)
    retained_plan, _ = pinned_json(root / "plan.json", plan_pin, 64 * 1024)
    require(retained_plan == plan, "Exit activity plan does not match the pinned source diagnostic")
    inventory, _ = pinned_json(root / "sources.json", inventory_pin, 32 * 1024)
    dates = sorted({row["date"] for row in plan["cases"]})
    require(inventory["schema"] == "algory-lighter-exit-trade-sources-v1" and inventory["planSha256"] == plan_pin and
            [row["date"] for row in inventory["objects"]] == dates, "Exit activity trade inventory differs from the fixed plan")
    days, cases = {}, []
    sample_identity_for_date = sample_identity(*sample, dates) if sample else None
    crosscheck = None
    with duckdb.connect(":memory:", config={"autoload_known_extensions": "false", "autoinstall_known_extensions": "false",
                                            "threads": "2", "memory_limit": "512MB"}) as db:
        for date, pin in zip(dates, inventory["objects"], strict=True):
            require(local_day(root, date) == pin, "Retained trade file receipt differs from the pinned inventory")
            days[date] = load_native(db, root / date / PARQUET, date)
            same_day = [row for row in plan["cases"] if row["date"] == date]
            cases.extend(diagnose_case(db, row) for row in same_day)
            if sample_identity_for_date and date == sample_identity_for_date[0]:
                _, sample_file, row = sample_identity_for_date
                crosscheck = {"sampleManifestSha256": sample[1], **match_sample(db, sample_file, row, date, same_day)}
            require(local_day(root, date) == pin, "Trade object changed during the diagnostic")
    report = {"schema": "algory-lighter-exit-trade-activity-v1", "market": 1, "planSha256": plan_pin, "inventorySha256": inventory_pin,
            "nativeClock": "transaction_time in microseconds", "days": days, "cases": cases,
            "authority": {"developmentOnly": True, "quotesRestored": False, "fillsAdded": 0, "strategyScored": False,
                          "executionCoverageQualified": False, "ordersAuthorized": False}}
    if crosscheck:
        report["tradeArrivalCrosscheck"] = crosscheck
    return report


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("directory", type=Path)
    cli.add_argument("diagnostic", type=Path)
    cli.add_argument("diagnostic_sha256")
    cli.add_argument("--verify", nargs=2, metavar=("PLAN_PIN", "INVENTORY_PIN"))
    cli.add_argument("--sample", nargs=2, metavar=("MANIFEST", "SAMPLE_PIN"))
    args = cli.parse_args()
    directory = args.directory.absolute()
    require(directory.resolve() == directory, "Unsafe exit activity destination")
    if args.verify:
        sample = (Path(args.sample[0]), args.sample[1]) if args.sample else None
        report = verify(directory, args.diagnostic, args.diagnostic_sha256, *args.verify, sample)
        report_pin = bind_file(directory / ("activity-with-arrival-report.json" if sample else "activity-report.json"), report)
        print(canonical({"reportSha256": report_pin, "cases": report["cases"],
                         "tradeArrivalCrosscheck": report.get("tradeArrivalCrosscheck")}).decode(), end="")
    else:
        require(args.sample is None, "Trade sample comparison requires pinned offline verification")
        plan = plan_cases(args.diagnostic, args.diagnostic_sha256)
        print(json.dumps(collect(directory, plan, build_opener(NoRedirect).open)))
