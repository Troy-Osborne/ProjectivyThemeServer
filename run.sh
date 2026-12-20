#!/usr/bin/env bash
set -eu
cd -- "$(dirname -- "$0")"
if ! command -v python >/dev/null 2>&1; then
    echo 'Python is required. In Termux: pkg install python'
    exit 1
fi
exec python studio.py "$@"
