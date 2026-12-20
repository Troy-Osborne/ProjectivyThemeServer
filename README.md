# Projectivy Studio — TV bootstrap

**0.3-bootstrap.2 — manual, local-only.** This is a new minimal implementation, not a reconstruction of the missing Icon Studio 0.2 source. It does not change the launcher, use ADB, install plugins, or assert that any backup is restorable.

## Run on TV (Termux)

First-time setup:

```sh
pkg install git python
git clone https://github.com/Troy-Osborne/ProjectivyThemeServer
cd ProjectivyThemeServer
bash run.sh
```

Later:

```sh
cd ~/ProjectivyThemeServer
bash run.sh
```

To allow reading exports from Downloads, explicitly run `termux-setup-storage` and grant the Android storage permission when asked. If the installed Android/Termux version does not expose Downloads, use `bash run.sh --exports /path/to/accessible/folder`. No storage permission is needed for the private vault.

Read-only environment check: `bash run.sh --check`.

## Current workflow

1. Use Projectivy's supported export interface to create an actual .plbackup in Downloads.
2. Choose **1** and capture that file. Label the first one "original".
3. Choose **2** and verify the vault; integrity is NOT restoration verification.
4. Choose **3** to create a uniquely named recovery copy in an accessible existing folder, preferably independent storage. Nothing is automatically imported.
5. Keep the matching .plbackup.json integrity receipt with the file; use **5** to verify the recovery copy without relying on a vault. You can also use `bash run.sh --verify-copy /path/to/recovery.plbackup`.
6. Choose **4** for the real-TV restore rehearsal guidance.

The vault lives outside the repository at ~/.projectivy-studio/vault. It is private to Termux and may be lost if Termux app data is cleared or Termux is removed. A copy on the same TV is not an independent backup. Keep an independent copy before experimenting.

All exports remain opaque. No original export or completed vault snapshot is overwritten by the program. Copies are limited to 128 MiB with a 32 MiB free-space reserve. A power-loss interruption may leave a recovery file without its receipt; do not count it as verified. Interrupted captures leave uncommitted staging directories that are excluded from the vault inventory. This is not power-loss-certified, and local filesystem permissions are not tamper-proof.

## Tests and evidence

```sh
python -m unittest -v test_studio
```

Tests use synthetic bytes and temporary directories. The supplied 17-test report and original test source are preserved in legacy/. The original module is missing, so the 17 tests cannot yet be independently rerun. The new test suite is separate.

## Next milestones

1. Real-TV export and manually supervised restore gate.
2. Versioned theme manifests with previews and compatibility checks.
3. Read-only plugin inventory, followed by reviewed plugin changes using supported installer workflows.
4. Durable change transactions and recovery journal, tested with interruption and explicit owner approval.
5. Remote-friendly companion after the physical restore gate.

No private exports, device identifiers, credentials, or proprietary Projectivy assets belong in this public repository.

## Studio 0.4 desktop editor

For batch animation, run `python serve_editor.py` (Windows: `py -3 serve_editor.py`)
and open `http://127.0.0.1:8765/` in a current desktop browser. Use **Load example
logos** for a synthetic collection or add your own PNG, JPEG or WebP originals.
The editor runs offline and keeps projects and icon exports separate from the
Termux backup workflow above.

See [the editor guide](docs/STUDIO.md), [verification results](docs/VERIFICATION.md)
and [the frozen evaluation protocol](docs/EXPERIMENT_PROTOCOL.md).

## Studio 0.5 — Windows-first, TV optional

**Windows: double-click `Projectivy_Studio.cmd`** from the extracted repository.
Python 3.9+ and a modern installed browser are the only editor requirements.
No Termux, Android Studio, Node.js, virtual machine, network connection, or
Projectivy installation is required to create, edit, preview, save or export
logos. On Linux/macOS run `python3 desktop.py`. The original
`py -3 serve_editor.py` / `python3 serve_editor.py` command still works.

Optional developer QA (not required to make themes):

```cmd
Projectivy_Studio.cmd smoke
Projectivy_Studio.cmd standard
Projectivy_Studio.cmd extended
```

Smoke uses only Python. Standard adds the eight renderer tests, Chromium
workflow, independent Pillow decode, and virtual APNG/PNG staging with its
actual media ZIP. Extended adds the frozen 0.4 research campaign. Install
Node.js, Playwright (library only, no extra browser), and Pillow separately
if you choose the full QA path. Missing requirements fail the corresponding
stage with a diagnostic; they never install software or block the editor.
Reports remain under ignored `studio-runs/`.

Device profiles and deployment planning are optional, separate tools. They
work offline with virtual or historical observations and cannot apply launcher
settings. See [device workflow and acceptance gates](docs/DEVICES.md) and
[0.5 verification evidence](docs/VERIFICATION_05.md).
