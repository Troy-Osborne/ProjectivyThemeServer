# Studio 0.5: TV-optional device workflow

## Standalone creative workflow

On Windows, extract the source archive and double-click
`Projectivy_Studio.cmd` (or `py -3 desktop.py`). A loopback-only server opens
the browser at http://127.0.0.1:8765/. Use Add logos, or Load example logos,
edit, save the portable .pstudio project and export a media ZIP. Keep the
PNG/APNG files wherever you like. The TV, Termux, Node and Pillow are not
editor dependencies; no network requests are made by the editor. If a
browser doesn't open, enter the printed address yourself. Stop the server
with Ctrl+C or close its window. For a different port, run
`py -3 desktop.py --port 8766` (browser checkpoint storage is origin-specific).

## Portable capability profiles and planning (optional)

All commands below are native Windows CMD. On Linux/macOS substitute
`python3` for `py -3`. Choose a local folder for your exported ZIP and
profiles; paths containing spaces should be quoted. A profile is JSON with
schema 1, a nonidentifying label, observation timestamp, mode and complete
capability dictionary. Each capability contains value, status, provenance
and uncertainty; unknown/failed records have null values. Do not include
device identifiers, private launcher exports or personal details.

Create a synthetic profile (no device or network):

```cmd
py -3 device_cli.py virtual tv.json --preset png-only
py -3 device_cli.py inspect tv.json
py -3 device_cli.py plan "C:\path\to\batch.zip" tv.json --output plan.json
```

Presets: modern (APNG + PNG), png-only, no-storage, and unknown.
All assertions are synthetic and cannot establish genuine compatibility.
Planning checks known storage/access and raster bounds; unknown APNG
falls back to a PNG candidate unless PNG is reported unsupported. Unknown
PNG does not certify playback. Plan contains a digest over the bundle,
profile and exact selected media, plus explicit blockers. A plan is not a
permission grant.

To rehearse transfer to a **dedicated empty local directory**, first create
it (e.g. `mkdir simulator`), read the plan and then explicitly submit its
approval digest:

```cmd
py -3 device_cli.py stage "C:\path\to\batch.zip" tv.json simulator --approve APPROVAL_DIGEST
```

Only the selected files and receipt are copied to a new staged directory.
No original/export is overwritten; this is not a Projectivy installation
or mapping. Archive paths, stored size, SHA-256 receipts, PNG/APNG chunk
CRC and dimensions are checked; full pixel decoding remains part of
the independent browser/Pillow test. Each transaction is capped at 100 MiB,
requires 32 MiB free-space reserve, and the virtual device counts committed
and abandoned local files against its own bounded capacity. A simulator
lock prevents concurrent transfer. Failed simulated copy operations leave
no committed receipt. After a crash, inspect the ignored .incoming-* data
and .studio.lock; use a fresh dedicated directory or remove the stale lock
only after confirming no simulator process is running. Never rely on an
incomplete receipt or silently overwrite a previous operation.

## Historical and local Termux observations

Copy an **authorised, redacted** profile JSON to the desktop using your
preferred local transfer method. Import it as historical evidence:

```cmd
py -3 device_cli.py replay tv-observation.json replay.json --authorize-import
py -3 device_cli.py plan "C:\path\to\batch.zip" replay.json
```

Replay preserves the original observation classes, timestamp and
provenance; its operational mode is replay. Imported claims, including a
claim of hardware verification, are not authenticated and confer no
authority to change the device. Check discrepant/old observations against
a new capture; don't silently merge conflicting values.

On a device already running Termux, make a profile using **read-only**
local discovery only after authorising it:

```sh
python device_cli.py discover tv-observation.json --authorize-local-read
# Optional accessible directory and owner-reported installed Projectivy version:
python device_cli.py discover tv-observation-2.json --authorize-local-read --folder ~/storage/downloads --projectivy-version 4.74
```

Discovery attempts allowlisted read-only Android OS version and display
size commands, Termux version environment value, and selected directory
free space. Some Android devices deny these operations and values stay
unknown. The supplied Projectivy version is owner-reported, not confirmed
by reading private data. It does not assume access to launcher settings,
supported codecs, installation privileges, theme import formats or
write access. Both output files can be moved manually to Windows without
a live connection. No device communication, root, ADB, remote scan or
automatic upload is implemented.

## QA and recovery

`Projectivy_Studio.cmd smoke`: Python backup/device/runner tests plus
loopback, route allowlist and security header checks.

`Projectivy_Studio.cmd standard`: smoke + Node engine tests + existing
10-logo browser workflow and Pillow decoder + simulated local staging of
the produced ZIP. Run `npm install --no-save playwright` and
`py -3 -m pip install Pillow` only if you explicitly want optional full
QA; the launcher does not install them. Use the installed browser;
set CHROMIUM to the complete executable path if automatic detection
fails. Firefox can run the editor but automation currently uses Chromium.

`Projectivy_Studio.cmd extended`: standard + the frozen recipe/feature
campaign. The earlier independent reference math/grammar pack is external
to this repository; its prior results are preserved, not rerun by this
launcher. `py -3 verify_studio.py smoke` also works directly; use
`standard` or `extended` as needed.

Each stage writes logs, wall time, artifact hashes/bytes and sampled
process-tree memory when available (optional psutil or Linux procfs
PSS). Host free disk changes are sampled and may include other processes.
Missing memory is null rather than zero. Browser mode requires 200 MiB
free disk at start (smoke 64 MiB), commands have timeouts and log/disk
limits, execution is serial, and evidence is never auto-deleted.
To resume on the same host using identical source and mode:

```cmd
Projectivy_Studio.cmd resume standard "studio-runs\standard-EXAMPLE"
```

Completed artifacts are rehashed before reuse. Failed/interrupted stages
are started afresh in a new stage directory; existing evidence remains.
The report marks no physical TV verification. Windows actual native test
execution, Android permission behaviour and television playback remain
separate acceptance obligations.

## Physical acceptance and restore gate

This sprint intentionally does not implement applying settings or plugins,
nor pretend that the portable media ZIP is a supported Projectivy theme.
Use the existing manual export/vault/independent recovery copy workflow
and supervised restore rehearsal from STUDIO.md, including one
nonessential icon, before any real launcher modification. Integrity check
is not restoration verification. No automatic application is permitted.
