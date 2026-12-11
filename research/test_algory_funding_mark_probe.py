import hashlib
import json
import unittest
from datetime import datetime

from algory_funding_mark_probe import DAYS, replay


def records():
    result = []
    for i, day in enumerate(DAYS):
        t = int(datetime.fromisoformat(day + "T00:00:00+00:00").timestamp()) * 1000
        for path, start, body in (
            ("fundingRate", t, [{"symbol": "BTCUSDT", "fundingTime": t + 1, "markPrice": "" if i == 0 else "100"}]),
            ("markPriceKlines", t - 60_000, [[t - 60_000, "99", "101", "98", "100"], [t, "101", "101", "99", "100"]]),
        ):
            text = json.dumps(body)
            raw = text.encode()
            result.append({"url": f"https://fapi.binance.com/fapi/v1/{path}?symbol=BTCUSDT&startTime={start}&interval=1m",
                           "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest(), "body": text})
    return result


class FundingMarkProbeTest(unittest.TestCase):
    def test_blank_mark_and_boundary_mismatch_stay_distinct(self):
        result = replay(records())
        self.assertTrue(result[0]["mark_missing"])
        self.assertEqual(result[1]["boundary_matches"], {"minute_open": False, "previous_close": True})
        self.assertEqual(result[1]["boundary_error_bps"]["minute_open"], 100)

    def test_tampered_bytes_and_wrong_exchange_are_refused(self):
        changed = records()
        changed[0]["body"] += " "
        with self.assertRaisesRegex(ValueError, "digest"):
            replay(changed)
        changed[0]["url"] = changed[0]["url"].replace("fapi.binance.com", "invalid.example")
        with self.assertRaisesRegex(ValueError, "source"):
            replay(changed)
