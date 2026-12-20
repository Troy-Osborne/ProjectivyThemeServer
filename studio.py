"""Projectivy Studio bootstrap: manual, local-only backup vault."""
import argparse
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import tempfile
import uuid

VERSION = "0.3-bootstrap.2"
MAX_BYTES = 128 * 1024 * 1024
RESERVE_BYTES = 32 * 1024 * 1024

def digest(path):
    h = hashlib.sha256()
    size = 0
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            size += len(block)
            if size > MAX_BYTES:
                raise ValueError("Backup exceeds 128 MiB limit")
            h.update(block)
    return h.hexdigest(), size

def validate_receipt(metadata):
    if not isinstance(metadata, dict):
        raise ValueError("Invalid manifest type")
    value = metadata.get("sha256")
    size = metadata.get("size")
    if not isinstance(value, str) or len(value) != 64 or any(c not in "0123456789abcdef" for c in value):
        raise ValueError("Invalid SHA-256")
    if type(size) is not int or not 0 < size <= MAX_BYTES:
        raise ValueError("Invalid byte count")
    return metadata

def verify_recovery_copy(path):
    path = Path(path)
    regular(path)
    receipt = path.with_suffix(path.suffix + ".json")
    if receipt.is_symlink() or not receipt.is_file() or receipt.stat().st_size > 16384:
        raise ValueError("Missing or invalid recovery receipt")
    metadata = validate_receipt(json.loads(receipt.read_text(encoding="utf-8")))
    if metadata.get("schema") != 1 or metadata.get("filename") != path.name:
        raise ValueError("Receipt does not identify this recovery file")
    if digest(path) != (metadata["sha256"], metadata["size"]):
        raise ValueError("Recovery copy integrity failure")
    return metadata

def regular(path):
    if not stat.S_ISREG(path.lstat().st_mode):
        raise ValueError("Not a regular file: " + str(path))
    size = path.stat().st_size
    if not 0 < size <= MAX_BYTES:
        raise ValueError("Backup size must be 1 byte to 128 MiB")
    return size

def stream_copy(source, target):
    h = hashlib.sha256()
    total = 0
    with source.open("rb") as inp, target.open("xb") as out:
        for block in iter(lambda: inp.read(1024 * 1024), b""):
            total += len(block)
            if total > MAX_BYTES:
                raise ValueError("Backup exceeds size limit")
            out.write(block)
            h.update(block)
        out.flush()
        os.fsync(out.fileno())
    return h.hexdigest(), total

def ensure_space(directory, size):
    if shutil.disk_usage(directory).free < size + RESERVE_BYTES:
        raise ValueError("Insufficient free space (32 MiB reserve required)")

class Vault:
    def __init__(self, root):
        self.root = Path(root).expanduser()
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)

    def entries(self):
        return sorted((p.name for p in self.root.iterdir()
                       if not p.is_symlink() and p.is_dir() and
                       len(p.name) == 32 and all(c in "0123456789abcdef" for c in p.name)))

    def capture(self, source, label):
        source = Path(source)
        if source.suffix.lower() != ".plbackup":
            raise ValueError("Select a .plbackup exported by Projectivy")
        before = source.stat()
        size = regular(source)
        ensure_space(self.root, size)
        ident = uuid.uuid4().hex
        stage = Path(tempfile.mkdtemp(prefix=".incoming-", dir=self.root))
        try:
            hash_value, count = stream_copy(source, stage / "snapshot.plbackup")
            after = source.stat()
            if (before.st_size, before.st_mtime_ns, before.st_ino) != (
                after.st_size, after.st_mtime_ns, after.st_ino
            ) or count != size or digest(source) != (hash_value, count):
                raise ValueError("Source changed during capture; export again")
            if digest(stage / "snapshot.plbackup") != (hash_value, count):
                raise ValueError("Copy integrity check failed")
            metadata = {"schema": 1, "id": ident, "label": str(label)[:120],
                        "source_name": source.name, "sha256": hash_value, "size": count,
                        "captured_utc": dt.datetime.now(dt.timezone.utc).isoformat(),
                        "restoration_verified": False}
            with (stage / "manifest.json").open("x", encoding="utf-8") as f:
                json.dump(metadata, f, indent=2)
                f.flush()
                os.fsync(f.fileno())
            (stage / "snapshot.plbackup").chmod(0o400)
            stage.rename(self.root / ident)
            return ident
        finally:
            if stage.exists():
                shutil.rmtree(stage)

    def verify(self, ident):
        if ident not in self.entries():
            raise ValueError("Unknown snapshot")
        directory = self.root / ident
        manifest = directory / "manifest.json"
        blob = directory / "snapshot.plbackup"
        if manifest.is_symlink() or not manifest.is_file() or manifest.stat().st_size > 16384:
            raise ValueError("Invalid manifest")
        metadata = validate_receipt(json.loads(manifest.read_text(encoding="utf-8")))
        regular(blob)
        if metadata.get("id") != ident or metadata.get("schema") != 1 or not isinstance(metadata.get("label"), str):
            raise ValueError("Invalid snapshot identity")
        if digest(blob) != (metadata.get("sha256"), metadata.get("size")):
            raise ValueError("Snapshot integrity failure")
        return metadata

    def recovery_copy(self, ident, destination):
        metadata = self.verify(ident)
        destination = Path(destination).expanduser()
        if not destination.is_dir():
            raise ValueError("Destination must be an existing accessible folder")
        ensure_space(destination, metadata["size"])
        target = destination / ("projectivy-recovery-" + ident[:8] + "-" + uuid.uuid4().hex[:8] + ".plbackup")
        temporary = target.with_suffix(".partial")
        try:
            copied = stream_copy(self.root / ident / "snapshot.plbackup", temporary)
            if copied != (metadata["sha256"], metadata["size"]) or digest(temporary) != copied:
                raise ValueError("Recovery copy integrity failure")
            # Unique random destination; check again before rename.
            if target.exists():
                raise ValueError("Recovery file already exists")
            temporary.rename(target)
            # Receipt is independently verifiable without access to the private vault.
            # If interrupted here, the backup remains; never identify it as verified
            # until an intact receipt is available.
            receipt = target.with_suffix(target.suffix + ".json")
            receipt_metadata = {"schema": 1, "filename": target.name,
                                "sha256": copied[0], "size": copied[1],
                                "restoration_verified": False}
            with receipt.open("x", encoding="utf-8") as out:
                json.dump(receipt_metadata, out, indent=2)
                out.flush()
                os.fsync(out.fileno())
            verify_recovery_copy(target)
            return target
        finally:
            if temporary.exists():
                temporary.unlink()

def find_exports(folder):
    if not folder.is_dir():
        return []
    return sorted((item for item in folder.iterdir()
                   if item.suffix.lower() == ".plbackup" and
                   not item.is_symlink() and item.is_file()), key=lambda p: p.name.lower())

def choose(items):
    if not items:
        print("No entries found.")
        return None
    for i, item in enumerate(items, 1):
        print(f"{i}. {item}")
    answer = input("Number (Enter to cancel): ").strip()
    if not answer:
        return None
    if not answer.isdigit() or not 1 <= int(answer) <= len(items):
        print("Invalid selection.")
        return None
    return items[int(answer) - 1]

def menu(vault, downloads):
    print("Projectivy Studio", VERSION)
    print("Local manual backup vault. No ADB, root or launcher modification.")
    print("Vault:", vault.root)
    print("Export folder:", downloads)
    while True:
        print("\n1. Capture Projectivy export\n2. Verify saved backups\n3. Create manual restore copy\n4. Restore rehearsal instructions\n5. Verify independent recovery copy\n0. Exit")
        try:
            option = input("> ").strip()
            if option == "0":
                return
            if option == "1":
                if not downloads.is_dir():
                    print("Storage unavailable. In Termux run termux-setup-storage, grant access, and return.")
                    continue
                source = choose(find_exports(downloads))
                if source is not None:
                    label = input("Snapshot label (e.g. original): ").strip() or "unlabelled"
                    ident = vault.capture(source, label)
                    print("Verified byte copy captured:", ident)
                    print("Restorability NOT verified. Original export unchanged.")
            elif option == "2":
                for ident in vault.entries():
                    try:
                        data = vault.verify(ident)
                        print(ident, data["label"], data["size"], "bytes: INTEGRITY PASS; restore unverified")
                    except (OSError, ValueError, TypeError, KeyError) as error:
                        print(ident, "INTEGRITY FAIL:", error)
                if not vault.entries():
                    print("Vault is empty.")
            elif option == "3":
                identifiers = vault.entries()
                ident = choose(identifiers)
                if ident is not None:
                    dest = input(f"Destination folder (Enter for {downloads}): ").strip()
                    result = vault.recovery_copy(ident, Path(dest) if dest else downloads)
                    print("Verified recovery copy:", result)
                    print("Keep the matching .plbackup.json receipt with the copy.")
                    print("No launcher change performed. Import manually using Projectivy.")
            elif option == "4":
                print("1. Export settings using Projectivy's supported export workflow.")
                print("2. Capture it in Studio and verify integrity.")
                print("3. Create another copy on independent storage, e.g. USB if writable.")
                print("4. Confirm the import workflow can find the copy before changing settings.")
                print("5. Only with a usable recovery path, change one icon and manually restore.")
                print("6. Verify original icon, Home, navigation, app launch and reboot.")
                print("Do not proceed to a change if a supported recovery workflow is unavailable.")
            elif option == "5":
                candidates = [p for p in find_exports(downloads) if p.name.startswith("projectivy-recovery-")]
                folder = input(f"Recovery folder (Enter for {downloads}): ").strip()
                if folder:
                    candidates = [p for p in find_exports(Path(folder).expanduser()) if p.name.startswith("projectivy-recovery-")]
                selected = choose(candidates)
                if selected is not None:
                    data = verify_recovery_copy(selected)
                    print("INTEGRITY PASS:", data["size"], "bytes; restore unverified.")
            else:
                print("Choose 0–5.")
        except (EOFError, KeyboardInterrupt):
            print("\nExiting without changing launcher.")
            return
        except (OSError, ValueError, TypeError, KeyError) as error:
            print("Operation stopped:", error)

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--vault", type=Path, default=Path.home()/".projectivy-studio"/"vault")
    p.add_argument("--exports", type=Path, default=Path.home()/"storage"/"downloads")
    p.add_argument("--verify-copy", type=Path, help="Check a portable recovery copy/receipt without creating a vault")
    p.add_argument("--check", action="store_true", help="Read-only startup check (no vault creation)")
    args = p.parse_args()
    if args.verify_copy:
        try:
            metadata = verify_recovery_copy(args.verify_copy)
        except (OSError, ValueError, TypeError, KeyError) as error:
            p.exit(1, f"INTEGRITY FAIL: {error}\n")
        print("INTEGRITY PASS:", metadata["size"], "bytes; restore unverified.")
        return
    if args.check:
        print("Projectivy Studio", VERSION)
        print("Python ready; exports folder accessible:", args.exports.is_dir())
        print("Vault exists:", args.vault.is_dir())
        print("No changes performed. No physical restore verified.")
        return
    menu(Vault(args.vault), args.exports)

if __name__ == "__main__":
    main()
