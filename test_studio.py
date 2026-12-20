import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import studio

class StudioTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.source = self.root / "real-export-fixture.plbackup"
        self.source.write_bytes(b"synthetic opaque export")
        self.vault = studio.Vault(self.root / "vault")

    def tearDown(self):
        self.tmp.cleanup()

    def test_capture_preserves_source(self):
        ident = self.vault.capture(self.source, "original")
        self.assertEqual(self.vault.verify(ident)["label"], "original")
        self.assertEqual(self.source.read_bytes(), b"synthetic opaque export")
        self.assertFalse(self.vault.verify(ident)["restoration_verified"])

    def test_subsequent_capture_does_not_overwrite(self):
        one = self.vault.capture(self.source, "original")
        self.source.write_bytes(b"second")
        two = self.vault.capture(self.source, "second")
        self.assertNotEqual(one, two)
        self.assertEqual((self.vault.root / one / "snapshot.plbackup").read_bytes(), b"synthetic opaque export")
        self.assertEqual(len(self.vault.entries()), 2)

    def test_corruption_blocks_restore_copy(self):
        ident = self.vault.capture(self.source, "original")
        blob = self.vault.root / ident / "snapshot.plbackup"
        blob.chmod(0o600)
        blob.write_bytes(b"corrupt")
        with self.assertRaises(ValueError):
            self.vault.recovery_copy(ident, self.root)

    def test_recovery_copy_unique(self):
        ident = self.vault.capture(self.source, "original")
        a = self.vault.recovery_copy(ident, self.root)
        b = self.vault.recovery_copy(ident, self.root)
        self.assertNotEqual(a, b)
        self.assertEqual(a.read_bytes(), self.source.read_bytes())
        self.assertEqual(b.read_bytes(), self.source.read_bytes())

    def test_disk_limit(self):
        with patch.object(studio, "ensure_space", side_effect=ValueError("space")):
            with self.assertRaises(ValueError):
                self.vault.capture(self.source, "original")
        self.assertEqual(self.vault.entries(), [])

    def test_interrupted_capture_is_not_committed(self):
        with patch.object(studio, "stream_copy", side_effect=OSError("interruption")):
            with self.assertRaises(OSError):
                self.vault.capture(self.source, "original")
        self.assertEqual(list(self.vault.root.iterdir()), [])

    def test_abandoned_stage_not_a_snapshot(self):
        (self.vault.root / ".incoming-broken").mkdir()
        self.assertEqual(self.vault.entries(), [])

    def test_unknown_snapshot(self):
        with self.assertRaises(ValueError):
            self.vault.verify("../outside")

    def test_invalid_source(self):
        invalid = self.root / "x.plbackup"
        invalid.write_bytes(b"")
        with self.assertRaises(ValueError):
            self.vault.capture(invalid, "empty")

    def test_symlink_not_accepted(self):
        link = self.root / "linked.plbackup"
        try:
            link.symlink_to(self.source)
        except OSError as error:
            if getattr(error, "winerror", None) == 1314:
                self.skipTest("Windows symlink privilege unavailable")
            raise
        with self.assertRaises(ValueError):
            self.vault.capture(link, "linked")

    def test_non_object_manifest(self):
        ident = self.vault.capture(self.source, "original")
        manifest = self.vault.root / ident / "manifest.json"
        manifest.write_text("[]")
        with self.assertRaises(ValueError):
            self.vault.verify(ident)

    def test_invalid_metadata_size(self):
        ident = self.vault.capture(self.source, "original")
        manifest = self.vault.root / ident / "manifest.json"
        data = json.loads(manifest.read_text())
        data["size"] = True
        manifest.write_text(json.dumps(data))
        with self.assertRaises(ValueError):
            self.vault.verify(ident)

    def test_independent_recovery_verification(self):
        ident = self.vault.capture(self.source, "original")
        copy = self.vault.recovery_copy(ident, self.root)
        self.assertEqual(studio.verify_recovery_copy(copy)["size"], len(self.source.read_bytes()))

    def test_independent_recovery_corruption(self):
        ident = self.vault.capture(self.source, "original")
        copy = self.vault.recovery_copy(ident, self.root)
        copy.write_bytes(b"damaged")
        with self.assertRaises(ValueError):
            studio.verify_recovery_copy(copy)

    def test_receipt_missing(self):
        ident = self.vault.capture(self.source, "original")
        copy = self.vault.recovery_copy(ident, self.root)
        copy.with_suffix(".plbackup.json").unlink()
        with self.assertRaises(ValueError):
            studio.verify_recovery_copy(copy)

    def test_source_changes_mid_capture(self):
        original = studio.stream_copy
        def mutate_after_copy(source, target):
            result = original(source, target)
            source.write_bytes(b"changed")
            return result
        with patch.object(studio, "stream_copy", side_effect=mutate_after_copy):
            with self.assertRaises(ValueError):
                self.vault.capture(self.source, "changing")
        self.assertEqual(self.vault.entries(), [])

    def test_terminal_check_creates_no_vault(self):
        vault = self.root / "new-vault"
        result = subprocess.run([sys.executable, str(Path(studio.__file__)), "--check", "--vault", str(vault)],
                                capture_output=True, text=True, check=True, timeout=5)
        self.assertIn("No changes performed", result.stdout)
        self.assertFalse(vault.exists())

    def test_terminal_end_to_end(self):
        vault = self.root / "cli-vault"
        result = subprocess.run([sys.executable, str(Path(studio.__file__)), "--vault", str(vault),
                                 "--exports", str(self.root)],
                                input="1\n1\noriginal\n2\n3\n1\n\n5\n\n1\n0\n",
                                capture_output=True, text=True, check=True, timeout=5)
        self.assertIn("Verified byte copy captured", result.stdout)
        self.assertIn("Verified recovery copy", result.stdout)
        self.assertIn("INTEGRITY PASS", result.stdout)
        self.assertEqual(len(list(self.root.glob("projectivy-recovery-*.plbackup"))), 1)
        self.assertNotIn("Operation stopped", result.stdout)

if __name__ == "__main__":
    unittest.main(verbosity=2)
