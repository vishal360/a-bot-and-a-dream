from decimal import Decimal
from unittest import TestCase

from prepare_btc_stage_a_development import aggregate, build, calibrate, causal_hourly_snapshots, compare_snapshot, funding_bounds, HOUR, MICROS


def row(timestamp, index="100", mark="99.9", rate="0.0025"):
    return {"exchange": "lighter", "symbol": "1", "timestamp": str(timestamp), "local_timestamp": str(timestamp + 1),
            "index_price": index, "mark_price": mark, "funding_rate": rate}


def funding(value="0.25", rate="0.25", direction="long"):
    return {"value": value, "rate": Decimal(rate), "direction": direction}


class PrepareStageADevelopmentTest(TestCase):
    def test_funding_debit_credit_and_zero_are_rounded_outward(self):
        self.assertEqual(funding_bounds(funding("1.25")), {"lowMicrosPerBtc": "-1262501", "highMicrosPerBtc": "-1237499"})
        self.assertEqual(funding_bounds(funding("1.25", direction="short")), {"lowMicrosPerBtc": "1237499", "highMicrosPerBtc": "1262501"})
        self.assertEqual(funding_bounds(funding("0", "0")), {"lowMicrosPerBtc": "-1", "highMicrosPerBtc": "1"})
        with self.assertRaisesRegex(ValueError, "Inconsistent"):
            funding_bounds(funding("0.25", "0"))

    def test_boundary_uses_only_pre_boundary_availability_and_refuses_stale_snapshots(self):
        records = [r for hour in range(1, 24) for r in (row(hour * HOUR * MICROS - 2), row(hour * HOUR * MICROS))]
        samples = causal_hourly_snapshots(records, 0)
        self.assertEqual(len(samples), 23)
        self.assertTrue(all(int(r["local_timestamp"]) == boundary * MICROS - 1 for boundary, r in samples))
        with self.assertRaisesRegex(ValueError, "Missing or stale"):
            causal_hourly_snapshots(records[1:], 0)
        with self.assertRaisesRegex(ValueError, "chronology"):
            causal_hourly_snapshots([{**records[0], "local_timestamp": "0"}, *records[1:]], 0)

    def test_venue_index_reproduces_funding_and_wrong_units_or_direction_fail(self):
        result = compare_snapshot(HOUR, row(HOUR * MICROS - 2), funding())
        self.assertEqual(result["signedPublicValuePerBtc"], "-0.25")
        self.assertGreater(Decimal(result["markAbsoluteDifferencePerBtc"]), 0)
        for wrong in (funding("0.24975"), funding(direction="short"), funding(rate="0.0025")):
            with self.assertRaisesRegex(ValueError, "Funding unit or rate mismatch"):
                compare_snapshot(HOUR, row(HOUR * MICROS - 2), wrong)

    def test_hourly_tape_uses_first_open_last_close_and_all_highs_and_lows(self):
        candles = [{"openTime": i * 300_000, "open": Decimal("100.10"), "high": 102 + i,
                    "low": 99 - i, "close": Decimal("100.220000") + i} for i in range(12)]
        self.assertEqual(aggregate(candles, [funding()])[0], {"time": 0, "open": "100.1", "high": "113", "low": "88",
                         "close": "111.22", "funding": {"lowMicrosPerBtc": "-252501", "highMicrosPerBtc": "-247499"}})

    def test_reduced_index_corroboration_is_an_explicit_mode(self):
        with self.assertRaisesRegex(ValueError, "three days, or one or zero explicitly labeled days"):
            build(None, None, None, None, None, index_days=2)
        # The day count is checked before any sample bytes are read.
        import json, tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as directory:
            inventory = Path(directory) / "sources.json"
            body = json.dumps({"schema": "algory-lighter-public-index-source-probe-v1", "receipts": [
                {"file": "2026-05-01.csv.gz", "url": "u", "status": 200, "bytes": 1, "sha256": "0" * 64}]}).encode()
            inventory.write_bytes(body)
            import hashlib
            pin = hashlib.sha256(body).hexdigest()
            with self.assertRaisesRegex(ValueError, "three distinct monthly"):
                calibrate(inventory, pin, {})
            with self.assertRaisesRegex(ValueError, "Unexpected BTC ticker source"):
                calibrate(inventory, pin, {}, days=1)
            with self.assertRaisesRegex(ValueError, "only refused dates"):
                calibrate(inventory, pin, {}, days=0)
            probe = {"file": "2026-01-01.unavailable.json", "url": "https://datasets.tardis.dev/v1/lighter/derivative_ticker/2026/01/01/1.csv.gz",
                     "status": 400, "bytes": 2, "sha256": hashlib.sha256(b"{}").hexdigest()}
            (Path(directory) / probe["file"]).write_bytes(b"{}")
            for entry, error in ((probe, None), ({**probe, "status": 200}, "Unexpected index probe"),
                                 ({**probe, "sha256": "0" * 64}, "differs from its pin")):
                body = json.dumps({"schema": "algory-lighter-public-index-source-probe-v1", "receipts": [entry]}).encode()
                inventory.write_bytes(body)
                pin = hashlib.sha256(body).hexdigest()
                if error is None:
                    self.assertEqual(calibrate(inventory, pin, {}, days=0), [])
                else:
                    with self.assertRaisesRegex(ValueError, error):
                        calibrate(inventory, pin, {}, days=0)
