"""Exercise independent terminal inventory checks on a synthetic, sealed SQLite database."""
from hashlib import sha256
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from verify_terminal_restore_inventory import snapshot_digest, verify_terminal_inventory


class TerminalRestoreInventoryTest(unittest.TestCase):
    def test_matching_pins_do_not_hide_a_dangling_foreign_key(self):
        with TemporaryDirectory() as temp:
            path = Path(temp).resolve() / "sealed.sqlite"
            db = sqlite3.connect(path)
            try:
                db.executescript("""
                    CREATE TABLE state(key TEXT PRIMARY KEY, value TEXT);
                    INSERT INTO state VALUES('halted', 'true');
                    CREATE TABLE audit(id INTEGER PRIMARY KEY, time TEXT, action TEXT, detail TEXT);
                    CREATE TABLE fills(account TEXT, id TEXT, time TEXT, payload TEXT);
                    CREATE TABLE paper_orders(id TEXT, payload TEXT);
                    CREATE TABLE paper_funding(market_id INTEGER, timestamp INTEGER, payload TEXT);
                    CREATE TABLE paper_risk_days(day TEXT, payload TEXT);
                    CREATE TABLE revisions(id INTEGER PRIMARY KEY);
                    CREATE TABLE children(parent INTEGER REFERENCES revisions(id));
                    INSERT INTO revisions VALUES(1);
                    INSERT INTO children VALUES(1);
                """)
            finally:
                db.close()
            ledger = sha256(b'algory-terminal-ledger-v1\nstate\n["halted","true"]\naudit\nfills\n'
                            b'paper_orders\npaper_funding\npaper_risk_days\n').hexdigest()
            good = snapshot_digest(path)
            self.assertTrue(verify_terminal_inventory(path, good, ledger)["halted"])
            db = sqlite3.connect(path)
            try:
                db.execute("PRAGMA foreign_keys=OFF")
                db.execute("DELETE FROM revisions")
                db.commit()
                self.assertEqual(db.execute("PRAGMA integrity_check").fetchall(), [("ok",)])
            finally:
                db.close()
            bad = snapshot_digest(path)
            self.assertNotEqual(good, bad)
            with self.assertRaisesRegex(ValueError, "foreign.key"):
                verify_terminal_inventory(path, bad, ledger)


if __name__ == "__main__":
    unittest.main()
