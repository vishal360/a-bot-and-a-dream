"""Check relay deadlines at the real sender/receiver pipe boundary without SSH."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import watchdog_ssh as relay
from test_btc_archive_monitor import heartbeat, NOW, RUN


class RelayTimingTests(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        root = Path(scratch.name)
        self.source = root / RUN
        self.source.mkdir()
        self.journal = self.source / "source.jsonl"
        self.journal.touch()
        mirror = dict(schema=relay.monitor.MIRROR_SCHEMA, runId=RUN,
                      publishedAt=NOW.isoformat(), watch=heartbeat())
        body = json.dumps(mirror).encode()
        (self.source / "mirror.json").write_bytes(body)
        self.stop = dict(runId=RUN, event="publisher-stopped", mirrorSha256=hashlib.sha256(body).hexdigest())
        self.vm = root / "reader"
        self.vm.mkdir()

    def stream(self, advance):
        self.clock = 0

        def sleep(seconds):
            self.clock += seconds
            advance(self.clock)

        command = [sys.executable, "-B", relay.__file__, "receive", RUN]
        with subprocess.Popen(command, cwd=self.vm, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
            try:
                with patch.object(relay.time, "monotonic", lambda: self.clock), patch.object(relay.time, "sleep", sleep):
                    relay.stream(self.source, proc)
            finally:
                proc.stdin.close()
                self.assertEqual(proc.wait(timeout=5), 0)

    def test_late_stop_gets_full_outage_window(self):
        # Exercise the last setup second and finish at the last outage second.
        def advance(now):
            if now == relay.SETUP_SECONDS - 1:
                self.journal.write_text(json.dumps(self.stop) + "\n")
            if now == relay.SETUP_SECONDS + relay.OUTAGE_SECONDS - 2:
                (self.source / "relay-finished").touch()

        self.stream(advance)
        self.assertEqual((self.source / "mirror.json").read_bytes(), (self.vm / RUN / "mirror.json").read_bytes())

    def test_only_complete_stop_for_acknowledged_digest_changes_phase(self):
        with self.assertRaisesRegex(TimeoutError, "setup"):
            self.journal.write_text(json.dumps({**self.stop, "mirrorSha256": "0" * 64}) + "\n" + json.dumps(self.stop))
            self.stream(lambda now: None)
        self.assertEqual(self.clock, relay.SETUP_SECONDS)

    def test_repeated_stale_mirror_does_not_extend_outage(self):
        self.journal.write_text(json.dumps(self.stop) + "\n")
        with self.assertRaisesRegex(TimeoutError, "after the publisher stop"):
            self.stream(lambda now: None)
        self.assertEqual(self.clock, relay.OUTAGE_SECONDS)
