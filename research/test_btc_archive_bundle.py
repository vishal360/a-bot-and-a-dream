import hashlib
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import btc_archive_bundle as transport


class ArchiveBundleTest(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.source = self.root / "original"
        self.source.mkdir()
        self.bundle = self.root / "bundle"
        self.restored = self.root / "restored"
        self.rows = []
        for i, stamp in enumerate((1788048000000, 1788134400000)):
            row = {"captureId": f"root-{i}", "startedMs": stamp, "frames": 1, "state": "closed",
                   "file": f"/retired/host/archive/forged-{i}.json"}
            name = transport.capture_path(row)
            capture = self.source / name
            capture.parent.mkdir()
            raw = json.dumps({"fixture": "unchanged" * 128, "ordinal": i}).encode()
            capture.write_bytes(raw)
            digest = hashlib.sha256(raw).hexdigest()
            row.update(archiveBytes=len(raw), fileSha256=digest, sha256="1" * 64)
            manifest = {"version": 1, "kind": "archive", "file": capture.name, "sha256": digest,
                        "bytes": len(raw), "integrity": "ok"}
            (self.source / (name + ".manifest.json")).write_bytes(json.dumps(manifest, indent=2).encode())
            self.rows.append(row)
        self.index = self.source / transport.INDEX
        self.write_index([*self.rows, self.rows[0]])

    def write_index(self, rows):
        self.index.write_bytes(b"".join(json.dumps(row).encode() + b"\r\n" for row in rows))

    def export(self):
        return transport.export_bundle(self.source, transport.sha256(self.index.read_bytes()), self.bundle)

    def rewrite_payload(self, transform):
        manifest_file = self.bundle / transport.MANIFEST
        manifest = json.loads(manifest_file.read_bytes())
        payload = self.bundle / transport.PAYLOAD
        with ZipFile(payload) as original:
            members = [(info, original.read(info)) for info in original.infolist()]
        with ZipFile(payload, "w") as rewritten:
            for info, data in transform(members):
                rewritten.writestr(info, data)
        data = payload.read_bytes()
        manifest["payload"] = {"sha256": transport.sha256(data), "bytes": len(data)}
        raw_manifest = transport.canonical(manifest) + b"\n"
        manifest_file.write_bytes(raw_manifest)
        return transport.sha256(raw_manifest)

    def assert_absent(self, path):
        self.assertFalse(path.exists())

    def test_zip64_portability_preserves_original_paths_and_every_byte(self):
        with patch("zipfile.ZIP64_LIMIT", 128):
            package = self.export()
        self.assertIn(b"PK\x06\x06", (self.bundle / transport.PAYLOAD).read_bytes())
        source_files = {path.relative_to(self.source): path.read_bytes()
                        for path in self.source.rglob("*") if path.is_file()}
        self.source.rename(self.root / "no-longer-at-original-path")
        result = transport.restore_bundle(self.bundle, package["manifestSha256"], self.restored)
        self.assertEqual(result["captures"], 2)
        self.assertEqual(result["content"], package["content"])
        self.assertEqual(source_files, {path.relative_to(self.restored): path.read_bytes()
                                       for path in self.restored.rglob("*") if path.is_file()})
        with self.assertRaises(FileExistsError):
            transport.restore_bundle(self.bundle, package["manifestSha256"], self.restored)

    def test_wrong_pins_and_conflicting_index_leave_no_new_directory(self):
        with self.assertRaisesRegex(ValueError, "independent pin"):
            transport.export_bundle(self.source, "0" * 64, self.bundle)
        self.assert_absent(self.bundle)
        self.write_index([*self.rows, {**self.rows[0], "archiveBytes": 1}])
        with self.assertRaisesRegex(ValueError, "Conflicting archive index"):
            self.export()
        self.assert_absent(self.bundle)
        self.write_index(self.rows)
        self.export()
        with self.assertRaisesRegex(ValueError, "independent pin"):
            transport.restore_bundle(self.bundle, "0" * 64, self.restored)
        self.assert_absent(self.restored)

    def test_corrupt_source_missing_sidecar_and_nested_destinations_fail_closed(self):
        with self.assertRaisesRegex(ValueError, "must be separate"):
            transport.export_bundle(self.source, "0" * 64, self.source / "bundle")
        first_name = transport.capture_path(self.rows[0])
        original = (self.source / first_name).read_bytes()
        (self.source / first_name).write_bytes(original + b" ")
        with self.assertRaisesRegex(ValueError, "differ from index"):
            self.export()
        self.assert_absent(self.bundle)
        (self.source / first_name).write_bytes(original)
        (self.source / (first_name + ".manifest.json")).unlink()
        with self.assertRaises(FileNotFoundError):
            self.export()
        self.assert_absent(self.bundle)

    def test_tampered_zip_and_hardlinks_are_rejected(self):
        package = self.export()
        payload = self.bundle / transport.PAYLOAD
        alias = self.root / "hardlink.zip"
        os.link(payload, alias)
        with self.assertRaisesRegex(ValueError, "ordinary file"):
            transport.restore_bundle(self.bundle, package["manifestSha256"], self.restored)
        self.assert_absent(self.restored)
        alias.unlink()
        data = payload.read_bytes()
        payload.write_bytes(bytes([data[0] ^ 1]) + data[1:])
        with self.assertRaisesRegex(ValueError, "ZIP payload differs"):
            transport.restore_bundle(self.bundle, package["manifestSha256"], self.restored)
        self.assert_absent(self.restored)

    def test_manifest_cannot_authorize_unexpected_paths_or_semantically_equal_sidecar_bytes(self):
        self.export()

        def sidecar_edit(members):
            info, data = members[-1]
            return [*members[:-1], (info, data + b" ")]

        pin = self.rewrite_payload(sidecar_edit)
        with self.assertRaisesRegex(ValueError, "byte inventory differs"):
            transport.restore_bundle(self.bundle, pin, self.restored)
        self.assert_absent(self.restored)

        def path_edit(members):
            info, data = members[-1]
            info.filename = "../outside.json"
            return [*members[:-1], (info, data)]

        pin = self.rewrite_payload(path_edit)
        with self.assertRaisesRegex(ValueError, "inventory differs from the pinned index"):
            transport.restore_bundle(self.bundle, pin, self.restored)
        self.assert_absent(self.restored)
        self.assert_absent(self.root / "outside.json")

    def test_readback_failure_happens_before_index_and_cleans_only_its_owned_directory(self):
        package = self.export()
        actual_save = transport.save_bytes

        def fail_before_index(path, data, publish_last=False):
            self.assertFalse((self.restored / transport.INDEX).exists())
            if path.name.endswith(".manifest.json"):
                raise OSError("fixture disk write failure")
            return actual_save(path, data, publish_last)

        with patch.object(transport, "save_bytes", side_effect=fail_before_index):
            with self.assertRaisesRegex(OSError, "fixture disk write failure"):
                transport.restore_bundle(self.bundle, package["manifestSha256"], self.restored)
        self.assert_absent(self.restored)
        self.assertTrue(self.index.exists())
        self.assertTrue((self.bundle / transport.MANIFEST).exists())

    def test_publication_never_replaces_an_existing_pointer(self):
        pointer = self.root / transport.INDEX
        pointer.write_bytes(b"previous")
        with self.assertRaises(FileExistsError):
            transport.save_bytes(pointer, b"replacement", publish_last=True)
        self.assertEqual(pointer.read_bytes(), b"previous")
        self.assertFalse(list(self.root.glob(".*.tmp")))


if __name__ == "__main__":
    unittest.main()
