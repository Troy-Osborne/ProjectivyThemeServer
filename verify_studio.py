"""Bounded sequential QA with explicit, hash-checked resume. No automatic downloads."""
import argparse
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from http.server import HTTPServer

from serve_editor import EditorHandler
from device.deploy import Bundle, VirtualDevice
from device.profiles import synthetic

ROOT = Path(__file__).resolve().parent
MIB = 1024**2
BASE = ("test_studio.py", "test_device.py", "test_runner.py", "studio.py", "serve_editor.py", "verify_studio.py",
        "desktop.py", "device_cli.py", "Projectivy_Studio.cmd")
SOURCES = sorted(set(BASE) | {str(p.relative_to(ROOT)) for folder in ("tests", "editor", "device")
                             for p in (ROOT / folder).iterdir() if p.is_file() and p.suffix in {".py", ".mjs", ".cjs", ".html", ".css"}})
MODES = {"smoke": ["python", "http"], "standard": ["python", "http", "engine", "browser"],
         "extended": ["python", "http", "engine", "browser", "campaign"]}
LIMIT_LOG = 4 * MIB
LIMIT_STAGE = 128 * MIB


def sha(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(MIB):
            h.update(chunk)
    return h.hexdigest()


def source_digest():
    entries = {name: sha(ROOT / name) for name in SOURCES}
    return hashlib.sha256(json.dumps(entries, sort_keys=True).encode()).hexdigest()


def timestamp():
    return dt.datetime.now(dt.timezone.utc).isoformat()


def write_report(path, data):
    tmp = path.with_suffix(".tmp")
    with tmp.open("w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, sort_keys=True)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def manifest(directory):
    records = {}
    total = 0
    for file in sorted(directory.rglob("*")):
        if file.is_symlink() or getattr(file.stat(), "st_file_attributes", 0) & 0x400:
            raise ValueError("Unexpected redirected test artifact")
        if file.is_file():
            total += file.stat().st_size
            if len(records) > 4096 or total > LIMIT_STAGE:
                raise ValueError("Test artifact budget exceeded")
            records[file.relative_to(directory).as_posix()] = {"sha256": sha(file), "bytes": file.stat().st_size}
    return records


def sample_memory(pid):
    """Optional psutil; otherwise use Linux procfs. Missing measurements remain null."""
    try:
        import psutil
        root = psutil.Process(pid)
        total = 0
        for child in [root, *root.children(recursive=True)]:
            try:
                total += child.memory_info().rss
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                pass
        return total, "sampled_process_tree_rss"
    except ImportError:
        pass
    except Exception:
        return None, "unavailable"
    if sys.platform.startswith("linux"):
        try:
            sys.path.insert(0, str(ROOT / "tests"))
            try:
                from peak import tree, pss
                return sum(pss(child) for child in tree(pid)) * 1024, "sampled_process_tree_pss"
            finally:
                sys.path.pop(0)
        except (ImportError, OSError):
            pass
    return None, "unavailable"


def stop_process(proc):
    if proc.poll() is not None:
        return
    if os.name == "nt":
        # PID of our own child, never arbitrary device or user processes.
        subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True, timeout=10)
    else:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()


def run_command(argv, directory, log, env, timeout):
    print(" ", " ".join(map(str, argv)), flush=True)
    start = time.monotonic()
    peak, method = None, "unavailable"
    initial = shutil.disk_usage(directory).free
    command_env = dict(env)
    with log.open("wb") as out:
        proc = subprocess.Popen(argv, cwd=ROOT, env=command_env, stdout=out, stderr=subprocess.STDOUT,
                                start_new_session=os.name != "nt",
                                creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0)
        try:
            while proc.poll() is None:
                memory, measurement = sample_memory(proc.pid)
                if memory is not None:
                    peak = max(peak or 0, memory)
                    method = measurement
                if time.monotonic() - start > timeout:
                    raise TimeoutError("Command time budget exceeded")
                if log.stat().st_size > LIMIT_LOG or shutil.disk_usage(directory).free < 64 * MIB:
                    raise RuntimeError("Log or disk reserve exceeded")
                time.sleep(.10)
            code = proc.returncode
        finally:
            stop_process(proc)
    if log.stat().st_size > LIMIT_LOG:
        raise RuntimeError("Log budget exceeded")
    result = {"argv": [str(x) for x in argv], "exit": code, "wall_seconds": round(time.monotonic()-start, 3),
              "peak_memory_bytes": peak, "memory_method": method,
              "host_free_disk_change_bytes": initial - shutil.disk_usage(directory).free}
    if code:
        print(log.read_text(encoding="utf-8", errors="replace")[-2000:], flush=True)
    return result


def browser_env(env):
    if not shutil.which("node"):
        raise RuntimeError("Node.js absent. Editor still works; install Node only for full QA.")
    check = subprocess.run(["node", "tests/browser_launch.cjs"], cwd=ROOT, env=env,
                           capture_output=True, text=True, timeout=10)
    if check.returncode:
        raise RuntimeError("Existing Chromium browser and Playwright required for browser QA; no automatic install. " +
                           check.stderr[:700])
    env["CHROMIUM"] = check.stdout.strip()
    try:
        import PIL
    except ImportError:
        raise RuntimeError("Pillow is required only for independent export QA")
    return env


def execute(name, folder, results=None):
    from urllib.request import urlopen, Request, build_opener, ProxyHandler
    from urllib.error import HTTPError
    env = os.environ.copy()
    if results is None:
        results = []
    def command(argv, label, timeout=180):
        result = run_command(argv, folder, folder / (label + ".log"), env, timeout)
        results.append(result)
        if result["exit"]:
            raise RuntimeError("Command failed: " + label)
    if name == "python":
        command([sys.executable, "-m", "unittest", "-v", "test_studio", "test_device", "test_runner"], "python", 90)
    elif name == "engine":
        if not shutil.which("node"):
            raise RuntimeError("Node.js required for renderer QA")
        command(["node", "--test", "tests/engine.test.mjs"], "engine", 90)
    else:
        with HTTPServer(("127.0.0.1", 0), EditorHandler) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                url = f"http://127.0.0.1:{server.server_port}"
                if name == "http":
                    opener = build_opener(ProxyHandler({}))
                    with opener.open(url, timeout=5) as page:
                        assert b"Projectivy Studio" in page.read()
                        assert "connect-src 'none'" in page.headers["Content-Security-Policy"]
                    for request, expected in [(url + "/studio.py", 404), (url + "/../README.md", 404),
                                              (Request(url, headers={"Host": "not-local.invalid"}), 403)]:
                        try:
                            opener.open(request, timeout=5)
                        except HTTPError as error:
                            assert error.code == expected
                        else:
                            raise RuntimeError("Unexpected HTTP access")
                    (folder / "http.log").write_text("Loopback editor, CSP, route allowlist and host rejection passed\n")
                else:
                    env["STUDIO_URL"] = url
                    browser_env(env)
                    fixtures = folder / "fixtures"
                    command([sys.executable, "tests/fixtures.py", str(fixtures)], "fixtures", 60)
                    if name == "browser":
                        command(["node", "tests/browser.cjs", str(fixtures)], "browser", 240)
                        command([sys.executable, "tests/verify_export.py", str(fixtures)], "decoder", 120)
                        # Exercise the actual browser-exported ZIP with both virtual formats.
                        bundle = Bundle(fixtures / "batch.zip")
                        for preset in ("modern", "png-only"):
                            root = folder / preset
                            root.mkdir()
                            device = VirtualDevice(root, synthetic(preset))
                            device.transfer(bundle, device.plan(bundle)["approval"])
                    elif name == "campaign":
                        command(["node", "tests/campaign.cjs", str(fixtures)], "campaign", 240)
            finally:
                server.shutdown()
                thread.join(timeout=5)
    return results


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=MODES)
    parser.add_argument("--resume", type=Path, help="Explicit prior run directory")
    args = parser.parse_args(argv)
    fingerprint = source_digest()
    host = {"os": platform.system(), "release": platform.release(), "python": platform.python_version()}
    if args.resume:
        run = args.resume.resolve()
        try:
            report = json.loads((run / "report.json").read_text(encoding="utf-8"))
            if report["schema"] != 1 or report["mode"] != args.mode or report["source_sha256"] != fingerprint or report["host"] != host:
                raise ValueError("Resume rejected: source, mode or host platform differs")
        except (OSError, ValueError, KeyError) as error:
            parser.error(str(error))
    else:
        base = ROOT / "studio-runs"
        base.mkdir(exist_ok=True)
        run = Path(tempfile.mkdtemp(prefix=args.mode + "-", dir=base))
        report = {"schema": 1, "mode": args.mode, "source_sha256": fingerprint, "started_utc": timestamp(),
                  "host": host,
                  "evidence": "local host and synthetic device tests; not physical TV acceptance",
                  "reference_pack": "external 0.4 math/grammar suite not bundled; prior evidence preserved",
                  "physical_tv_verified": False, "stages": {}}
        write_report(run / "report.json", report)
    print("Evidence directory:", run, flush=True)
    minimum = 64 if args.mode == "smoke" else 200
    if shutil.disk_usage(run).free < minimum * MIB:
        print("Insufficient free disk for mode; no tests started.")
        return 2
    for name in MODES[args.mode]:
        previous = report["stages"].get(name, {})
        if previous.get("status") == "passed":
            try:
                prior_name = previous["directory"]
                if Path(prior_name).name != prior_name or not prior_name.startswith(name + "-"):
                    raise ValueError("Invalid prior stage")
                if manifest(run / prior_name) == previous["artifacts"]:
                    print("Reuse verified:", name, flush=True)
                    continue
            except (OSError, ValueError, KeyError):
                pass
        # Never reuse a partial stage. Keep evidence and start fresh.
        folder = Path(tempfile.mkdtemp(prefix=name + "-", dir=run))
        record = {"status": "running", "directory": folder.name, "started_utc": timestamp()}
        report["stages"][name] = record
        write_report(run / "report.json", report)
        print("Stage:", name, flush=True)
        start = time.monotonic()
        try:
            record["commands"] = []
            execute(name, folder, record["commands"])
            record["artifacts"] = manifest(folder)
            record["status"] = "passed"
        except KeyboardInterrupt:
            record["status"] = "interrupted"
        except Exception as error:
            record["status"] = "failed"
            record["error"] = str(error)
            print("Stage failed:", error, flush=True)
        if record["status"] != "passed":
            try:
                record["partial_artifacts"] = manifest(folder)
            except (OSError, ValueError):
                pass
        record["wall_seconds"] = round(time.monotonic()-start, 3)
        record["completed_utc"] = timestamp()
        write_report(run / "report.json", report)
        if record["status"] != "passed":
            print("Resume explicitly:", sys.executable, "verify_studio.py", args.mode, "--resume", run, flush=True)
            return 2
    report["completed_utc"] = timestamp()
    write_report(run / "report.json", report)
    print("All selected stages passed. TV acceptance remains unverified.", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
