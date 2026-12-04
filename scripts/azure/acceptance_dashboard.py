"""Local dashboard for an Azure acceptance run. Uses only a blob read capability."""

import argparse
from datetime import timedelta
from email.utils import parsedate_to_datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import socket
import threading
import time
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request, urlopen
import webbrowser

PORT = 38745
ROOT = Path(__file__).resolve().parents[2]
DEFAULT_CONFIG = ROOT / "data" / "cloud-acceptance" / "dashboard.json"


class DashboardServer(ThreadingHTTPServer):
    allow_reuse_address = False

    def server_bind(self):
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, new_url):
        return None


def validate_config(config):
    parts = urlsplit(config["readUrl"])
    if parts.scheme != "https" or not parts.hostname or not parts.hostname.endswith(".blob.core.windows.net"):
        raise ValueError("Dashboard requires an Azure HTTPS blob URL")
    if parts.username or parts.password or parts.port not in (None, 443) or not parts.query:
        raise ValueError("Invalid blob read capability")
    if not isinstance(config.get("runId"), str) or len(config["runId"]) != 36:
        raise ValueError("An acceptance run ID is required")


class CloudStatus:
    def __init__(self, config):
        validate_config(config)
        self.config = config
        self.lock = threading.Lock()
        self.latest = None
        self.checked_at = 0.0
        self.cloud_at = None
        self.received_at = 0.0
        self.reachable = False
        self.error = None
        self.opener = build_opener(NoRedirect())

    def read(self):
        with self.lock:
            now = time.monotonic()
            if now - self.checked_at >= 10 or self.checked_at == 0:
                self.checked_at = now
                try:
                    request = Request(self.config["readUrl"], headers={"Cache-Control": "no-cache"})
                    with self.opener.open(request, timeout=10) as response:
                        body = response.read(131073)
                        if len(body) > 131072:
                            raise ValueError("Status response is too large")
                        record = json.loads(body)
                        cloud_at = parsedate_to_datetime(response.headers["Date"])
                    if record.get("version") != 1 or record.get("runId") != self.config["runId"]:
                        raise ValueError("Wrong acceptance run in cloud status")
                    self.latest = record
                    self.cloud_at = cloud_at
                    self.received_at = time.monotonic()
                    self.reachable = True
                    self.error = None
                except Exception as error:
                    self.reachable = False
                    self.error = "Cloud status could not be refreshed (" + type(error).__name__ + "). Check internet access and the dashboard read capability."
            clock = self.cloud_at + timedelta(seconds=time.monotonic() - self.received_at) if self.cloud_at else None
            return {"snapshot": self.latest, "cloudNow": clock.isoformat() if clock else None,
                    "sourceReachable": self.reachable, "error": self.error}


def make_handler(status):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            path = self.path.split("?", 1)[0]
            if path == "/health":
                self.send_body({"application": "algory-cloud-acceptance", "runId": status.config["runId"]})
            elif path == "/api/status":
                self.send_body(status.read())
            elif path == "/":
                self.send_body(Path(__file__).with_name("acceptance_dashboard.html").read_bytes(), "text/html; charset=utf-8")
            else:
                self.send_error(404)

        def send_body(self, body, content_type="application/json"):
            if not isinstance(body, bytes):
                body = json.dumps(body).encode()
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass
    return Handler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
    parser.add_argument("--port", type=int, default=PORT)
    parser.add_argument("--open", action="store_true")
    args = parser.parse_args()
    if not args.config.is_file():
        raise SystemExit("Dashboard connection is missing. Configure data/cloud-acceptance/dashboard.json first.")
    config = json.loads(args.config.read_text(encoding="utf-8-sig"))
    status = CloudStatus(config)
    address = f"http://127.0.0.1:{args.port}/"
    try:
        server = DashboardServer(("127.0.0.1", args.port), make_handler(status))
    except OSError:
        try:
            with urlopen(address + "health", timeout=2) as response:
                existing = json.load(response)
            if existing.get("application") != "algory-cloud-acceptance" or existing.get("runId") != config["runId"]:
                raise RuntimeError("This port belongs to another application or observation")
        except Exception:
            raise SystemExit("Dashboard port is occupied by another application.") from None
        if args.open:
            webbrowser.open(address)
        return
    if args.open:
        webbrowser.open(address)
    print("ALGORY cloud acceptance dashboard " + address, flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
