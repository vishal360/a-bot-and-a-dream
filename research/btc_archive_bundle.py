"""Lossless ZIP64 transport of a separately pinned ALGORY public archive."""
import argparse
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
from uuid import uuid4
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile, ZipInfo

SCHEMA = "algory-btc-archive-bundle-v1"
INDEX = "index.jsonl"
PAYLOAD = "archive.zip"
MANIFEST = "manifest.json"
MAX_INDEX = 64 * 1024 * 1024
MAX_CAPTURE = 16 * 1024 * 1024
MAX_SIDECAR = 64 * 1024
MAX_ROWS = 200_000
MAX_PAYLOAD = MAX_INDEX + MAX_ROWS * (MAX_CAPTURE + MAX_SIDECAR + 64 * 1024)
REPARSE = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)
MIB = 1024 * 1024
HEX = re.compile(r"[a-f0-9]{64}")
CAPTURE_ID = re.compile(r"[A-Za-z0-9-]{1,100}")
EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def canonical(data):
    return json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def load_json(data):
    def unique(pairs):
        result = dict(pairs)
        require(len(result) == len(pairs), "Duplicate JSON field")
        return result
    return json.loads(data, object_pairs_hook=unique)


def safe_path(path):
    path = Path(os.path.abspath(path))
    for component in (*reversed(path.parents), path):
        try:
            info = component.lstat()
        except FileNotFoundError:
            continue
        require(not stat.S_ISLNK(info.st_mode) and not getattr(info, "st_file_attributes", 0) & REPARSE,
                f"Link or reparse point refused: {component}")
    return path


def separated(source, target):
    require(not source.is_relative_to(target) and not target.is_relative_to(source),
            "Source and destination directories must be separate")


@contextmanager
def read_file(path, maximum):
    path = safe_path(path)
    before = path.lstat()
    require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and before.st_size <= maximum,
            f"Expected a bounded ordinary file: {path.name}")
    with path.open("rb") as reader:
        opened = os.fstat(reader.fileno())
        require(os.path.samestat(before, opened) and opened.st_size == before.st_size,
                f"File changed before read: {path.name}")
        yield reader, opened.st_size
        after = os.fstat(reader.fileno())
        require(after.st_size == opened.st_size and after.st_mtime_ns == opened.st_mtime_ns,
                f"File changed during read: {path.name}")


def read_bytes(path, maximum):
    with read_file(path, maximum) as (reader, size):
        data = reader.read(size + 1)
        require(len(data) == size, f"File size changed: {path.name}")
        return data


@contextmanager
def new_directory(path):
    path = safe_path(path)
    path.mkdir(mode=0o700)
    created = path.lstat()
    try:
        yield path
    except BaseException:
        # This directory was created exclusively by this invocation.
        # Refuse cleanup if its path or filesystem identity has changed.
        try:
            if safe_path(path) == path and os.path.samestat(created, path.lstat()):
                shutil.rmtree(path)
        except (OSError, ValueError) as exc:
            print(f"Archive bundle cleanup incomplete at {path}: {exc}", file=sys.stderr)
        raise


def save_bytes(path, data, publish_last=False):
    output = path.with_name(f".{path.name}.{uuid4().hex}.tmp") if publish_last else path
    created = False
    try:
        with output.open("xb") as writer:
            created = True
            writer.write(data)
            writer.flush()
            os.fsync(writer.fileno())
        require(read_bytes(output, len(data)) == data, f"Written bytes differ: {path.name}")
        if publish_last:
            if os.name == "nt":
                # Windows rename is atomic within the directory and refuses an existing target.
                os.rename(output, path)
            else:
                os.link(output, path)
    finally:
        if publish_last and created:
            output.unlink(missing_ok=True)


def capture_path(row):
    capture_id, started = row.get("captureId"), row.get("startedMs")
    require(isinstance(capture_id, str) and CAPTURE_ID.fullmatch(capture_id) is not None and
            type(started) is int and 0 <= started <= 253402300799999, "Invalid indexed capture identity")
    date = (EPOCH + timedelta(milliseconds=started)).date().isoformat()
    return f"{date}/{started}-{capture_id}.json"


def index_inventory(raw):
    lines = raw.split(b"\n")
    require(len(lines) <= MAX_ROWS, "Archive index exceeds its row bound")
    ids, files = {}, {}
    for line in lines:
        if not line.strip():
            continue
        row = load_json(line)
        require(isinstance(row, dict), "Expected archive index record")
        filename = capture_path(row)
        hashes = [row.get(key) for key in ("sha256", "fileSha256")]
        size, frames = row.get("archiveBytes"), row.get("frames")
        require(all(isinstance(value, str) and HEX.fullmatch(value) for value in hashes) and
                type(size) is int and 0 < size <= MAX_CAPTURE and type(frames) is int and 0 <= frames <= 2000 and
                row.get("state") in ("limited", "closed", "interrupted"),
                f"Indexed capture lacks bounded raw-byte evidence: {filename}")
        capture_id = row["captureId"]
        require(capture_id not in ids or ids[capture_id] == row, f"Conflicting archive index records: {capture_id}")
        ids[capture_id] = row
        files[filename] = row
    require(files, "Archive index has no captures")
    return dict(sorted(files.items()))


def verify_capture(filename, row, raw, sidecar_bytes):
    require(len(raw) == row["archiveBytes"] and sha256(raw) == row["fileSha256"],
            f"Capture bytes differ from index: {filename}")
    sidecar = load_json(sidecar_bytes)
    require(isinstance(sidecar, dict) and type(sidecar.get("version")) is int and sidecar["version"] == 1 and
            sidecar.get("kind") == "archive" and type(sidecar.get("bytes")) is int and
            sidecar.get("file") == Path(filename).name and sidecar.get("integrity") == "ok" and
            sidecar.get("bytes") == len(raw) and sidecar.get("sha256") == row["fileSha256"],
            f"Detached manifest differs from capture: {filename}")


class MemberDigest:
    def __init__(self):
        self.digest = hashlib.sha256()
        self.bytes = 0

    def record(self, name, data):
        self.digest.update(canonical([name, len(data), sha256(data)]) + b"\n")
        self.bytes += len(data)


def add_member(bundle, members, name, data):
    info = ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
    info.create_system = 3
    info.external_attr = (stat.S_IFREG | 0o600) << 16
    bundle.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=6)
    members.record(name, data)


def stream_hash(reader, expected_bytes):
    digest = hashlib.sha256()
    length = 0
    while part := reader.read(MIB):
        length += len(part)
        require(length <= expected_bytes, "ZIP payload grew during read")
        digest.update(part)
    require(length == expected_bytes, "ZIP payload length mismatch")
    return digest.hexdigest()


def export_bundle(source, expected_index, destination):
    source, destination = safe_path(source), safe_path(destination)
    separated(source, destination)
    index = read_bytes(source / INDEX, MAX_INDEX)
    require(sha256(index) == expected_index, "Archive index differs from the independent pin")
    files = index_inventory(index)
    members = MemberDigest()
    with new_directory(destination) as out:
        payload = out / PAYLOAD
        with payload.open("xb") as writer:
            with ZipFile(writer, "w", allowZip64=True) as bundle:
                add_member(bundle, members, INDEX, index)
                for name, row in files.items():
                    raw = read_bytes(source / name, MAX_CAPTURE)
                    sidecar_name = name + ".manifest.json"
                    sidecar = read_bytes(source / sidecar_name, MAX_SIDECAR)
                    verify_capture(name, row, raw, sidecar)
                    add_member(bundle, members, name, raw)
                    add_member(bundle, members, sidecar_name, sidecar)
            writer.flush()
            os.fsync(writer.fileno())
        require(read_bytes(source / INDEX, MAX_INDEX) == index, "Source index changed during export")
        manifest = {
            "schema": SCHEMA, "index": {"sha256": expected_index, "bytes": len(index)},
            "captures": len(files), "content": {"sha256": members.digest.hexdigest(), "bytes": members.bytes},
        }
        with read_file(payload, MAX_PAYLOAD) as (reader, size):
            manifest["payload"] = {"sha256": stream_hash(reader, size), "bytes": size}
            reproduce_contents(reader, manifest)
        manifest_bytes = canonical(manifest) + b"\n"
        save_bytes(out / MANIFEST, manifest_bytes, publish_last=True)
    return {"state": "exported", "manifestSha256": sha256(manifest_bytes), **manifest}


def zip_member(bundle, info, maximum):
    require(not info.is_dir() and stat.S_ISREG(info.external_attr >> 16) and
            info.compress_type == ZIP_DEFLATED and not info.flag_bits & 1 and
            0 < info.file_size <= maximum and 0 < info.compress_size <= maximum + 64 * 1024,
            f"Invalid ZIP member: {info.filename}")
    with bundle.open(info) as reader:
        data = reader.read(info.file_size + 1)
        require(len(data) == info.file_size, f"ZIP member size mismatch: {info.filename}")
        return data


def parse_manifest(raw, expected):
    require(sha256(raw) == expected, "Bundle manifest differs from the independent pin")
    manifest = load_json(raw)
    require(isinstance(manifest, dict) and manifest.get("schema") == SCHEMA and canonical(manifest) + b"\n" == raw,
            "Invalid canonical bundle manifest")
    for key, bound in (("index", MAX_INDEX), ("payload", MAX_PAYLOAD), ("content", MAX_PAYLOAD)):
        item = manifest.get(key)
        require(isinstance(item, dict) and isinstance(item.get("sha256"), str) and HEX.fullmatch(item["sha256"]) and
                type(item.get("bytes")) is int and 0 < item["bytes"] <= bound, f"Invalid {key} manifest receipt")
    require(type(manifest.get("captures")) is int and 0 < manifest["captures"] <= MAX_ROWS, "Invalid bundle capture count")
    return manifest


def reproduce_contents(reader, manifest, output=None):
    reader.seek(0)
    with ZipFile(reader, "r") as bundle:
        entries = bundle.infolist()
        require(len(entries) == 1 + manifest["captures"] * 2 and entries[0].filename == INDEX,
                "ZIP inventory differs from the manifest")
        index = zip_member(bundle, entries[0], MAX_INDEX)
        require(len(index) == manifest["index"]["bytes"] and sha256(index) == manifest["index"]["sha256"],
                "ZIP index differs from the manifest")
        files = index_inventory(index)
        expected = [INDEX, *(filename for name in files for filename in (name, name + ".manifest.json"))]
        require([info.filename for info in entries] == expected, "ZIP inventory differs from the pinned index")
        members = MemberDigest()
        members.record(INDEX, index)
        for i, (name, row) in enumerate(files.items()):
            raw = zip_member(bundle, entries[2 * i + 1], MAX_CAPTURE)
            sidecar = zip_member(bundle, entries[2 * i + 2], MAX_SIDECAR)
            verify_capture(name, row, raw, sidecar)
            if output is not None:
                target = output / name
                target.parent.mkdir(exist_ok=True)
                save_bytes(target, raw)
                save_bytes(target.with_name(target.name + ".manifest.json"), sidecar)
            members.record(name, raw)
            members.record(name + ".manifest.json", sidecar)
        require({"sha256": members.digest.hexdigest(), "bytes": members.bytes} == manifest["content"],
                "Unpacked byte inventory differs from the manifest")
        return index


def restore_bundle(source, expected_manifest, destination):
    source, destination = safe_path(source), safe_path(destination)
    separated(source, destination)
    manifest = parse_manifest(read_bytes(source / MANIFEST, MAX_SIDECAR), expected_manifest)
    with new_directory(destination) as out:
        with read_file(source / PAYLOAD, MAX_PAYLOAD) as (reader, size):
            require(size == manifest["payload"]["bytes"] and stream_hash(reader, size) == manifest["payload"]["sha256"],
                    "ZIP payload differs from the manifest")
            index = reproduce_contents(reader, manifest, out)
        save_bytes(out / INDEX, index, publish_last=True)
    return {"state": "restored", "manifestSha256": expected_manifest, **manifest}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["export", "restore"])
    parser.add_argument("source", type=Path)
    parser.add_argument("pinned_sha256")
    parser.add_argument("new_destination", type=Path)
    args = parser.parse_args()
    try:
        require(HEX.fullmatch(args.pinned_sha256) is not None, "An independent lowercase SHA-256 pin is required")
        operation = export_bundle if args.command == "export" else restore_bundle
        print(json.dumps(operation(args.source, args.pinned_sha256, args.new_destination), indent=2))
    except (OSError, ValueError, BadZipFile, RuntimeError, OverflowError) as exc:
        print(f"BTC archive bundle refused: {exc}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
