"""Exercise the BTC archive mirror boundary without an Azure credential."""

from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
import hashlib
import io
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
from urllib.error import HTTPError, URLError

import btc_archive_monitor as monitor


NOW = datetime(2026, 12, 1, 12, 30, tzinfo=timezone.utc)
RUN = "32b95134-1956-4b96-a775-5bca55697997"
OTHER = "32b95134-1956-4b96-a775-5bca55697999"
ROOT = Path(__file__).resolve().parents[2]


def sas(permission, run=RUN):
    return (f"https://fixture.blob.core.windows.net/private/btc-archive-watch/{run}.json"
            f"?sr=b&sp={permission}&spr=https&sig=fixture-secret")


def heartbeat(**overrides):
    watch = {"schema": "algory-btc-archive-watch-v1", "runId": RUN, "state": "healthy", "recorderState": "recording",
             "watching": True, "stopReason": None, "diskReplayVerified": False, "sourceSha256": "a" * 64,
             "checkedAt": NOW.isoformat(), "heartbeatAt": (NOW - timedelta(seconds=2)).isoformat(),
             "counts": dict(accepted=42, disconnects=2, stale=1, gaps=0, recordingFailures=0),
             "ordersAuthorized": False, "executionQualified": False, "reason": "private metadata"}
    return {**watch, **overrides}


def fixture_collector(directory, started):
    """Write synthetic recording status until the process is killed by the test."""
    status = Path(directory) / "status.json"
    counts = dict.fromkeys(monitor.COUNTERS, 0)
    if status.exists():
        counts.update(json.loads(status.read_bytes())["counts"])
    while True:
        counts["accepted"] += 1
        row = dict(schema="algory-btc-archive-probe-v1", scope="Lighter public BTC perpetual market 1",
                   state="recording", startedAt=started, updatedAt=utc_millis(), healthy=True,
                   targetStartMs=None, targetEndMs=None, automationAuthorized=False, executionEnabled=False,
                   venueFundingVerified=False, counts=counts)
        temp = status.with_suffix(".tmp")
        temp.write_text(json.dumps(row), encoding="utf-8")
        try:
            temp.replace(status)
        except PermissionError:
            pass  # A reader can briefly hold the destination on Windows; retry next tick.
        time.sleep(0.25)


def utc_millis():
    return monitor.now_utc().isoformat(timespec="milliseconds").replace("+00:00", "Z")


class BlobFixture:
    def __init__(self):
        self.time = NOW
        self.body = None
        self.requests = []

    def open(self, request, timeout):
        self.requests.append((request, timeout))
        if request.get_method() == "PUT":
            self.body = request.data
            result = io.BytesIO()
            result.status = 201
        else:
            if self.body is None:
                raise URLError("fixture-secret")
            result = io.BytesIO(self.body)
            result.status = 200
        result.headers = {"Date": format_datetime(self.time, usegmt=True)}
        return result


class MonitorTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name).resolve()
        self.current = self.directory / "current.json"
        self.writer = dict(runId=RUN, writeUrl=sas("cw"), watchDirectory=str(self.directory))
        self.reader = dict(runId=RUN, readUrl=sas("r"))
        self.blob = BlobFixture()

    def write(self, watch):
        self.current.write_text(json.dumps(watch), encoding="utf-8")

    def publish(self):
        return monitor.publish(self.writer, lambda: self.blob.time, self.blob)

    def inspect(self):
        with patch.object(monitor, "now_utc", return_value=self.blob.time):
            return monitor.inspect(self.reader, self.blob)

    def test_capabilities_are_separate_and_scoped_to_the_exact_blob(self):
        for url in (sas("rw"), sas("r", OTHER), sas("r").replace("sr=b", "sr=c"),
                    sas("r").replace("https:", "http:"), sas("r").replace("spr=https", "spr=https,http"),
                    sas("r").replace("fixture.blob", "fixture.example/evil.blob"), sas("r") + "&sp=r"):
            with self.subTest(url=url), self.assertRaises(ValueError):
                monitor.capability({**self.reader, "readUrl": url}, "inspect")
        with self.assertRaises(ValueError):
            monitor.capability({**self.writer, "writeUrl": sas("r")}, "publish")
        self.assertEqual(monitor.capability(self.reader, "inspect")[1], sas("r"))
        self.assertEqual(monitor.capability(self.writer, "publish")[1], sas("cw"))
        # The transport refuses to follow a redirect for either capability.
        redirect_handler = next(handler for handler in monitor.blob_opener().handlers if isinstance(handler, monitor.NoRedirect))
        self.assertIsNone(redirect_handler.redirect_request(None, None, 302, None, {}, "https://example.com"))

    def test_publisher_and_independent_readback_exchange_bounded_status(self):
        self.write(heartbeat())
        self.assertEqual(self.publish()["state"], "healthy")
        result = self.inspect()
        self.assertEqual(result["state"], "healthy")
        self.assertEqual(result["mirrorSha256"], hashlib.sha256(self.blob.body).hexdigest())
        self.assertEqual(result["watch"]["counts"]["accepted"], 42)
        self.assertFalse(result["ordersAuthorized"])
        self.assertFalse(result["executionQualified"])
        for value in (self.blob.body.decode(), json.dumps(result)):
            self.assertNotIn("private metadata", value)
            self.assertNotIn("fixture-secret", value)
            self.assertNotIn(str(self.directory), value)
        put, get = [request for request, timeout in self.blob.requests if timeout == 10]
        self.assertEqual((put.get_method(), put.get_header("X-ms-blob-type")), ("PUT", "BlockBlob"))
        self.assertEqual((get.get_method(), get.get_header("Cache-control")), ("GET", "no-cache"))

    def test_publisher_loss_and_stale_local_watch_are_distinct(self):
        self.write(heartbeat())
        self.publish()
        self.blob.time = NOW + timedelta(seconds=46)
        self.assertEqual(self.inspect()["state"], "publisher-stale")
        self.publish()
        self.assertEqual(self.inspect()["state"], "watchdog-stale")
        self.write(heartbeat(checkedAt=self.blob.time.isoformat()))
        self.publish()
        self.assertEqual(self.inspect()["state"], "recorder-stale")
        self.write(heartbeat(checkedAt=self.blob.time.isoformat(), heartbeatAt=self.blob.time.isoformat()))
        self.publish()
        self.assertEqual(self.inspect()["state"], "healthy")

    def test_watchdog_reported_stale_uses_the_recorder_phase_deadline(self):
        for phase, limit in (("starting", 60), ("recording", 45), ("verifying", 1800)):
            for age in (limit, limit + 0.001):
                with self.subTest(phase=phase, age=age):
                    self.write(heartbeat(state="stale", recorderState=phase,
                                         heartbeatAt=(NOW - timedelta(seconds=age)).isoformat()))
                    self.publish()
                    expected = "recorder-stale" if age > limit else "watchdog-unavailable"
                    self.assertEqual(self.inspect()["state"], expected)

    def test_stale_label_alone_does_not_identify_collector_loss(self):
        old = heartbeat(state="stale", heartbeatAt=(NOW - timedelta(minutes=2)).isoformat())
        for change in (dict(heartbeatAt=None), dict(sourceSha256=None), dict(recorderState="failed"),
                       dict(counts=None), dict(recorderState=None)):
            with self.subTest(change=change):
                self.write({**old, **change})
                self.publish()
                self.assertEqual(self.inspect()["state"], "watchdog-unavailable")
        self.write(old)
        self.publish()
        self.blob.time = NOW + timedelta(seconds=46)
        self.assertEqual(self.inspect()["state"], "publisher-stale")
        self.publish()
        self.assertEqual(self.inspect()["state"], "watchdog-stale")
        self.write({**old, "watching": False, "stopReason": "watch-budget-ended"})
        self.publish()
        self.assertEqual(self.inspect()["state"], "watchdog-stopped")

    @unittest.skipUnless(shutil.which("bun"), "Bun is required for the collector process drill")
    def test_stopping_only_fixture_collector_is_observed_by_live_watchdog_and_reader(self):
        recorder = self.directory / RUN
        recorder.mkdir()
        started = utc_millis()
        collector_cmd = [sys.executable, "-B", "-c",
                         "import sys; from test_btc_archive_monitor import fixture_collector; "
                         "fixture_collector(*sys.argv[1:])", str(recorder), started]

        def spawn(cmd, cwd):
            process = subprocess.Popen(cmd, cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)

            def stop():
                if process.poll() is None:
                    process.kill()
                process.wait(timeout=10)

            self.addCleanup(stop)
            return process

        watch = self.directory / "watch"
        self.writer["watchDirectory"] = str(watch)
        workers = Path(__file__).resolve().parent
        first = spawn(collector_cmd, workers)
        watcher = spawn(["bun", str(ROOT / "scripts/watch-btc-archive.ts"), str(recorder),
                         "--follow", str(watch), "2"], ROOT)

        def observe(local_state, remote_state, timeout):
            end = time.monotonic() + timeout
            while time.monotonic() < end:
                self.assertIsNone(watcher.poll(), "watchdog exited")
                self.blob.time = monitor.now_utc()
                self.publish()
                receipt = monitor.inspect(self.reader, self.blob)
                if (receipt["state"] == remote_state and receipt["watch"]
                        and receipt["watch"]["state"] == local_state):
                    return receipt
                time.sleep(0.5)
            self.fail(f"Expected {local_state}/{remote_state}; last observation: {receipt}")

        live = observe("healthy", "healthy", 15)
        first.kill()
        first.wait(timeout=10)
        frozen = (recorder / "status.json").read_bytes()
        final_tick = json.loads(frozen)
        alert = observe("stale", "recorder-stale", 60)
        sample = alert["watch"]
        self.assertTrue(sample["watching"])
        self.assertEqual(sample["sourceSha256"], hashlib.sha256(frozen).hexdigest())
        self.assertEqual(sample["heartbeatAt"], final_tick["updatedAt"])
        self.assertEqual(sample["counts"], final_tick["counts"])
        self.assertGreater(monitor.instant(sample["checkedAt"]), monitor.instant(live["watch"]["checkedAt"]))
        self.assertGreater(monitor.instant(alert["publishedAt"]), monitor.instant(live["publishedAt"]))
        self.assertEqual((recorder / "status.json").read_bytes(), frozen)
        spawn(collector_cmd, workers)
        recovered = observe("healthy", "healthy", 15)
        self.assertGreater(recovered["watch"]["counts"]["accepted"], sample["counts"]["accepted"])
        self.assertGreater(monitor.instant(recovered["watch"]["heartbeatAt"]), monitor.instant(sample["heartbeatAt"]))

    def test_cached_healthy_response_cannot_hide_an_outage_from_the_reader(self):
        self.write(heartbeat())
        self.publish()
        config = self.directory / "reader.json"
        config.write_text(json.dumps(self.reader), encoding="utf-8")
        # Both body and HTTP Date remain frozen. At exactly the clock tolerance
        # the response is admissible; outside it neither clock direction is safe.
        for seconds, state, code in ((0, "healthy", 0), (5, "healthy", 0), (6, "clock-invalid", 2),
                                     (60, "clock-invalid", 2), (-6, "clock-invalid", 2)):
            with self.subTest(seconds=seconds), patch.object(monitor, "now_utc", return_value=NOW + timedelta(seconds=seconds)):
                with patch("sys.argv", ["monitor", "inspect", str(config)]), patch("sys.stdout", new=io.StringIO()) as out:
                    with patch.object(monitor, "blob_opener", return_value=self.blob):
                        self.assertEqual(monitor.main(), code)
                    receipt = json.loads(out.getvalue())
                self.assertEqual(receipt["state"], state)
                self.assertEqual(receipt["cloudAt"], NOW.isoformat())
                self.assertFalse(receipt["ordersAuthorized"])
                self.assertFalse(receipt["executionQualified"])

    def test_missing_wrong_run_or_invalid_watch_never_recycles_last_healthy(self):
        self.write(heartbeat())
        self.publish()
        for sample in (None, heartbeat(runId=OTHER), heartbeat(executionQualified=True),
                       heartbeat(counts={"accepted": True}), heartbeat(diskReplayVerified=True)):
            if sample is None:
                self.current.unlink()
            else:
                self.write(sample)
            self.assertEqual(self.publish()["state"], "watchdog-unavailable")
            self.assertIsNone(self.inspect()["watch"])
        self.write(heartbeat(watching=False, stopReason="watch-budget-ended"))
        self.publish()
        self.assertEqual(self.inspect()["state"], "watchdog-stopped")

    def test_cloud_timestamp_bounds_and_final_state_grants_no_execution(self):
        for state, recorder, replay, reported in (
            ("failed", "failed", False, "failed"),
            ("unverified-final", "verified", False, "unverified-final"),
            ("verified", "verified", True, "archive-replay-attested"),
        ):
            self.blob.time = NOW
            self.write(heartbeat(state=state, recorderState=recorder, diskReplayVerified=replay,
                                 watching=False, stopReason="recorder-finalized"))
            self.publish()
            self.blob.time = NOW + timedelta(days=1)
            self.assertEqual(self.inspect()["state"], reported)
            self.assertFalse(self.inspect()["executionQualified"])
            self.blob.time = NOW - timedelta(seconds=6)
            self.assertEqual(self.inspect()["state"], "clock-invalid")

    def test_remote_failures_cannot_reuse_a_healthy_readback(self):
        self.assertEqual(self.inspect()["state"], "mirror-unreachable")
        self.write(heartbeat())
        self.publish()
        correct = json.loads(self.blob.body)
        invalid_bodies = (b"x" * (monitor.MAX_BYTES + 1), b"[]", b"{}", b"\xff",
                          json.dumps({**correct, "runId": OTHER}).encode(),
                          json.dumps({**correct, "watch": heartbeat(runId=OTHER)}).encode())
        for body in invalid_bodies:
            self.blob.body = body
            result = self.inspect()
            self.assertEqual(result["state"], "invalid-mirror")
            self.assertIsNone(result["watch"])
        with patch.object(self.blob, "open", side_effect=HTTPError(sas("r"), 403, "fixture-secret", {}, None)):
            result = self.inspect()
        self.assertEqual(result["state"], "mirror-unreachable")
        self.assertNotIn("fixture-secret", json.dumps(result))

    def test_cli_redacts_transport_errors(self):
        config = self.directory / "publisher.json"
        config.write_text(json.dumps(self.writer), encoding="utf-8")
        with patch("sys.argv", ["btc_archive_monitor.py", "publish", str(config)]), patch("sys.stdout", new=io.StringIO()) as output:
            with patch.object(monitor, "blob_opener", side_effect=URLError(sas("cw"))):
                self.assertEqual(monitor.main(), 2)
            self.assertEqual(json.loads(output.getvalue()), dict(state="command-failed", action="publish"))

    def test_text_mode_shows_heartbeat_and_retains_exit_status(self):
        config = self.directory / "reader.json"
        config.write_text(json.dumps(self.reader), encoding="utf-8")
        self.write(heartbeat())
        self.publish()
        self.blob.time += timedelta(seconds=46)
        with patch("sys.argv", ["btc_archive_monitor.py", "inspect", str(config), "--text"]):
            with patch("sys.stdout", new=io.StringIO()) as output, patch.object(monitor, "blob_opener", return_value=self.blob):
                with patch.object(monitor, "now_utc", return_value=self.blob.time):
                    self.assertEqual(monitor.main(), 2)
                text = output.getvalue()
        self.assertIn("publisher-stale", text)
        self.assertIn("recorder heartbeat", text)
        self.assertIn("42 frames", text)
        self.assertNotIn("fixture-secret", text)

    @unittest.skipUnless(shutil.which("bun"), "Bun is required for the watchdog process drill")
    def test_real_watchdog_follow_output_crosses_the_mirror_contract(self):
        recorder = self.directory / RUN
        recorder.mkdir()
        watch = self.directory / "watch"
        now = monitor.now_utc()
        status = {"schema": "algory-btc-archive-probe-v1", "scope": "Lighter public BTC perpetual market 1",
                  "state": "failed", "startedAt": now.strftime("%Y-%m-%dT%H:%M:%S.000Z"),
                  "finishedAt": now.strftime("%Y-%m-%dT%H:%M:%S.000Z"), "targetStartMs": None, "targetEndMs": None,
                  "automationAuthorized": False, "executionEnabled": False, "venueFundingVerified": False,
                  "errors": ["fixture failure with private metadata"]}
        recorder.joinpath("status.json").write_text(json.dumps(status), encoding="utf-8")
        result = subprocess.run(["bun", str(ROOT / "scripts/watch-btc-archive.ts"), str(recorder), "--follow", str(watch), "1"],
                                cwd=ROOT, capture_output=True, timeout=15)
        self.assertEqual(result.returncode, 1, result.stderr.decode())
        self.writer["watchDirectory"] = str(watch)
        self.blob.time = monitor.now_utc()
        self.assertEqual(self.publish()["state"], "failed")
        self.blob.time += timedelta(days=1)
        receipt = self.inspect()
        self.assertEqual(receipt["state"], "failed")
        self.assertEqual(receipt["watch"]["sourceSha256"], hashlib.sha256(recorder.joinpath("status.json").read_bytes()).hexdigest())
        self.assertNotIn("private metadata", json.dumps(receipt))


if __name__ == "__main__":
    unittest.main()
