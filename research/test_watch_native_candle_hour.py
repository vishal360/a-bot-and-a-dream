"""Exercise detached process and abrupt collector loss without contacting Lighter."""
import hashlib
import json
import os
from contextlib import contextmanager
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import Mock, patch

import watch_native_candle_hour as watch


def until(path, predicate):
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline:
        try:
            record = json.loads(path.read_bytes())
            if predicate(record):
                return record
            if record.get("status") == "failed":
                raise AssertionError(f"fixture failed before expected receipt: {record}")
        except FileNotFoundError:
            pass
        time.sleep(0.05)
    raise AssertionError(f"timed out waiting for {path}")


def fixture_worker(directory):
    path = directory / "capture.ndjson.heartbeat.json"
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        tmp = directory / "fixture-beat.tmp"
        tmp.write_text(json.dumps({"pid": os.getpid(), "status": "recording", "updatedAtMs": watch.now_ms()}))
        tmp.replace(path)
        time.sleep(0.1)


def fixture_supervisor(directory):
    monitor = watch.monitor

    def monitor_worker(directory, command, bun, start, deadline, **options):
        return monitor(directory, [sys.executable, __file__, "worker", str(directory)],
                       bun, start, time.monotonic() + 15, interval=0.1, **options)

    with patch.object(watch, "monitor", side_effect=monitor_worker):
        watch.supervise(directory, "unused", watch.now_ms() + 30_000)


class Lifecycle(unittest.TestCase):
    def test_launch_options_and_single_supervisor_claim(self):
        iso = "2027-01-15T08:00:00Z"
        start = 1_800_000_000_000
        for flags in ([], ["--no-rest-cross-check"]):
            with self.subTest(flags=flags), tempfile.TemporaryDirectory() as tmp:
                directory = Path(tmp) / "run"
                argv = [watch.__file__, str(directory), "--hour-start", iso, *flags]
                with (patch.object(sys, "argv", argv), patch("builtins.print"),
                      patch.object(watch, "now_ms", return_value=start - 60_000),
                      patch.object(watch.shutil, "which", return_value="bun"),
                      patch.object(watch, "detached", return_value=Mock(pid=42)) as launch):
                    self.assertEqual(watch.main(), 0)
                command = launch.call_args.args[0]
                self.assertEqual("--no-rest-cross-check" in command, bool(flags))
                with (patch.object(sys, "argv", command[1:]),
                      patch.object(watch.shutil, "which", return_value="bun"),
                      patch.object(watch, "supervise", return_value=True) as supervise):
                    self.assertEqual(watch.main(), 0)
                    with self.assertRaises(FileExistsError):
                        watch.main()
                    supervise.assert_called_once_with(directory.resolve(), "bun", start, not flags)

    def test_heartbeat_can_be_replaced_during_read(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            path = directory / "capture.ndjson.heartbeat.json"
            staged = directory / "next.tmp"
            previous = {"pid": 42, "updatedAtMs": 1}
            current = {"pid": 42, "updatedAtMs": 2}
            path.write_text(json.dumps(previous))
            staged.write_text(json.dumps(current))
            if os.name == "nt":
                # Pause the actual Windows directory reader after it obtains the
                # entry, then replace before it consumes that generation's metadata.
                os.utime(path, (1_800_000_000, 1_800_000_000))
                os.utime(staged, (1_800_000_010, 1_800_000_010))
                scandir = os.scandir

                @contextmanager
                def overlap(directory):
                    with scandir(directory) as entries:
                        entry = next(item for item in entries if item.name == path.name)
                        staged.replace(path)
                        yield [entry]

                with patch.object(watch.os, "scandir", overlap):
                    self.assertEqual(watch.live_heartbeat_ms(directory, 42), 1_800_000_000_000)
                self.assertEqual(watch.live_heartbeat_ms(directory, 42), 1_800_000_010_000)
            else:
                original_open = Path.open

                @contextmanager
                def overlap(path, mode):
                    with original_open(path, mode) as stream:
                        staged.replace(path)
                        yield stream

                with patch.object(Path, "open", overlap):
                    self.assertEqual(watch.live_heartbeat_ms(directory, 42), previous["updatedAtMs"])
            self.assertEqual(watch.read_heartbeat(directory, 42), current)

    @unittest.skipUnless(os.name == "nt", "Windows receipt sharing violation")
    def test_status_publication_waits_for_reader(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            watch.publish(directory, "first")
            path = directory / "watch.json"
            with path.open("rb") as reader:
                def release_reader(seconds):
                    self.assertEqual(json.load(reader)["status"], "first")
                    reader.close()

                with patch.object(watch.time, "sleep", side_effect=release_reader) as retry:
                    watch.publish(directory, "second")
                retry.assert_called_once()
            self.assertEqual(json.loads(path.read_bytes())["status"], "second")

    def test_launcher_termination_and_collector_loss(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            # A Windows venv's python.exe is a redirector with its own PID.
            # Start the fixture tree with the interpreter that runs its code
            # so killing the launcher and collector targets the actual processes.
            python = sys._base_executable if os.name == "nt" else sys.executable
            launcher = subprocess.Popen([python, __file__, "launch", tmp],
                                        stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
            try:
                path = directory / "watch.json"
                before = until(path, lambda r: r.get("heartbeatAtMs") is not None)
                collector = before["collectorPid"]
                self.assertIsNone(launcher.poll())
                launcher.kill()
                launcher.wait(timeout=5)
                cutoff = until(path, lambda r: r.get("heartbeatAtMs") is not None)["heartbeatAtMs"]
                after = until(path, lambda r: r.get("heartbeatAtMs", 0) > cutoff)
                self.assertEqual(after["collectorPid"], collector)
                self.assertEqual(before["watchdogPid"], after["watchdogPid"])
                os.kill(collector, signal.SIGTERM)
                receipt = until(path, lambda r: r["status"] == "failed")
                self.assertEqual((receipt["nativeStatus"], receipt["restStatus"]), ("failed", "not-run"))
                self.assertIn("without a pinned terminal heartbeat", receipt["reason"])
            finally:
                if launcher.poll() is None:
                    launcher.kill()
                # The detached supervisor also owns the pipe's write end. EOF
                # follows its bounded monitor's cleanup, even on early test failure.
                launcher.communicate(timeout=30)


class CrossCheck(unittest.TestCase):
    start = 1_800_000_000_000
    capture_pin = "a" * 64
    bundle_pin = "b" * 64
    manifest = b'{"example": true}\n'
    manifest_pin = hashlib.sha256(manifest).hexdigest()

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.directory = Path(tmp.name)
        self.bundle = self.directory / "rest-bundle"
        self.ready = self.start + watch.HOUR + watch.REST_FINALITY_MS
        self.clock = self.ready - 3000
        self.elapsed = 0
        self.calls = []
        self.native_status = "hourly-match"
        self.fetch_status = "sealed"
        self.compare_status = "hour-match"
        self.freeze = False
        self.timeout = False
        self.child = Mock(pid=42, returncode=0)
        self.child.poll.return_value = 0
        closed = self.start + watch.HOUR + 300
        run_id = "cab09b22-495b-4553-8f40-2d58374424c1"
        self.clocks = {"status": "receipt-clocks-verified", "pid": 42, "runId": run_id,
                       "observations": 100, "closedMs": closed, "terminalStatus": "target-reached"}
        beat = {"pid": 42, "runId": run_id, "updatedAtMs": closed, "closedMs": closed,
                "count": 100, "status": "completed", "sha256": self.capture_pin}
        (self.directory / "capture.ndjson.heartbeat.json").write_text(json.dumps(beat))

    def sleep(self, seconds):
        self.elapsed += seconds
        if not self.freeze:
            self.clock += round(seconds * 1000)

    def cli(self, command, *, cwd, stdin, stdout, stderr, timeout):
        self.assertEqual(cwd, watch.ROOT)
        self.assertLessEqual(timeout, 60)
        script = Path(command[1]).stem
        self.calls.append(script)
        if script == "inspect-lighter-btc-candle-hour":
            self.assertEqual(command[2:], [str(self.directory / "capture.ndjson"), self.capture_pin])
            result = {"status": self.native_status, "sourceSha256": self.capture_pin,
                      "startMs": self.start, "endMs": self.start + watch.HOUR, "clockEvidence": self.clocks}
            code = int(self.native_status != "hourly-match")
        elif script == "fetch-lighter-btc-candles":
            self.assertGreaterEqual(self.clock, self.ready)
            self.assertEqual(command[2:], ["--from", "2027-01-15T08:00:00Z",
                                           "--to", "2027-01-15T09:00:00Z", "--out", str(self.bundle)])
            if self.timeout:
                raise subprocess.TimeoutExpired(command, timeout)
            self.bundle.mkdir()
            (self.bundle / "manifest.json").write_bytes(self.manifest)
            result = {"status": self.fetch_status, "bundleSha256": self.bundle_pin, "output": str(self.bundle)}
            code = int(self.fetch_status != "sealed")
        else:
            self.assertEqual(script, "compare-lighter-btc-candle-hour")
            self.assertEqual(command[2:], [str(self.directory / "capture.ndjson"), self.capture_pin,
                                           str(self.bundle), self.manifest_pin])
            self.assertEqual(self.receipt()["manifestSha256"], self.manifest_pin)
            result = {"status": self.compare_status, "native": {"sourceSha256": self.capture_pin},
                      "rest": {"fromMs": self.start, "toMs": self.start + watch.HOUR,
                               "manifestSha256": self.manifest_pin, "bundleSha256": self.bundle_pin}}
            code = int(self.compare_status != "hour-match")
        stdout.write(json.dumps(result).encode())
        return subprocess.CompletedProcess(command, code)

    def receipt(self):
        return json.loads((self.directory / "watch.json").read_bytes())

    def run_monitor(self, **options):
        with (patch.object(watch.subprocess, "Popen", return_value=self.child),
              patch.object(watch.subprocess, "run", side_effect=self.cli),
              patch.object(watch, "now_ms", side_effect=lambda: self.clock),
              patch.object(watch.time, "monotonic", side_effect=lambda: self.elapsed),
              patch.object(watch.time, "sleep", side_effect=self.sleep)):
            return watch.monitor(self.directory, ["fixture"], "bun", self.start, 20, **options)

    def test_verified_native_then_exact_final_hour_once(self):
        self.assertTrue(self.run_monitor())
        record = self.receipt()
        self.assertEqual((record["nativeStatus"], record["restStatus"]), ("verified", "verified"))
        self.assertEqual(record["sha256"], self.capture_pin)
        self.assertEqual(record["manifestSha256"], self.manifest_pin)
        self.assertEqual(self.elapsed, 3)
        self.assertEqual(self.calls, ["inspect-lighter-btc-candle-hour", "fetch-lighter-btc-candles",
                                     "compare-lighter-btc-candle-hour"])
        for filename, status in [("inspection.json", "hourly-match"), ("rest-fetch.json", "sealed"),
                                 ("comparison.json", "hour-match")]:
            self.assertEqual(json.loads((self.directory / filename).read_bytes())["status"], status)

    def test_opt_out(self):
        self.assertTrue(self.run_monitor(rest_cross_check=False))
        self.assertEqual(self.receipt()["restStatus"], "disabled")
        self.assertEqual(len(self.calls), 1)

    def test_native_failure(self):
        self.native_status = "capture-incomplete"
        self.assertFalse(self.run_monitor())
        self.assertEqual(self.receipt()["nativeStatus"], "failed")
        self.assertEqual(self.receipt()["restStatus"], "not-run")
        self.assertEqual(len(self.calls), 1)

    def test_same_hour_from_another_run_cannot_start_rest(self):
        self.clocks["runId"] = "28e7b833-c954-4bdc-a40e-b267d51c9fea"
        self.assertFalse(self.run_monitor())
        self.assertIn("identity", self.receipt()["reason"])
        self.assertEqual(self.calls, ["inspect-lighter-btc-candle-hour"])

    def test_terminal_count_must_match_the_independent_inspection(self):
        self.clocks["observations"] -= 1
        self.assertFalse(self.run_monitor())
        self.assertEqual(self.receipt()["restStatus"], "not-run")

    def test_legacy_hourly_match_cannot_qualify_a_durable_run(self):
        self.clocks = {"status": "legacy-wall-only"}
        self.assertFalse(self.run_monitor())
        self.assertEqual(self.receipt()["nativeStatus"], "failed")

    def test_incomplete_fetch(self):
        self.fetch_status = "incomplete"
        self.assertFalse(self.run_monitor())
        record = self.receipt()
        self.assertEqual((record["nativeStatus"], record["restStatus"]), ("verified", "failed"))
        self.assertEqual(record["fetchStatus"], "incomplete")
        self.assertEqual(record["manifestSha256"], self.manifest_pin)
        self.assertEqual(len(self.calls), 2)

    def test_comparison_mismatch(self):
        self.compare_status = "hour-mismatch"
        self.assertFalse(self.run_monitor())
        record = self.receipt()
        self.assertEqual(record["nativeStatus"], "verified")
        self.assertEqual(record["comparison"], "hour-mismatch")
        self.assertEqual(record["status"], "failed")
        self.assertEqual(len(self.calls), 3)

    def test_fetch_timeout(self):
        self.timeout = True
        self.assertFalse(self.run_monitor())
        self.assertEqual(self.receipt()["failedStage"], "rest-fetch")
        self.assertEqual(len(self.calls), 2)

    def test_wall_clock_stall_bounds_finality_wait(self):
        self.freeze = True
        self.assertFalse(self.run_monitor())
        self.assertEqual(self.receipt()["failedStage"], "rest-finality")
        self.assertEqual(self.elapsed, 90)
        self.assertEqual(len(self.calls), 1)


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] in ("worker", "watch", "launch"):
        mode, location = sys.argv[1:]
        directory = Path(location)
        if mode == "worker":
            fixture_worker(directory)
        elif mode == "watch":
            fixture_supervisor(directory)
        else:
            supervisor = watch.detached([sys.executable, __file__, "watch", location], sys.stdout.buffer)
            supervisor.wait()
    else:
        unittest.main()
