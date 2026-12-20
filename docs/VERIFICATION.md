# Verification and limitations

## Reproduce

Run the editor in a separate terminal. The Node browser tests require Playwright and Chromium. Set `CHROMIUM` if Chromium is installed somewhere other than `/usr/bin/chromium`. The Python fixture and independent decode tests require Pillow with WebP support. The browser itself uses no verification libraries at runtime.

```sh
python -m unittest -v test_studio
bash run.sh --check
node --test tests/engine.test.mjs
python tests/fixtures.py /tmp/studio-qa
node tests/browser.cjs /tmp/studio-qa
python tests/verify_export.py /tmp/studio-qa
node tests/campaign.cjs /tmp/studio-qa
```

For Linux process-tree proportional set size, replace the browser command with `python tests/peak.py node tests/browser.cjs /tmp/studio-qa`. This samples host process memory and includes the browser, test runner, screenshots and golden-vector serialization. It does not measure Windows or the TV.

## Repository and attached pack

GitHub had one branch, `main` at `b87701a5bc38ebe4a592168b95ef50b757da3424`, and no open PRs at the start. The checkout was materialized from GitHub's byte-verified tree while shell proxy access was blocked. Native HTTPS fetch later verified the same revision. The vault sources, launcher script, legacy evidence, baseline test report and tests retain their original blobs. All 18 bootstrap tests passed. The historical 17-test v0.2 suite still references a missing module, as already documented in the bootstrap README. This remains unresolved. No baseline test expectation changed.

The independent pack's checksums passed before rerunning it in scratch. Run `python -m unittest -v` and `python campaign.py` under its `math_lab` directory, and `python -m unittest -v test_grammar` and `python grammar_campaign.py` at the pack root. The 24 mathematical tests and 13 grammar tests passed. Both regenerated campaign reports and the grammar summary differed only in elapsed-time fields. The suite covered 56 reference evaluations and 40 grammar structures, with all 40 distinguishable in both sampled groups and 13 derived-feature alias groups splitting on the transfer group. The cited Pareto policy matched the fixed policy at 24/24, and sampled endpoint equality admitted an invisible reveal. The RGB previews and binary masks in these experiments cannot establish transparent APNG correctness, antialiased logo preservation or device compatibility. SWI-Prolog was unavailable. The unverified Prolog file remains in the independent pack.

The production engine uses the research contracts as vectors for pulse closure, independent visible-rest checks, field order, composition boundaries and immutable coverage. It does not claim byte equivalence to the research RGB render. Its signed chamfer approximation and native resampling differ from the reference exact-site distance and opaque RGB compositing.

## Production campaign

See the [frozen protocol](EXPERIMENT_PROTOCOL.md). The first protocol commit froze the assets, thresholds and policies before this run. A summary-serialization correction was made before the run, with no change to those inputs.

All three policies used 144 five-sample comparisons and attempted 144 three-frame APNG encodes plus PNG fallbacks. The measured 9,474,048 decoded scanline bytes per policy include the fallbacks. Encoded bytes below exclude ZIP and receipt overhead. The mean summarizes the maximum changed and exterior fraction of each slot across the five preview times.

| Policy | Admissible | Distinct corpus signatures | Within-logo collisions | Mean changed | Mean exterior | Encoded media bytes |
|---|---:|---:|---:|---:|---:|---:|
| Static | 132 / 144 | 1 | 132 | 0% | 0% | 585,024 |
| Authored | 132 / 144 | 12 | 16 | 13.27% | 0.95% | 638,746 |
| Generated | 132 / 144 | 12 | 14 | 16.65% | 1.48% | 685,633 |

Each policy rejected the 12 slots for the deliberately empty logo. There were no rest or immutable-core-alpha failures. The fine outline task chose the same aspect-presence stump from both feature sets, with 6/6 positive calibration examples and 11/12 held-out results (10 TP, 1 TN, 1 FP, no FN). The low-alpha mark was the false positive and the empty raster had missing observations. Of 55 generated expressions, five were constant on calibration and nine sampled alias groups all split on the holdout. The all-positive calibration set makes the predictive comparison non-discriminating. There is no demonstrated gain, negative-transfer estimate, artistic preference score or prospective basis for ranking. The campaign writes detailed per-recipe witnesses and feature counterexamples to `experiment.json`.

Sample/encode wall time in one Chromium run was roughly 140/1922 ms (static), 199/1550 ms (authored) and 176/1366 ms (generated), including scheduling and validation in a fixed run order. These measurements are useful for scope and are sensitive to browser warm-up and system load. The apparent encode timing order does not establish efficiency.

## Browser and decoder checks

The 10-logo browser test covers PNG/JPEG/WebP, original file hashes, shared composition, timing and colour, individual override and reset, JSON recipe round-trip, undo and redo, project reopen, previous-checkpoint recovery, corrupt project isolation, keyboard/focus simulation, cancellation and a 390 px layout check. Pillow independently verifies 180 decoded APNG frames across the batch, 10 PNG fallbacks, signatures, ZIP integrity and file hashes, repeat, frame delays, transparent alpha and exact first-frame fallback fidelity. Four inspector samples match the independently decoded raw frame bytes exactly. Canvas readback reported zero alpha error and at most one byte of premultiplied RGB error.

The browser encoding uses full-canvas RGBA8, zlib streams, filter zero and APNG source replacement. This avoids frame-specific crop/disposal ambiguity and permits a runtime verification pass over CRCs, sequence, dimensions, duration, loop and inflated scanline digests. Trade-offs include larger files for noisy art, full-canvas frame work and the browser's native resampling/colour conversion. ZIP store avoids redundant recompression and keeps the archive writer small. The source format and actual encoded signatures are checked.

Pillow 13.0.0 encoded two-frame GIF and lossless animated WebP probes with 100 and 150 ms durations and infinite repeat. GIF turned partial alpha into full opacity in the sample. WebP preserved partial alpha in Pillow, while the installed FFmpeg WebP decoder rejected the animated file. A browser encoder and broader interoperability pass are follow-up work. No alternative codec is selectable in the editor.

The latest measured browser run completed the workflow in 13.4 s and peaked at 385.5 MiB process-tree PSS. The 256 px, 15 fps batch with a 1.2 s timeline was 1,387,057 bytes. Browser and test process startup, a 10-logo export, capture and golden samples are included in that memory reading. The app's raw RGBA estimate (256 KiB per 256 px frame) describes one uncompressed raster.

A separate smoke run imported and encoded Debian, Chromium and Xfce PNG icons already present on the Linux machine. Their source files and generated outputs are absent from the repository. Chromium's ImageDecoder independently decoded both research codec probes at 100 and 150 ms with infinite repeat, confirming GIF alpha 255/255 versus WebP alpha 100/200. The FFmpeg animated WebP failure remains an interoperability limitation.
