"""Portable capability profiles. Imported evidence is a claim, not live authority."""
import datetime as dt
import json
import os
from pathlib import Path
import re
import shutil
import subprocess

LIMIT = 64 * 1024
MODES = {"simulation", "replay", "local_discovery"}
STATUSES = {"unknown", "simulated", "documented", "observed", "hardware_verified", "failed"}
BOOL_FIELDS = {"png", "apng", "animated_webp", "gif", "theme_import", "plugin_install", "storage_access"}
TEXT_FIELDS = {"android_version", "projectivy_version", "termux_version"}
INT_FIELDS = {"display_width", "display_height", "max_icon_px", "free_bytes"}
FIELDS = BOOL_FIELDS | TEXT_FIELDS | INT_FIELDS


def canonical(value):
    return json.dumps(value, ensure_ascii=True, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("ascii")


def unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON key")
        result[key] = value
    return result


def read_json(path, limit=LIMIT):
    with Path(path).open("rb") as stream:
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise ValueError("JSON size limit exceeded")
    return json.loads(data, object_pairs_hook=unique, parse_constant=lambda _: (_ for _ in ()).throw(ValueError("Nonfinite JSON")))


def save_json(path, value):
    """Publish complete JSON without replacing any existing user file."""
    path = Path(path)
    payload = canonical(value) + b"\n"
    if len(payload) > LIMIT:
        raise ValueError("JSON size limit exceeded")
    # Exclusive publication; an interrupted file is invalid and cannot authorize anything.
    with path.open("xb") as out:
        out.write(payload)
        out.flush()
        os.fsync(out.fileno())


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat()


def observation(value=None, status="unknown", provenance="not measured", uncertainty="unknown"):
    return {"value": value, "status": status, "provenance": provenance, "uncertainty": uncertainty}


def profile(mode, label, observations, timestamp=None):
    return validate({"schema": 1, "mode": mode, "label": label, "captured_utc": timestamp or now(),
                     "capabilities": {key: observations.get(key, observation()) for key in sorted(FIELDS)}})


def validate(data):
    if not isinstance(data, dict) or set(data) != {"schema", "mode", "label", "captured_utc", "capabilities"}:
        raise ValueError("Invalid profile structure")
    if type(data["schema"]) is not int or data["schema"] != 1 or data["mode"] not in MODES:
        raise ValueError("Unsupported profile")
    if not isinstance(data["label"], str) or not re.fullmatch(r"[A-Za-z0-9 _.-]{1,64}", data["label"]):
        raise ValueError("Invalid profile label (use a nonidentifying alias)")
    parsed = dt.datetime.fromisoformat(data["captured_utc"])
    if parsed.tzinfo is None:
        raise ValueError("Timestamp must have timezone")
    caps = data["capabilities"]
    if not isinstance(caps, dict) or set(caps) != FIELDS:
        raise ValueError("Capability fields must match schema 1")
    for key, record in caps.items():
        if not isinstance(record, dict) or set(record) != {"value", "status", "provenance", "uncertainty"}:
            raise ValueError("Invalid observation: " + key)
        value, status = record["value"], record["status"]
        if status not in STATUSES or record["uncertainty"] not in {"unknown", "estimated", "bounded", "measured"}:
            raise ValueError("Invalid evidence classification")
        if not isinstance(record["provenance"], str) or not 1 <= len(record["provenance"]) <= 160:
            raise ValueError("Invalid provenance")
        if status in {"unknown", "failed"}:
            if value is not None:
                raise ValueError("Missing/failed evidence must not invent a value")
        else:
            if key in BOOL_FIELDS and type(value) is not bool:
                raise ValueError("Expected boolean: " + key)
            if key in INT_FIELDS and (type(value) is not int or not 0 <= value <= 2**53 - 1
                                      or (key != "free_bytes" and not 1 <= value <= 32768)):
                raise ValueError("Invalid numeric capability: " + key)
            if key in TEXT_FIELDS and (not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9 ._+-]{1,64}", value)):
                raise ValueError("Invalid version: " + key)
        if data["mode"] == "simulation" and status not in {"unknown", "simulated", "failed"}:
            raise ValueError("Simulation cannot claim observed or physical evidence")
    return data


def synthetic(preset="modern"):
    if preset not in {"modern", "png-only", "no-storage", "unknown"}:
        raise ValueError("Unknown virtual device preset")
    values = {"png": True, "apng": preset == "modern", "storage_access": preset != "no-storage",
              "display_width": 1920, "display_height": 1080, "max_icon_px": 384, "free_bytes": 32 * 1024**2}
    if preset == "unknown":
        values.pop("apng")
        values.pop("png")
    return profile("simulation", "virtual-" + preset,
                   {k: observation(v, "simulated", "synthetic fixture " + preset, "estimated") for k, v in values.items()},
                   "2000-01-01T00:00:00+00:00")


def replay(data):
    """Retain historical observations but explicitly downgrade their operational context."""
    checked = validate(data)
    return profile("replay", checked["label"], checked["capabilities"], checked["captured_utc"])


def discover(authorized=False, folder=None, projectivy_version=None):
    """Read local, allowlisted observations only. No package/private-file scans or network."""
    if not authorized:
        raise PermissionError("Explicit --authorize-local-read required")
    if not (os.environ.get("TERMUX_VERSION") or str(os.environ.get("PREFIX", "")).startswith("/data/data/com.termux/")):
        raise RuntimeError("Termux not detected; use a virtual profile on desktop")
    caps = {}
    def observed(key, value, source, uncertainty="measured"):
        caps[key] = observation(value, "observed", source, uncertainty)
    termux = os.environ.get("TERMUX_VERSION")
    if termux and re.fullmatch(r"[A-Za-z0-9 ._+-]{1,64}", termux):
        observed("termux_version", termux, "local TERMUX_VERSION", "estimated")
    # Fixed Android property; may be unavailable. Never probe identifiers.
    try:
        result = subprocess.run(["/system/bin/getprop", "ro.build.version.release"],
                                capture_output=True, text=True, timeout=3, check=True)
        value = result.stdout.strip()
        if re.fullmatch(r"[A-Za-z0-9 ._+-]{1,64}", value):
            observed("android_version", value, "local read-only getprop")
    except (OSError, subprocess.SubprocessError):
        pass
    try:
        result = subprocess.run(["/system/bin/wm", "size"], capture_output=True,
                                text=True, timeout=3, check=True)
        sizes = re.findall(r"^(?:Physical|Override) size: (\d+)x(\d+)$", result.stdout, re.MULTILINE)
        if sizes:
            width, height = map(int, sizes[-1])
            if 1 <= width <= 32768 and 1 <= height <= 32768:
                observed("display_width", width, "local read-only wm size")
                observed("display_height", height, "local read-only wm size")
    except (OSError, subprocess.SubprocessError):
        pass
    if folder is not None:
        # Owner explicitly selects an accessible shared directory. No write probe.
        try:
            target = Path(folder)
            if not target.is_dir():
                raise OSError("directory unavailable")
            observed("free_bytes", shutil.disk_usage(target).free, "selected directory disk usage")
            # Read/list access is not evidence of write permission.
        except OSError:
            caps["free_bytes"] = observation(None, "failed", "selected directory inaccessible")
    if projectivy_version is not None:
        observed("projectivy_version", projectivy_version, "owner-reported installed version", "estimated")
    return profile("local_discovery", "local-termux", caps)
