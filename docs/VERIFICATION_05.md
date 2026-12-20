# Studio 0.5 verification — 2026-12-20

Base: draft PR #1, commit 8022ccc8c5124537352b51c6a7986f4faab8e980.
The repository was materialized from byte-verified GitHub blobs after the
direct clone could not establish a trusted connection. The original
renderer, project format, vault implementation, frozen protocol and
0.4 verification report were retained. Only editor version text, browser
launch setup, and the legacy backup test's privilege-dependent symlink
creation handling changed in existing code/test files.

| Check | Result |
| --- | --- |
| Existing backup tests | 18 passed |
| New device/profile/transfer tests | 20 passed |
| New runner tests | 3 passed |
| Existing production JS engine tests | 8 passed |
| Python-only smoke runner | Passed |
| Loopback / HTTP security boundary | 200 editor, 404 unlisted/trespassing resource, 403 invalid Host, CSP checked |
| CLI profile and replay roundtrip, synthetic ZIP staging | Passed |
| Extended runner | Python, HTTP and engine passed; browser stage stopped at discovery |
| 0.4 full Chromium/Pillow workflow and research campaign rerun | Not run in this environment |
| Native Windows and Android/Termux permission handling | Not run |
| Physical TV playback and restoration | Not verified |

The Linux executor has Node 24.24.0, Python 3.12.16 and Pillow 13.0.0.
Its /usr/bin/chromium wrapper points to a missing binary and no Playwright
bundled browser is installed. The initial attempt failed launching it;
discovery now rejects the broken wrapper clearly without downloads.
Browser tests, independent decoder verification, staging actual editor
ZIP, and the campaign remain on the standard/extended path, but their
0.5 results are pending. Preserve the earlier 0.4 reported verification:
180 APNG frames, ten PNG fallbacks, and the tied prospective feature
test. No new efficacy or preference-ranking claim is made.

New tests use synthetic fixtures and mocked discovery/failure inputs.
They cover strict profiles, unknown fallback, provenance, replay,
read-only/explicit discovery, ZIP manifest/CRC/hash checks, plan-bound
approval, staging, simulated disk exhaustion, disconnect, permission and
corruption, cumulative simulated capacity, stale locks, Windows-style
Unicode/path spaces and permission error, and runner interruption,
artifact tamper and source mismatch. Windows filesystem probes are
portable tests plus mocked error cases, not native Windows results.

The existing 0.4 math/grammar reference pack is not in the repository;
its documented 24 + 13 results were preserved but not independently
repeated for 0.5. No launcher changes were made and no physical restore
is certified.

Reproduce:
- `python verify_studio.py smoke`
- `node --test tests/engine.test.mjs`
- `python verify_studio.py extended` with optional dependencies and an
  existing functional Chromium/Edge/Chrome installation.
- Review the per-stage report and logs in studio-runs/. These local
  records contain paths; do not upload unreviewed private outputs.
