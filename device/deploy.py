"""Bounded, verified local staging. No code path applies Projectivy settings."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import struct
import tempfile
import zipfile
import zlib

from .profiles import canonical, validate, unique

MAX_ARCHIVE = 100 * 1024**2
MAX_STAGE = 100 * 1024**2
RESERVE = 32 * 1024**2
PNG = b"\x89PNG\r\n\x1a\n"
SAFE_PATH = re.compile(r"(?:icons/[0-9]{2}-[A-Za-z0-9_-]{1,90}\.apng|fallbacks/[0-9]{2}-[A-Za-z0-9_-]{1,90}\.png|recipe\.json|manifest\.json)")
HASH = re.compile(r"[a-f0-9]{64}")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def file_digest(path):
    h = hashlib.sha256()
    total = 0
    with Path(path).open("rb") as stream:
        while chunk := stream.read(1024**2):
            total += len(chunk)
            if total > MAX_ARCHIVE:
                raise ValueError("Bundle too large")
            h.update(chunk)
    return h.hexdigest()


def png_kind(data, dimensions):
    # Structural signature, not independent pixel decoding (covered by Pillow suite).
    if not data.startswith(PNG):
        raise ValueError("Invalid PNG signature")
    index, animated, end, first, idat = 8, False, False, True, False
    while index + 12 <= len(data):
        length, tag = struct.unpack_from(">I4s", data, index)
        if index + length + 12 > len(data):
            raise ValueError("Truncated PNG")
        payload = data[index + 8:index + 8 + length]
        crc, = struct.unpack_from(">I", data, index + 8 + length)
        if zlib.crc32(tag + payload) != crc:
            raise ValueError("PNG chunk CRC mismatch")
        if first:
            if tag != b"IHDR" or length != 13 or list(struct.unpack_from(">II", payload)) != dimensions:
                raise ValueError("PNG dimensions mismatch")
            first = False
        if tag == b"acTL":
            if animated or length != 8:
                raise ValueError("Invalid animation control")
            animated = True
        if tag == b"IDAT":
            idat = True
        index += length + 12
        if tag == b"IEND":
            end = True
            break
    if not end or not idat or index != len(data):
        raise ValueError("Invalid PNG end")
    return "apng" if animated else "png"


class Bundle:
    """Strict reader of Studio 0.4's store-mode media ZIP. Never extracts paths."""
    def __init__(self, path):
        self.path = Path(path)
        self.sha = file_digest(path)
        with zipfile.ZipFile(path) as z:
            entries = z.infolist()
            names = [i.filename for i in entries]
            if len(entries) > 50 or len(names) != len(set(n.lower() for n in names)) or any(
                    not SAFE_PATH.fullmatch(i.filename) or i.compress_type != zipfile.ZIP_STORED
                    or i.flag_bits & 1 or stat.S_ISLNK(i.external_attr >> 16) for i in entries):
                raise ValueError("Unsafe or unsupported ZIP entries")
            if sum(i.file_size for i in entries) > MAX_ARCHIVE:
                raise ValueError("ZIP expansion budget exceeded")
            if "manifest.json" not in names or z.getinfo("manifest.json").file_size > 1024**2:
                raise ValueError("Invalid manifest")
            m = json.loads(z.read("manifest.json"), object_pairs_hook=unique)
            if m.get("schema") != 1 or m.get("renderer") != "studio-frame/1":
                raise ValueError("Unsupported Studio manifest")
            dims = m.get("dimensions")
            if not isinstance(dims, list) or len(dims) != 2 or any(type(x) is not int or not 64 <= x <= 384 for x in dims):
                raise ValueError("Invalid dimensions")
            self.dimensions = dims
            self.records = m["files"]
            if not isinstance(self.records, list) or not 1 <= len(self.records) <= 24:
                raise ValueError("Invalid file count")
            self.receipts = {}
            def check(receipt, expected=None):
                name = receipt["path"]
                size = receipt["bytes"]
                sha = receipt["sha256"]
                if not isinstance(name, str) or name not in names or name in self.receipts or (
                        type(size) is not int or size != z.getinfo(name).file_size or not 0 < size <= MAX_ARCHIVE
                        or not isinstance(sha, str) or not HASH.fullmatch(sha)):
                    raise ValueError("Invalid receipt")
                data = z.read(name)
                if digest(data) != sha:
                    raise ValueError("Media digest mismatch")
                if expected and (not name.startswith("icons/" if expected == "apng" else "fallbacks/")
                                 or png_kind(data, dims) != expected):
                    raise ValueError("Invalid media format")
                self.receipts[name] = {"path": name, "bytes": size, "sha256": sha}
            for record in self.records:
                check(record["animation"], "apng")
                check(record["fallback"], "png")
            if m["recipe"]["path"] != "recipe.json":
                raise ValueError("Invalid recipe path")
            check(m["recipe"])
            if set(names) != set(self.receipts) | {"manifest.json"}:
                raise ValueError("Unlisted ZIP members")
        if file_digest(path) != self.sha:
            raise ValueError("Bundle changed during verification")

    def selected(self, path):
        receipt = self.receipts[path]
        with zipfile.ZipFile(self.path) as z:
            info = z.getinfo(path)
            if info.file_size != receipt["bytes"]:
                raise ValueError("Bundle changed")
            data = z.read(path)
        if digest(data) != receipt["sha256"]:
            raise ValueError("Bundle changed")
        return data


def plan(bundle, profile):
    validate(profile)
    caps = profile["capabilities"]
    def value(key):
        return caps[key]["value"]
    is_sim = profile["mode"] == "simulation"
    reasons = []
    if value("storage_access") is False:
        reasons.append("Target reports no storage access")
    if value("max_icon_px") is not None and max(bundle.dimensions) > value("max_icon_px"):
        reasons.append("Icon resolution exceeds reported limit")
    # Unknown animation is never treated as supported; PNG is a manual candidate
    # even if its TV support is unknown. A known false PNG blocks fallback.
    if value("apng") is True:
        chosen = "animation"
    elif value("png") is not False:
        chosen = "fallback"
    else:
        chosen = None
        reasons.append("No candidate supported format")
    files = [bundle.receipts[r[chosen]["path"]] for r in bundle.records] if chosen else []
    total = sum(r["bytes"] for r in files)
    if value("free_bytes") is not None and total > value("free_bytes"):
        reasons.append("Insufficient reported free space")
    result = {"schema": 1, "bundle_sha256": bundle.sha, "profile_sha256": digest(canonical(profile)),
              "evidence_mode": profile["mode"], "format": "apng" if chosen == "animation" else "png" if chosen else None,
              "files": files, "bytes": total, "blocked": reasons,
              "compatibility": "simulated-only" if is_sim else "historical-or-local-claims; hardware acceptance required",
              "launcher_change": "not implemented; supervised real-TV restoration gate required",
              "scope": "local media staging only"}
    result["approval"] = digest(canonical(result))
    return result


def is_redirect(path):
    # Windows junctions/reparse points are not necessarily symlinks.
    info = path.lstat()
    return path.is_symlink() or bool(getattr(info, "st_file_attributes", 0) & 0x400)


def stage(bundle, profile, root, approval, fault=None):
    prepared = plan(bundle, profile)
    if prepared["blocked"]:
        raise ValueError("; ".join(prepared["blocked"]))
    if approval != prepared["approval"]:
        raise PermissionError("Explicit approval of this bundle/profile plan required")
    if fault not in {None, "disconnect", "permission", "corruption", "disk-full"}:
        raise ValueError("Unknown simulated fault")
    if fault and profile["mode"] != "simulation":
        raise ValueError("Fault injection requires a virtual profile")
    root = Path(root)
    if not root.is_dir() or any(is_redirect(p) for p in [root, *root.parents] if p.exists()):
        raise ValueError("Choose an existing nonredirected local staging directory")
    if prepared["bytes"] > MAX_STAGE or shutil.disk_usage(root).free < prepared["bytes"] + RESERVE:
        raise ValueError("Local staging budget or reserve exceeded")
    # Every transaction has a separate directory, never overwrites files or
    # trusts prior completion. An abandoned .incoming directory is not a receipt.
    temp = Path(tempfile.mkdtemp(prefix=".incoming-", dir=root))
    final = root / ("staged-" + temp.name.removeprefix(".incoming-"))
    try:
        for index, item in enumerate(prepared["files"]):
            data = bundle.selected(item["path"])
            target = temp / Path(item["path"]).name
            if fault == "permission":
                raise PermissionError("Simulated permission revoked")
            if fault == "disk-full":
                raise OSError("Simulated disk full")
            with target.open("xb") as out:
                out.write(data)
                out.flush()
                os.fsync(out.fileno())
            if fault == "disconnect":
                raise ConnectionError("Simulated interruption after first copy")
            if fault == "corruption":
                target.write_bytes(b"simulated bad transfer")
            if file_digest(target) != item["sha256"]:
                raise ValueError("Staged media integrity failure")
        if file_digest(bundle.path) != bundle.sha:
            raise ValueError("Bundle changed during staging")
        receipt = {**prepared, "status": "local-media-verified", "physical_restore_verified": False}
        with (temp / "receipt.json").open("xb") as stream:
            stream.write(canonical(receipt) + b"\n")
            stream.flush()
            os.fsync(stream.fileno())
        if final.exists():
            raise FileExistsError("Staged transaction already exists")
        temp.rename(final)
        return final
    finally:
        if temp.exists():
            shutil.rmtree(temp)


class VirtualDevice:
    """Explicitly bounded simulated target backed by a user-chosen local directory."""
    def __init__(self, root, profile):
        self.root, self.profile = Path(root), validate(profile)
        if self.profile["mode"] != "simulation":
            raise ValueError("VirtualDevice requires simulation profile")

    def plan(self, bundle):
        return plan(bundle, self.profile)

    def transfer(self, bundle, approval, fault=None):
        # Dedicated virtual directory; capacity counts committed and abandoned data.
        # Interrupted directories are not recovered blindly; preserve for inspection.
        if not self.root.is_dir() or is_redirect(self.root):
            raise ValueError("Virtual root must be an existing ordinary directory")
        lock = self.root / ".studio.lock"
        # A crashed process leaves a lock rather than silently permitting overcommit.
        with lock.open("x", encoding="ascii") as token:
            token.write(str(os.getpid()))
        try:
            used = 0
            count = 0
            for entry in self.root.iterdir():
                if entry == lock:
                    continue
                count += 1
                if count > 128 or is_redirect(entry) or not entry.is_dir() or not entry.name.startswith(("staged-", ".incoming-")):
                    raise ValueError("Virtual root must contain only bounded simulator transactions")
                for item in entry.iterdir():
                    count += 1
                    if count > 4096 or is_redirect(item) or not item.is_file():
                        raise ValueError("Invalid virtual storage member")
                    used += item.stat().st_size
            capacity = self.profile["capabilities"]["free_bytes"]["value"]
            ceiling = min(capacity if capacity is not None else MAX_STAGE, MAX_STAGE)
            if used + self.plan(bundle)["bytes"] + 65536 > ceiling:
                raise ValueError("Virtual storage capacity exceeded")
            return stage(bundle, self.profile, self.root, approval, fault)
        finally:
            lock.unlink()



class RecordedDevice:
    """Read-only historical adapter. No operational authority from historical data."""
    def __init__(self, observations):
        from .profiles import replay
        self.profile = replay(observations)

    def plan(self, bundle):
        return plan(bundle, self.profile)
