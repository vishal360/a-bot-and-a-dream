import hashlib
from pathlib import Path
import shutil
import sqlite3
import subprocess
from tempfile import TemporaryDirectory
from unittest import skipUnless, TestCase

from verify_paper_release_snapshot import json_seal, verify_signature
from verify_terminal_restore_inventory import snapshot_digest, verify_terminal_inventory


class IndependentRestoreReadbackTests(TestCase):
    def test_terminal_digest_covers_ordered_rows_and_refuses_unsealed_or_modified_inputs(self):
        with TemporaryDirectory() as directory:
            path = Path(directory).resolve() / "terminal.sqlite"
            db = sqlite3.connect(path)
            try:
                db.executescript("""
                    CREATE TABLE state(key TEXT PRIMARY KEY, value TEXT);
                    CREATE TABLE audit(id INTEGER PRIMARY KEY, time TEXT, action TEXT, detail TEXT);
                    CREATE TABLE fills(account TEXT, id TEXT, time TEXT, payload TEXT);
                    CREATE TABLE paper_orders(id TEXT, payload TEXT);
                    CREATE TABLE paper_funding(market_id INTEGER, timestamp INTEGER, payload TEXT);
                    CREATE TABLE paper_risk_days(day TEXT, payload TEXT);
                    INSERT INTO state VALUES ('halted', 'true');
                    INSERT INTO audit VALUES (11, 'now', 'change', 'café'), (2, 'before', 'halt', NULL);
                    INSERT INTO paper_funding VALUES (1, 12000, 'late'), (1, 3000, 'early');
                    """)
            finally:
                db.close()
            body = ('algory-terminal-ledger-v1\nstate\n["halted","true"]\n'
                    'audit\n["2","before","halt",null]\n["11","now","change","café"]\n'
                    'fills\npaper_orders\npaper_funding\n["1","3000","early"]\n["1","12000","late"]\npaper_risk_days\n')
            ledger = hashlib.sha256(body.encode("utf-8")).hexdigest()
            actual = snapshot_digest(path)
            result = verify_terminal_inventory(path, actual, ledger)
            self.assertTrue(result["halted"])
            self.assertEqual(result["rows"], dict(state=1, audit=2, fills=0, paper_orders=0, paper_funding=2, paper_risk_days=0))
            self.assertNotIn("café", str(result))
            with self.assertRaisesRegex(ValueError, "independent pin"):
                verify_terminal_inventory(path, "0" * 64, ledger)
            with self.assertRaisesRegex(ValueError, "ledger pin"):
                verify_terminal_inventory(path, actual, "0" * 64)
            path.with_name(path.name + "-wal").touch()
            with self.assertRaisesRegex(ValueError, "journal sidecars"):
                verify_terminal_inventory(path, actual, ledger)

    def test_json_seals_refuse_duplicate_keys_and_accept_javascript_numeric_encoding_for_manifests(self):
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            json_seal(b'{"a":1,"a":1}', 32, exact=False)
        with self.assertRaisesRegex(ValueError, "Non-finite"):
            json_seal(b'{"a":NaN}', 32, exact=False)
        self.assertEqual(json_seal(b'{"a":1e-7}', 32, exact=False), {"a": 1e-7})
        with self.assertRaisesRegex(ValueError, "canonical"):
            json_seal(b'{"a":1e-7}', 32)

    @skipUnless(shutil.which("openssl"), "Independent OpenSSL binary unavailable")
    def test_openssl_reproduces_the_detached_signature_and_refuses_substituted_bytes(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            private, public, decision, signature = (root / name for name in ("private.pem", "public.der", "decision.json", "signature.bin"))
            decision.write_bytes(b'{"example":"historical fixture only"}')
            commands = (["genpkey", "-algorithm", "ED25519", "-out", str(private)],
                        ["pkey", "-in", str(private), "-pubout", "-outform", "DER", "-out", str(public)],
                        ["pkeyutl", "-sign", "-rawin", "-inkey", str(private), "-in", str(decision), "-out", str(signature)])
            for command in commands:
                subprocess.run(["openssl", *command], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
            verify_signature(public.read_bytes(), decision.read_bytes(), signature.read_bytes())
            with self.assertRaisesRegex(ValueError, "signature did not verify"):
                verify_signature(public.read_bytes(), b'{"example":"different"}', signature.read_bytes())
