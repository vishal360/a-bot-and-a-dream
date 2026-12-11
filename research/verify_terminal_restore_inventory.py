"""Verify the exact sealed terminal snapshot and ledger digest through Python SQLite."""
import argparse
from hashlib import file_digest, sha256
import json
from pathlib import Path
import re
import sqlite3

HEX = re.compile(r"[a-f0-9]{64}")
TABLES = (
    ("state", "SELECT key, value FROM state ORDER BY key COLLATE BINARY"),
    ("audit", "SELECT CAST(id AS TEXT), time, action, detail FROM audit ORDER BY id"),
    ("fills", "SELECT account, id, time, payload FROM fills ORDER BY account COLLATE BINARY, id COLLATE BINARY"),
    ("paper_orders", "SELECT id, payload FROM paper_orders ORDER BY id COLLATE BINARY"),
    ("paper_funding", "SELECT CAST(market_id AS TEXT), CAST(timestamp AS TEXT), payload FROM paper_funding ORDER BY paper_funding.market_id, paper_funding.timestamp"),
    ("paper_risk_days", "SELECT day, payload FROM paper_risk_days ORDER BY day COLLATE BINARY"),
)


def standalone(path):
    if any(other.exists() or other.is_symlink() for other in (path.with_name(path.name + s) for s in ("-wal", "-shm", "-journal"))):
        raise ValueError("Terminal snapshot has SQLite journal sidecars")


def snapshot_digest(path):
    with path.open("rb") as sealed:
        return file_digest(sealed, "sha256").hexdigest()


def verify_terminal_inventory(path, snapshot_sha256, ledger_sha256):
    path = path.absolute()
    if path != path.resolve() or not path.is_file() or path.stat().st_nlink != 1:
        raise ValueError("Expected a standalone, ordinary terminal snapshot")
    if not HEX.fullmatch(snapshot_sha256) or not HEX.fullmatch(ledger_sha256):
        raise ValueError("Expected independent snapshot and ledger SHA-256 pins")
    standalone(path)
    if snapshot_digest(path) != snapshot_sha256:
        raise ValueError("Terminal snapshot differs from its independent pin")
    db = sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)
    try:
        db.execute("PRAGMA query_only=ON")
        db.execute("PRAGMA trusted_schema=OFF")
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("Terminal SQLite integrity check failed")
        if db.execute("PRAGMA foreign_key_check").fetchone() is not None:
            raise ValueError("Terminal SQLite foreign key check failed")
        digest = sha256(b"algory-terminal-ledger-v1\n")
        counts = {}
        for table, sql in TABLES:
            if not db.execute("SELECT 1 FROM sqlite_schema WHERE name=? AND type='table'", (table,)).fetchone():
                raise ValueError(f"Missing terminal table {table}")
            digest.update(f"{table}\n".encode("utf-8"))
            count = 0
            for count, row in enumerate(db.execute(sql), 1):
                if not all(value is None or isinstance(value, str) for value in row):
                    raise ValueError(f"Unexpected non-text inventory field in {table}")
                digest.update(json.dumps(row, ensure_ascii=False, separators=(",", ":")).encode("utf-8") + b"\n")
            counts[table] = count
        results = db.execute("SELECT value FROM state WHERE key='halted'").fetchall()
        if results not in ([('true',)], [('false',)]):
            raise ValueError("Invalid terminal emergency halt state")
    finally:
        db.close()
    standalone(path)
    if digest.hexdigest() != ledger_sha256 or snapshot_digest(path) != snapshot_sha256:
        raise ValueError("Terminal ledger pin or snapshot readback differs")
    return {"schema": "algory-terminal-independent-restore-inventory-v1", "snapshotSha256": snapshot_sha256,
            "snapshotBytes": path.stat().st_size, "ledgerSha256": ledger_sha256, "halted": results == [('true',)],
            "rows": counts, "terminalStarted": False, "executionEnabled": False}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("snapshot_sha256")
    parser.add_argument("ledger_sha256")
    args = parser.parse_args()
    try:
        print(json.dumps(verify_terminal_inventory(args.snapshot, args.snapshot_sha256, args.ledger_sha256), sort_keys=True))
    except (ValueError, OSError, sqlite3.Error) as error:
        parser.exit(2, f"terminal inventory: {error}\n")
