import hashlib
import json
import os
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch
import zipfile

from device.profiles import synthetic, validate, replay, save_json, read_json, discover
from device.deploy import Bundle, VirtualDevice, RecordedDevice, plan, stage
from studio import Vault, verify_recovery_copy


def chunk(tag, data=b""):
    import zlib
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))


def fixture(path, corrupt=False, extra=None):
    """Small structurally valid synthetic PNG/APNG; pixel decode tested separately."""
    import zlib
    sig = b"\x89PNG\r\n\x1a\n"
    header = chunk(b"IHDR", struct.pack(">IIBBBBB", 64, 64, 8, 6, 0, 0, 0))
    raw = zlib.compress((b"\0" + bytes([255, 0, 0, 255])*64)*64)
    idat = chunk(b"IDAT", raw)
    end = chunk(b"IEND")
    png = sig + header + idat + end
    ctl = chunk(b"fcTL", struct.pack(">IIIIIHHBB", 0, 64, 64, 0, 0, 1, 10, 0, 0))
    apng = sig + header + chunk(b"acTL", struct.pack(">II", 1, 0)) + ctl + idat + end
    files = {"icons/01-logo.apng": apng, "fallbacks/01-logo.png": png, "recipe.json": b"{}"}
    def receipt(name):
        return {"path": name, "bytes": len(files[name]), "sha256": hashlib.sha256(files[name]).hexdigest()}
    m = {"schema": 1, "renderer": "studio-frame/1", "dimensions": [64, 64],
         "files": [{"animation": receipt("icons/01-logo.apng"), "fallback": receipt("fallbacks/01-logo.png")}],
         "recipe": receipt("recipe.json")}
    if corrupt:
        files["icons/01-logo.apng"] = apng[:-1] + b"x"
    with zipfile.ZipFile(path, "w") as z:
        for name, data in files.items():
            z.writestr(name, data)
        z.writestr("manifest.json", json.dumps(m))
        if extra:
            z.writestr(extra, b"bad")


class DeviceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.path = self.root / "bundle.zip"
        fixture(self.path)
        self.bundle = Bundle(self.path)
        self.target = self.root / "virtual"
        self.target.mkdir()

    def tearDown(self):
        self.tmp.cleanup()

    def test_profile_roundtrip(self):
        path = self.root / "profile.json"
        save_json(path, synthetic())
        self.assertEqual(validate(read_json(path)), synthetic())
        with self.assertRaises(FileExistsError):
            save_json(path, synthetic())

    def test_invalid_capability_types(self):
        p = synthetic()
        p["capabilities"]["apng"]["value"] = 1
        with self.assertRaises(ValueError):
            validate(p)

    def test_simulation_cannot_claim_physical(self):
        p = synthetic()
        p["capabilities"]["apng"]["status"] = "hardware_verified"
        with self.assertRaises(ValueError):
            validate(p)

    def test_replay_provenance(self):
        a = RecordedDevice(synthetic())
        self.assertEqual(a.profile["mode"], "replay")
        self.assertEqual(a.profile["capabilities"], synthetic()["capabilities"])
        self.assertEqual(a.plan(self.bundle)["evidence_mode"], "replay")
        self.assertIn("hardware acceptance", a.plan(self.bundle)["compatibility"])

    def test_discovery_denies_without_approval(self):
        with self.assertRaises(PermissionError):
            discover()

    def test_desktop_discovery_unavailable(self):
        with patch.dict(os.environ, {"TERMUX_VERSION": "", "PREFIX": ""}):
            with self.assertRaises(RuntimeError):
                discover(True)

    def test_discovery_mocked_local_only(self):
        import subprocess
        with patch.dict(os.environ, {"TERMUX_VERSION": "0.118"}), patch(
            "device.profiles.subprocess.run",
            side_effect=[subprocess.CompletedProcess([], 0, stdout="13\n"),
                         subprocess.CompletedProcess([], 0, stdout="Physical size: 1920x1080\n")]
        ) as call:
            p = discover(True, self.root, "4.74")
        self.assertEqual([c.args[0] for c in call.call_args_list],
                         [["/system/bin/getprop", "ro.build.version.release"], ["/system/bin/wm", "size"]])
        self.assertEqual(p["capabilities"]["display_width"]["value"], 1920)
        self.assertEqual(p["capabilities"]["android_version"]["value"], "13")
        self.assertEqual(p["capabilities"]["projectivy_version"]["uncertainty"], "estimated")
        self.assertIsNone(p["capabilities"]["apng"]["value"])
        self.assertIsNone(p["capabilities"]["storage_access"]["value"])

    def test_selection_and_unknown_fallback(self):
        self.assertEqual(plan(self.bundle, synthetic())["format"], "apng")
        self.assertEqual(plan(self.bundle, synthetic("png-only"))["format"], "png")
        self.assertEqual(plan(self.bundle, synthetic("unknown"))["format"], "png")
        self.assertTrue(plan(self.bundle, synthetic("no-storage"))["blocked"])

    def test_approval_bound_to_profile(self):
        approved = plan(self.bundle, synthetic())["approval"]
        with self.assertRaises(PermissionError):
            stage(self.bundle, synthetic("png-only"), self.target, approved)
        self.assertEqual(list(self.target.iterdir()), [])

    def test_successful_virtual_transfer(self):
        a = VirtualDevice(self.target, synthetic("png-only"))
        path = a.transfer(self.bundle, a.plan(self.bundle)["approval"])
        receipt = json.loads((path / "receipt.json").read_text())
        self.assertFalse(receipt["physical_restore_verified"])
        self.assertEqual(receipt["evidence_mode"], "simulation")
        self.assertEqual((path / "01-logo.png").read_bytes(), self.bundle.selected("fallbacks/01-logo.png"))

    def test_each_failure_does_not_commit(self):
        a = VirtualDevice(self.target, synthetic())
        for fault in ("disconnect", "permission", "disk-full", "corruption"):
            with self.subTest(fault=fault), self.assertRaises((OSError, ValueError)):
                a.transfer(self.bundle, a.plan(self.bundle)["approval"], fault)
            self.assertEqual(list(self.target.iterdir()), [])
        self.assertTrue(a.transfer(self.bundle, a.plan(self.bundle)["approval"]).is_dir())

    def test_storage_capacity(self):
        p = synthetic()
        p["capabilities"]["free_bytes"]["value"] = 1
        self.assertTrue(plan(self.bundle, p)["blocked"])

    def test_virtual_lock_is_fail_closed(self):
        a = VirtualDevice(self.target, synthetic())
        lock = self.target / ".studio.lock"
        lock.write_text("prior interrupted operation")
        with self.assertRaises(FileExistsError):
            a.transfer(self.bundle, a.plan(self.bundle)["approval"])
        self.assertEqual(lock.read_text(), "prior interrupted operation")

    def test_cumulative_virtual_limit(self):
        p = synthetic()
        amount = plan(self.bundle, p)["bytes"]
        p["capabilities"]["free_bytes"]["value"] = amount + 65536
        a = VirtualDevice(self.target, p)
        approval = a.plan(self.bundle)["approval"]
        a.transfer(self.bundle, approval)
        with self.assertRaises(ValueError):
            a.transfer(self.bundle, approval)

    def test_corrupt_zip(self):
        fixture(self.path, corrupt=True)
        with self.assertRaises(ValueError):
            Bundle(self.path)

    def test_zip_traversal(self):
        fixture(self.path, extra="../escape")
        with self.assertRaises(ValueError):
            Bundle(self.path)

    def test_changed_bundle_blocks_stage(self):
        self.path.write_bytes(b"changed")
        with self.assertRaises((ValueError, zipfile.BadZipFile)):
            stage(self.bundle, synthetic(), self.target, plan(self.bundle, synthetic())["approval"])

    def test_windows_style_unicode_spaces_and_readonly_vault(self):
        directory = self.root / "Studio test \u00e9 with spaces"
        directory.mkdir()
        source = directory / "Original Export.PLBackup"
        source.write_bytes(b"opaque fixture")
        vault = Vault(directory / "Backup Vault")
        identity = vault.capture(source, "test")
        try:
            recovery = vault.recovery_copy(identity, directory)
            self.assertEqual(verify_recovery_copy(recovery)["size"], source.stat().st_size)
            self.assertEqual(source.read_bytes(), b"opaque fixture")
        finally:
            (vault.root / identity / "snapshot.plbackup").chmod(0o600)

    def test_windows_like_locked_file_fails_closed(self):
        a = VirtualDevice(self.target, synthetic())
        with patch("device.deploy.file_digest", side_effect=PermissionError("simulated sharing violation")):
            with self.assertRaises(PermissionError):
                a.transfer(self.bundle, a.plan(self.bundle)["approval"])
        self.assertFalse(list(self.target.iterdir()))

    def test_duplicate_profile_keys_rejected(self):
        path = self.root / "duplicate.json"
        path.write_text('{"schema":1,"schema":1}')
        with self.assertRaises(ValueError):
            read_json(path)


if __name__ == "__main__":
    unittest.main()
