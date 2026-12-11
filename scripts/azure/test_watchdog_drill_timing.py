"""Offline reader timing and acknowledgement tests."""
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

import watchdog_drill as drill


class ReaderTimingTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.run = Path(scratch.name) / "run"
        self.receipt = self.run.with_name("receipt.jsonl")
        self.seconds = 0
        self.freeze_at = 853   # First stale observation at t=899.
        self.resume_at = 1257  # One second before recovery would expire.
        self.ack_delay = 299
        self.answer = "1234abcd"
        self.patch(drill.time, "monotonic", side_effect=lambda: self.seconds)
        self.patch(drill.time, "sleep", side_effect=self.advance)
        self.patch(drill.monitor, "now_utc", side_effect=lambda: self.stamp(self.seconds))
        self.patch(drill.monitor, "file_json", side_effect=self.sample)
        self.patch(drill.monitor, "watchdog_fields", side_effect=lambda watch, run_id: watch)
        self.patch(drill.secrets, "token_hex", return_value="1234abcd")
        self.tty = self.patch(drill.sys.stdin, "isatty", return_value=True)
        self.ack = self.patch(drill, "read_acknowledgement", side_effect=self.acknowledge)
        self.patch(drill, "print", create=True)

    def patch(self, target, name, **kwargs):
        patcher = patch.object(target, name, **kwargs)
        self.addCleanup(patcher.stop)
        return patcher.start()

    def advance(self, seconds):
        self.seconds += seconds

    @staticmethod
    def stamp(seconds):
        return datetime(2026, 1, 1, tzinfo=timezone.utc) + timedelta(seconds=seconds)

    def sample(self, path):
        tick = self.seconds
        if self.freeze_at <= tick < self.resume_at:
            tick = self.freeze_at
        published = self.stamp(tick).isoformat()
        watch = dict(state="healthy", watching=True, checkedAt=published, heartbeatAt=published,
                     counts={"accepted": tick})
        return (dict(schema=drill.monitor.MIRROR_SCHEMA, runId=self.run.name, publishedAt=published,
                     watch=watch), str(tick).encode())

    def acknowledge(self, deadline):
        self.assertEqual(deadline, self.seconds + 300)
        self.advance(self.ack_delay)
        return self.answer

    def rows(self):
        return [json.loads(line) for line in self.receipt.read_text().splitlines()]

    def check_timeout(self, phase, seconds):
        with self.assertRaisesRegex(TimeoutError, phase):
            drill.reader(self.run, self.receipt, False)
        last = self.rows()[-1]
        self.assertEqual((last["event"], last["phase"], last["timeoutSeconds"]),
                         ("timeout", phase, seconds))

    def test_late_alert_and_late_valid_ack_each_get_full_next_window(self):
        drill.reader(self.run, self.receipt, False)
        self.assertEqual(self.seconds, 1257)
        self.assertEqual([r["event"] for r in self.rows()],
                         ["healthy", "alert-displayed", "operator-acknowledged", "recovered"])

    def test_setup_expires(self):
        self.freeze_at = 1000
        self.check_timeout("setup", 900)
        self.assertEqual(self.seconds, 900)
        self.ack.assert_not_called()

    def test_ack_deadline_rejects_late_correct_id(self):
        self.ack_delay = 300
        self.check_timeout("acknowledgement", 300)
        self.assertEqual(self.rows()[-1]["alertId"], "1234abcd")

    def test_no_input_records_timeout(self):
        self.ack.side_effect = TimeoutError
        self.check_timeout("acknowledgement", 300)
        self.assertNotIn("operator-acknowledged", [r["event"] for r in self.rows()])

    def test_recovery_expires_sixty_seconds_after_ack(self):
        self.resume_at = 1258
        self.check_timeout("recovery", 60)
        self.assertEqual(self.seconds, 1258)

    def test_wrong_id_is_not_acknowledged(self):
        self.answer = "invalid"
        with self.assertRaisesRegex(ValueError, "did not match"):
            drill.reader(self.run, self.receipt, False)
        self.assertEqual(self.rows()[-1]["event"], "alert-displayed")

    def test_redirected_input_rejected_before_start(self):
        self.tty.return_value = False
        with self.assertRaisesRegex(ValueError, "interactive reader terminal"):
            drill.reader(self.run, self.receipt, False)
        self.assertFalse(self.receipt.exists())

    def test_rehearsal_skips_input_and_does_not_claim_delivery(self):
        self.tty.return_value = False
        self.resume_at = 958
        drill.reader(self.run, self.receipt, True)
        self.ack.assert_not_called()
        self.assertEqual([r["event"] for r in self.rows()],
                         ["healthy", "alert-displayed", "rehearsal-only-no-operator", "recovered"])


class ConsoleInputTests(unittest.TestCase):
    def test_partial_line_times_out_without_closing_input(self):
        read_fd, write_fd = os.pipe()
        with os.fdopen(read_fd, "rb") as source, os.fdopen(write_fd, "wb") as writer:
            writer.write(b"part")
            writer.flush()
            with patch.object(drill.sys, "stdin", source), self.assertRaises(TimeoutError):
                drill.read_acknowledgement(time.monotonic() + 0.1)

    def test_completed_line_is_received(self):
        read_fd, write_fd = os.pipe()
        with os.fdopen(read_fd, "rb") as source, os.fdopen(write_fd, "wb") as writer:
            writer.write(b"1234abcd\n")
            writer.flush()
            with patch.object(drill.sys, "stdin", source):
                self.assertEqual(drill.read_acknowledgement(time.monotonic() + 5), "1234abcd")


if __name__ == "__main__":
    unittest.main()
