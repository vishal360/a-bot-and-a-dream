import io
import unittest
import zipfile

from qualia_history_inventory import HOUR, decode


class HistoryInventoryTest(unittest.TestCase):
    start = 1609459200000

    def archive(self, hours, price="100"):
        data = io.BytesIO()
        lines = ["open_time,open,high,low,close,volume,close_time"]
        for hour in hours:
            ts = self.start + hour * HOUR
            lines.append(f"{ts},{price},101,99,100,1,{ts + HOUR - 1}")
        with zipfile.ZipFile(data, "w") as archive:
            archive.writestr("BTCUSDT-1h-2021-01.csv", "\n".join(lines))
        return data.getvalue()

    def test_missing_hours_are_counted_at_edges_and_inside(self):
        bars, missing = decode(self.archive([1, 3]), 2021, 1)
        self.assertEqual(([b["openTime"] for b in bars], missing),
                         ([self.start + HOUR, self.start + 3 * HOUR], 742))

    def test_refuses_duplicate_out_of_window_and_nonfinite(self):
        for hours, price in [([0, 0], "100"), ([744], "100"), ([0], "nan")]:
            with self.subTest(hours=hours, price=price), self.assertRaises(ValueError):
                decode(self.archive(hours, price), 2021, 1)
