"""Independently verify a sealed ALGORY release journal with SQLite and OpenSSL."""
import argparse
from datetime import datetime
from hashlib import sha256
import json
from pathlib import Path
import re
import sqlite3
import subprocess
from tempfile import TemporaryDirectory

APPLICATION_ID = 0x414C4750
MAX_RECORDS = 2048
MAX_MANIFEST = 256 * 1024
HEX = re.compile(r"[a-f0-9]{64}")
ID = re.compile(r"[a-z0-9][a-z0-9-]{1,63}")
UTC = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z")
AUTHORITY = dict(releaseApproved=False, paperActivation=False, liveExecution=False, orderControl=False)


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def timestamp(value):
    require(isinstance(value, str) and UTC.fullmatch(value), "Expected canonical UTC timestamp")
    return datetime.fromisoformat(value)


def canonical(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False).encode("utf-8")


def json_seal(raw, maximum, *, exact=True):
    require(isinstance(raw, bytes) and 0 < len(raw) <= maximum, "Expected bounded JSON material")

    def object_fields(pairs):
        result = dict(pairs)
        require(len(result) == len(pairs), "Duplicate release JSON field")
        return result

    def invalid_constant(_):
        raise ValueError("Non-finite release JSON number")

    value = json.loads(raw.decode("utf-8"), object_pairs_hook=object_fields, parse_constant=invalid_constant)
    require(isinstance(value, dict) and (not exact or canonical(value) == raw), "Expected an exact canonical JSON object")
    return value


def digest(body):
    return sha256(body).hexdigest()


def pin(value):
    return isinstance(value, str) and HEX.fullmatch(value) is not None


def verify_signature(public_key, approval, signature):
    with TemporaryDirectory(prefix="algory-release-check-") as temporary:
        root = Path(temporary)
        names = [root / name for name in ("operator.der", "decision.json", "decision.sig")]
        for name, body in zip(names, (public_key, approval, signature), strict=True):
            name.write_bytes(body)
        result = subprocess.run(["openssl", "pkeyutl", "-verify", "-pubin", "-keyform", "DER", "-inkey", str(names[0]),
                                 "-rawin", "-in", str(names[1]), "-sigfile", str(names[2])],
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10, check=False)
        require(result.returncode == 0, "Recorded Ed25519 operator signature did not verify")


def check_stage(manifest_bytes, approval_bytes, key, signature, action, recorded_at, chain_head, selected):
    # The signed hash binds the original bytes. Python and JavaScript serialize some floats differently.
    manifest, approval = json_seal(manifest_bytes, MAX_MANIFEST, exact=False), json_seal(approval_bytes, 4096)
    require(isinstance(key, bytes) and len(key) == 44 and key.startswith(bytes.fromhex("302a300506032b6570032100")) and
            isinstance(signature, bytes) and len(signature) == 64, "Invalid Ed25519 public key or signature format")
    require(manifest["schema"] == "algory.btc-paper-release.manifest.v1" and manifest["purpose"] == "candidate" and
            manifest["scope"] == {"mode": "paper", "account": "paper-mainnet", "liveExecution": False,
                                  "venueOrders": False, "programmaticActivation": False} and
            manifest["market"]["venue"] == "lighter" and manifest["market"]["network"] == "mainnet" and
            type(manifest["market"]["marketId"]) is int and manifest["market"]["marketId"] == 1 and
            manifest["market"]["symbol"] == "BTC", "Wrong paper release scope")
    head = digest(manifest_bytes)
    require((manifest["previous"]["manifestSha256"] if manifest["previous"] is not None else None) == chain_head and
            action["manifestSha256"] == selected == head and digest(approval_bytes) == action["approvalSha256"] and
            digest(signature) == action["signatureSha256"] and pin(action["enrollmentSha256"]), "Release chain or exact material differs")
    identity = action["identity"]
    require(set(identity) == {"operatorId", "publicKeySha256"} and ID.fullmatch(identity["operatorId"]) and digest(key) == identity["publicKeySha256"],
            "Recorded operator identity differs")
    expected = {"schema": "algory-btc-paper-operator-approval-v1", "intent": "approve-paper-candidate-version", **identity,
                "approvedAt": approval["approvedAt"], "expiresAt": action["expiresAt"], "manifestSha256": head,
                "expectedChainHead": chain_head, "releaseId": manifest["releaseId"], "sequence": manifest["sequence"],
                "reviewSha256": approval["reviewSha256"], "limitsSha256": digest(canonical(manifest["limits"]))}
    require(approval == expected and pin(approval["reviewSha256"]) and action["releaseId"] == manifest["releaseId"] and
            action["limitsSha256"] == expected["limitsSha256"] and
            timestamp(manifest["validity"]["issuedAt"]) <= timestamp(approval["approvedAt"]) <= recorded_at < timestamp(approval["expiresAt"]) <=
            timestamp(manifest["validity"]["expiresAt"]), "Signed release contents or validity differ")
    verify_signature(key, approval_bytes, signature)
    return head


def inspect_records(db):
    db.execute("PRAGMA query_only=ON")
    db.execute("PRAGMA trusted_schema=OFF")
    require(db.execute("PRAGMA application_id").fetchone() == (APPLICATION_ID,) and
            db.execute("PRAGMA user_version").fetchone() == (1,) and db.execute("PRAGMA integrity_check").fetchall() == [("ok",)] and
            db.execute("PRAGMA foreign_key_check").fetchone() is None, "SQLite release journal identity or integrity differs")
    inventory = db.execute("SELECT type,name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").fetchall()
    require(inventory == [("table", "paper_release_decisions"), ("trigger", "release_decisions_no_change"),
                          ("trigger", "release_decisions_no_delete")], "Expected only release journal objects")
    count, body_size, manifest_size, approval_size, key_size, signature_size = db.execute("""
        SELECT count(*),coalesce(max(length(body)),0),coalesce(max(length(manifest)),0),coalesce(max(length(approval)),0),
               coalesce(max(length(operator_key)),0),coalesce(max(length(signature)),0) FROM paper_release_decisions
        """).fetchone()
    require(count <= MAX_RECORDS and body_size <= 8192 and manifest_size <= MAX_MANIFEST and approval_size <= 4096 and
            key_size <= 44 and signature_size <= 64, "Release journal material exceeds verifier bounds")
    prior_sha, chain_head, selected, prior_time = None, None, None, None
    signatures = 0
    rows = db.execute("SELECT sequence,sha,request_sha,parent_sha,action_id,body,manifest,approval,operator_key,signature FROM paper_release_decisions ORDER BY sequence")
    for ordinal, (sequence, sha, request, parent, action_id, body, manifest, approval, key, signature) in enumerate(rows, 1):
        raw = body.encode("utf-8")
        record = json_seal(raw, 8192)
        time = timestamp(record["recordedAt"])
        require(set(record) == {"schema", "actionId", "recordedAt", "sequence", "previousReceiptSha256", "chainHead",
                                "selectedManifestSha256", "action", "authority"} and record["schema"] == "algory-paper-release-record-v1" and
                record["authority"] == AUTHORITY and sequence == record["sequence"] == ordinal and
                record["previousReceiptSha256"] == parent == prior_sha and sha == digest(raw) and
                record["actionId"] == action_id and ID.fullmatch(action_id) and (prior_time is None or time >= prior_time),
                "Release journal receipt or predecessor differs")
        action = record["action"]
        if action["kind"] == "stage":
            request_fields = ("kind", "manifestSha256", "identity", "approvalSha256", "signatureSha256", "enrollmentSha256")
            require(set(action) == set(request_fields) | {"releaseId", "limitsSha256", "expiresAt"}, "Invalid recorded stage fields")
            chain_head = check_stage(manifest, approval, key, signature, action, time, chain_head, record["selectedManifestSha256"])
            selected = chain_head
            signatures += 1
        else:
            request_fields = ("kind",)
            require(action == {"kind": "park", "reason": "operator-park", "previousSelection": selected} and selected is not None and
                    all(value is None for value in (manifest, approval, key, signature)), "Invalid park transition")
            selected = None
        require(record["chainHead"] == chain_head and record["selectedManifestSha256"] == selected and
                request == digest(canonical({**{field: action[field] for field in request_fields}, "previousReceiptSha256": prior_sha})),
                "Recorded release selection or request binding differs")
        prior_sha, prior_time = sha, time
    return {"state": "staged" if selected else "parked", "latestReceiptSha256": prior_sha, "chainHead": chain_head,
            "selectedManifestSha256": selected, "actionCount": count, "historicalSignaturesVerified": signatures}


def file_digest(path):
    checked = sha256()
    with path.open("rb") as source:
        while chunk := source.read(1024 * 1024):
            checked.update(chunk)
    return checked.hexdigest()


def verify(path, expected_snapshot, expected_head):
    path = path.absolute()
    require(path == path.resolve() and path.is_file() and path.stat().st_nlink == 1 and pin(expected_snapshot) and
            (expected_head is None or pin(expected_head)), "Expected an ordinary SQLite snapshot and independent pins")
    sidecars = [path.with_name(path.name + suffix) for suffix in ("-wal", "-shm", "-journal")]
    require(not any(other.exists() or other.is_symlink() for other in sidecars), "Release snapshot has live SQLite sidecars")
    require(file_digest(path) == expected_snapshot, "Snapshot SHA-256 differs")
    db = sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)
    try:
        result = inspect_records(db)
    finally:
        db.close()
    require(result["latestReceiptSha256"] == expected_head, "Snapshot does not contain the independently retained latest receipt")
    require(not any(other.exists() or other.is_symlink() for other in sidecars) and file_digest(path) == expected_snapshot,
            "Snapshot changed during verification")
    return {"schema": "algory-paper-release-independent-readback-v1", "snapshotSha256": expected_snapshot, **result,
            "currentEnrollmentVerified": False, "activationAuthorized": False}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("snapshot_sha256")
    parser.add_argument("latest_receipt_sha256")
    args = parser.parse_args()
    try:
        print(json.dumps(verify(args.snapshot, args.snapshot_sha256,
                                None if args.latest_receipt_sha256 == "none" else args.latest_receipt_sha256), sort_keys=True))
    except (ValueError, OSError, sqlite3.Error, subprocess.SubprocessError, KeyError, TypeError) as error:
        parser.exit(2, f"release snapshot: {error}\n")
