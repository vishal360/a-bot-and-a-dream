"""Regression checks for cloud-run status and the local dashboard boundary."""

from datetime import datetime, timezone
import importlib.util
import io
import json
from pathlib import Path
import threading
import unittest
from unittest.mock import patch
from unittest.mock import MagicMock
from urllib.error import URLError
from urllib.request import urlopen
from http.server import ThreadingHTTPServer


def module(name):
    path = Path(__file__).with_name(name + ".py")
    spec = importlib.util.spec_from_file_location(name, path)
    loaded = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loaded)
    return loaded


publisher = module("acceptance_status")
dashboard = module("acceptance_dashboard")
NOW = datetime(2026, 12, 1, 12, 30, tzinfo=timezone.utc)
RUN_ID = "3a681b9a-ef3b-4c9f-b1cd-3525d9f0cb54"


class StatusTests(unittest.TestCase):
    def run_record(self, **changes):
        return dict(updatedAt=NOW.isoformat(), complete=False, healthy=True, phase="observing", **changes)

    def test_fresh_heartbeat_is_running(self):
        self.assertEqual(publisher.classify(self.run_record(), True, NOW)[0], "running")

    def test_missing_or_stale_process_does_not_show_healthy(self):
        self.assertEqual(publisher.classify(self.run_record(), False, NOW)[0], "stopped")
        run = self.run_record()
        run["updatedAt"] = "2026-12-01T12:26:00Z"
        self.assertEqual(publisher.classify(run, True, NOW)[0], "stalled")

    def test_future_heartbeat_is_unknown(self):
        run = self.run_record()
        run["updatedAt"] = "2026-12-01T12:31:00Z"
        self.assertEqual(publisher.classify(run, True, NOW)[0], "unknown")

    def test_reported_pass_requires_independent_verification(self):
        run = self.run_record()
        run.update(complete=True, sustainedFeedAccepted=True)
        self.assertEqual(publisher.classify(run, False, NOW)[0], "verifying")
        self.assertEqual(publisher.classify(run, False, NOW, {"sustainedFeedAccepted": True})[0], "failed")
        verified = dict(status="verified-completed", sustainedFeedAccepted=True)
        self.assertEqual(publisher.classify(run, False, NOW, verified)[0], "passed")

    def test_completed_failure_remains_failed_after_service_exit(self):
        run = self.run_record()
        run["complete"] = True
        verification = dict(status="failed-or-unverifiable", failures=["Insufficient healthy time"])
        self.assertEqual(publisher.classify(run, False, NOW, verification), ("failed", "Insufficient healthy time"))


class DashboardTests(unittest.TestCase):
    def config(self):
        return dict(readUrl="https://example.blob.core.windows.net/status/status.json?sig=private", runId=RUN_ID)

    def test_only_signed_azure_https_sources_are_accepted(self):
        dashboard.validate_config(self.config())
        for url in ["http://example.blob.core.windows.net/a?sig=x", "https://example.com/a?sig=x", "https://example.blob.core.windows.net/a", "https://user:password@example.blob.core.windows.net/a?sig=x"]:
            with self.subTest(url=url), self.assertRaises(ValueError):
                dashboard.validate_config(dict(self.config(), readUrl=url))

    def test_failed_refresh_keeps_the_last_snapshot_and_hides_signed_url(self):
        status = dashboard.CloudStatus(self.config())
        status.latest = dict(version=1, runId=RUN_ID, state="running")
        status.cloud_at = NOW
        status.received_at = dashboard.time.monotonic()
        with patch.object(status.opener, "open", side_effect=URLError("sig=private")):
            result = status.read()
        self.assertFalse(result["sourceReachable"])
        self.assertEqual(result["snapshot"]["state"], "running")
        self.assertNotIn("sig=private", json.dumps(result))

    def test_wrong_run_is_rejected(self):
        status = dashboard.CloudStatus(self.config())
        response = io.BytesIO(json.dumps(dict(version=1, runId="other")).encode())
        response.headers = {"Date": "Tue, 01 Dec 2026 12:30:00 GMT"}
        with patch.object(status.opener, "open", return_value=response):
            result = status.read()
        self.assertIsNone(result["snapshot"])
        self.assertFalse(result["sourceReachable"])

    def test_http_dashboard_never_exposes_its_read_capability(self):
        status = dashboard.CloudStatus(self.config())
        server = ThreadingHTTPServer(("127.0.0.1", 0), dashboard.make_handler(status))
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            root = "http://127.0.0.1:" + str(server.server_port)
            with urlopen(root + "/health") as response:
                self.assertEqual(json.load(response)["runId"], RUN_ID)
            with urlopen(root) as response:
                body = response.read().decode()
                self.assertIn("24-hour acceptance run", body)
                self.assertNotIn("sig=private", body)
                self.assertIn("frame-ancestors 'none'", response.headers["Content-Security-Policy"])
        finally:
            server.shutdown()
            server.server_close()
            worker.join()

    def test_dashboard_port_is_exclusive_on_windows(self):
        status = dashboard.CloudStatus(self.config())
        server = dashboard.DashboardServer(("127.0.0.1", 0), dashboard.make_handler(status))
        try:
            with self.assertRaises(OSError):
                dashboard.DashboardServer(server.server_address, dashboard.make_handler(status))
        finally:
            server.server_close()


class PublicationTests(unittest.TestCase):
    def test_final_snapshot_is_uploaded_before_timer_is_disabled(self):
        response = MagicMock()
        response.__enter__.return_value.status = 201
        config = dict(runId=RUN_ID, writeUrl="https://example.blob.core.windows.net/a?sig=private")
        record = dict(state="passed", publishedAt=NOW.isoformat())
        with patch.object(publisher, "snapshot", return_value=record), patch.object(publisher, "urlopen", return_value=response) as upload, patch.object(publisher.subprocess, "run") as stop, patch("sys.stdout", new=io.StringIO()) as output:
            publisher.publish(config)
            self.assertEqual(upload.call_count, 1)
            stop.assert_called_once()
            self.assertNotIn("sig=private", output.getvalue())

    def test_failed_upload_keeps_retry_timer_and_redacts_signed_url(self):
        config = dict(runId=RUN_ID, writeUrl="https://example.blob.core.windows.net/a?sig=private")
        record = dict(state="passed", publishedAt=NOW.isoformat())
        with patch.object(publisher, "snapshot", return_value=record), patch.object(publisher, "urlopen", side_effect=URLError("sig=private")), patch.object(publisher.subprocess, "run") as stop:
            with self.assertRaisesRegex(RuntimeError, "Snapshot upload failed") as failure:
                publisher.publish(config)
            stop.assert_not_called()
            self.assertNotIn("sig=private", str(failure.exception))


if __name__ == "__main__":
    unittest.main()
