"""Measure sampled proportional set size for a command and its Linux descendants."""
import os
from pathlib import Path
import subprocess
import sys
import time


def tree(root):
    frontier = [root]
    seen = set()
    while frontier:
        pid = frontier.pop()
        if pid in seen:
            continue
        seen.add(pid)
        yield pid
        try:
            for task in Path(f"/proc/{pid}/task").iterdir():
                try:
                    frontier.extend(map(int, (task / "children").read_text().split()))
                except OSError:
                    pass
        except OSError:
            pass


def pss(pid):
    try:
        with open(f"/proc/{pid}/smaps_rollup", encoding="utf-8") as file:
            return next(int(row.split()[1]) for row in file if row.startswith("Pss:"))
    except (OSError, StopIteration):
        return 0


def main():
    if os.name != "posix" or not Path("/proc/self/smaps_rollup").exists():
        raise SystemExit("Linux procfs with smaps_rollup is required")
    command = subprocess.Popen(sys.argv[1:])
    peak = 0
    while command.poll() is None:
        peak = max(peak, sum(pss(pid) for pid in tree(command.pid)))
        time.sleep(.05)
    print(f"Sampled peak process-tree PSS ({sys.argv[1]} and children): {peak / 1024:.1f} MiB", flush=True)
    raise SystemExit(command.returncode)


if __name__ == "__main__":
    main()
