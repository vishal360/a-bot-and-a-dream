"""Inspect the sealed coordinator fixture offline; never open the source with SQLite."""
import argparse
from contextlib import closing
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import sys


def verify(path, expected_hash, expected_bytes):
    if not re.fullmatch(r"[0-9a-f]{64}", expected_hash):
        raise ValueError("a separately retained lowercase SHA-256 is required")
    if not 0 < expected_bytes <= 16 * 1024 * 1024:
        raise ValueError("invalid fixture byte count")
    if any(Path(str(path) + suffix).exists() for suffix in ("-wal", "-shm", "-journal")):
        raise ValueError("expected a standalone snapshot without SQLite sidecars")
    if not path.is_file() or path.is_symlink():
        raise ValueError("expected a regular snapshot file")
    with path.open("rb") as source:
        image = source.read(expected_bytes + 1)
    if len(image) != expected_bytes:
        raise ValueError("snapshot byte count differs from retained receipt")
    digest = hashlib.sha256(image).hexdigest()
    if digest != expected_hash:
        raise ValueError("snapshot SHA-256 differs from retained receipt")

    # Query the exact bytes that were hashed. No SQLite connection to the input
    # file, coordinator constructor, signer, venue adapter or network is needed.
    with closing(sqlite3.connect(":memory:")) as db:
        db.deserialize(image)
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA query_only=ON")
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("SQLite integrity check failed")
        if db.execute("PRAGMA foreign_key_check").fetchone() is not None:
            raise ValueError("SQLite foreign-key check failed")
        key = ["testnet", "300", "7", "4"]
        rows = db.execute("SELECT key_id,next_nonce FROM oms_observed_nonces").fetchall()
        if len(rows) != 1 or json.loads(rows[0][0]) != key:
            raise ValueError("unexpected coordinator fixture key inventory")
        nonce = rows[0][1]
        if type(nonce) is not int or nonce != 41:
            raise ValueError("latest coordinator fixture must report nonce 41")
    return {"snapshotSha256": digest, "snapshotBytes": len(image), "key": key,
            "reportedNextNonce": nonce, "signingSessionStarted": False}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--bytes", type=int, required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(verify(args.snapshot, args.sha256, args.bytes), sort_keys=True))
    except (OSError, ValueError, sqlite3.Error, AttributeError) as error:
        sys.exit(f"verification failed: {error}")
