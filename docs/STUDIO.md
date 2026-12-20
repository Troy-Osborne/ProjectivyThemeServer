# Projectivy Studio 0.4

Run `py -3 serve_editor.py` on Windows or `python3 serve_editor.py` on Linux/macOS, then open `http://127.0.0.1:8765/`. Python 3.9+ serves the editor. The browser needs Canvas, Web Crypto, IndexedDB for checkpoints, and compression streams for PNG input and export. Runtime installation needs no pip packages, npm packages, Internet connection or external services. Use a current Edge, Chrome or Firefox and start with Draft on low-memory computers. Chromium on Linux is the verified configuration.

The server serves only named static resources on IPv4 loopback. It validates the Host header, applies a restrictive content security policy, and has no upload endpoint. There is no LAN mode. Use `--port` if the default port is occupied. Browser checkpoint storage belongs to the exact origin, including the port.

## Edit and export

1. Click **Add logos** or **Load example logos**. The latter creates ten original synthetic logos with mixed aspect ratios, translucent pixels, holes and disconnected marks. Save this collection as a starter project or make variants with the manual recipes.
2. **Select all** includes every logo in playback and export. Click a tile to inspect it. Use **Grid view → Originals** to see source thumbnails and the inspector to compare fitted originals and output at the same scale.
3. Use **Shared** to edit the collection recipe. **Individual** initially inherits the shared recipe. Its first edit creates a full recipe override for that logo. **Reset override** restores shared inheritance. Undo and redo include imports, recipe edits, comparisons and render settings during the current session.
4. Add, remove, enable and reorder effects in the stack. Parallel layers share the full timeline and blend in stack order. Sequential mode divides the timeline into equal segments for enabled layers in order. Start, peak and end describe normalized local time from 0 to 1. The gain rises from zero at start to its peak and returns to zero at end. Field, envelope and easing define where and when the effect appears.
5. Play, replay or scrub. **TV focus simulation** uses the arrow keys or on-screen arrows. Changing focus plays the inspected logo once and returns it to the original first frame. **Static preview** shows the fallback without changing encoded output. **Match export** makes the inspector use the export raster and frame grid; the grid keeps its smaller raster. Background controls affect preview only.
6. Save the editable `.pstudio` file. **Save recipe JSON** and **Open recipe JSON** also work with the current shared or individual recipe. Opening a batch ZIP's `recipe.json` selects its shared recipe; reopen the full project to recover all asset overrides.
7. **Export selected** downloads a ZIP with APNG, first-frame PNG fallbacks, editable batch recipes and verified manifest. The chosen FPS and nearest integer frame count specify time explicitly. The APNG loops indefinitely. Preview focus behavior is a simulation and can differ from playback rules on a device.

## Project and media contracts

A version 1 project starts with ASCII `PROJECTIVY-STUDIO/1\n`, a four-byte big-endian JSON length, UTF-8 JSON metadata and the original image byte ranges in manifest order. Each asset has source dimensions, codec, byte length and SHA-256. Opening verifies each asset's decoded format and dimensions and its original hash before replacing the current project. Corrupt opens leave the current project available. Project files and backup files can contain private information and belong on the user's own storage.

A recipe consists of a schema version, ordered layers, parallel or sequential composition and palette roles. Each layer has an audited effect mapping, interior or exterior target, normalized field, envelope, easing, bounded numeric parameters, and an enabled flag. The grammar is a fixed-depth record format with a maximum of six layers. Feature expressions separately accept up to 15 nodes and four levels. The safe ratio is `a / (a + b)` when the denominator is at least .02, with a missing result otherwise. No part of either grammar executes supplied code or fetches remote content.

Colour blending between layer pigments uses linear-light sRGB. Canvas decodes and resamples original images into an sRGB straight RGBA working raster, including browser colour-profile and interpolation behavior. The browser may quantize when storing translucent pixels internally. Preview measurements therefore compare alpha and premultiplied RGB. Reproducibility applies to one decoded raster. Cross-browser and cross-colour-profile resampler equivalence has not been demonstrated.

The renderer uses a centered proportional fit inside 81% of the square. Geometric fields use the occupied bounds; edge, outline, glow and bevel use an approximate signed chamfer distance to the 0.5 alpha boundary. Exterior layers can add colour and alpha only at pixels with zero original coverage, including hollow regions near a boundary. Interior layers preserve every nonzero logo alpha byte. A brand protection swatch preserves matching original RGB within four encoded levels per channel. At time zero and one, the frame matches the original fitted raster. Transforms that move or morph logo coverage are excluded. A discrete component or hole count would only describe the tested raster.

## Explore alternatives

Palette comparison shows HSL and OKLCH constructions for analogous, complementary, split-complementary, triadic and monochromatic relationships. OKLCH reduces chroma explicitly until colours fit sRGB. Swatch contrast ratios reference the selected preview background as a review aid. The pair of ratios measures palette swatches, while fitted logo colours, layer gain and transparency affect actual legibility. Dominant colours come from alpha-weighted RGB bins with linear-light means. Aspect, density, opacity, perceived lightness and mask availability include uncertainty for missing, faint or opaque evidence.

Suggestions use a fixed seed and a budget of 12, 18 or 24 recipes for the inspected logo. They sample field, envelope, mapping, palette role and composition under the core-alpha contract. The preview uses a 64-pixel raster and five times. The JSON sampling receipt records structural and sampled-render SHA-256, elapsed sample time, changed/exterior coverage, channel delta, raw sample bytes and collision witnesses. Sample equality does not establish function equality. Admissible suggestions with distinct sampled output are shown first, interleaved by mechanism. The user chooses what to preview or apply. Comparisons save the realized recipe and context with the project. No preference labels or trained ranking are available.

## Resources and recovery

| Preset | Square | FPS | Requested duration |
|---|---:|---:|---:|
| Draft | 128 px | 10 | 1 s |
| Standard | 256 px | 15 | 1 s |
| Detail | 384 px | 20 | 1 s |

Custom limits are 64–384 px, 6–24 fps, .5–2 seconds, 24 assets, 8 MiB per original and 48 MiB retained original data, including session undo history. Import permits up to 12 million pixels and an 8192-pixel side. PNG scanlines and compressed colour profiles are checked before decoding; compressed text metadata is excluded from the decode view and kept in the untouched original. SVG and animated input images are rejected. Project import uses a bounded byte-layout container with no archive paths or decompression. The ZIP writer accepts internal paths only, uses store mode, and applies a conservative 100 MiB output envelope. It processes one selected logo and one raw frame at a time, retaining compressed bytes for packaging. The app runs one foreground job at a time, with a separate serial preview cache. Cancellation stops at a yielding step and discards the pending output.

A portable save also writes an IndexedDB checkpoint. The current checkpoint and previous checkpoint rotate in a single transaction. Reopen either explicitly. Reloading starts a fresh session until a project is reopened. If storage quota or browser settings block a checkpoint, the portable download is still available. Concurrent tabs serialize checkpoint transactions; the last save is current. Browser data clearing removes checkpoints. Keep portable files for independent recovery.

## Compatibility and supervised TV check

| Environment or format | Status |
|---|---|
| Chromium 156 on Linux | Verified through the local workflow, DPAD simulation and export |
| Windows Edge/Chrome, Firefox, macOS | Startup commands and web API contract documented. Native environment checks pending |
| Termux bootstrap | Existing 18 tests and `bash run.sh --check` passed under Linux. Actual Android/Termux verification pending |
| Static PNG, JPEG, WebP input | Tested in Chromium; malformed files and SVG rejected |
| APNG and static PNG output | Signature, playback metadata and independent Pillow decode verified |
| GIF and animated WebP output | Codec probes only. No editor encoder option |
| Projectivy 4.70+ and 4.74 | Official notes describe animated icon support and a 4.74 fix. Installed version and TV behavior are unverified |

Before **any** theme application, supervise a real-TV backup and restore rehearsal using the existing vault workflow and an independently stored, verified offline copy. Use one nonessential icon once the restore gate has passed.

1. Record the installed Projectivy version and chosen icon.
2. Use only the supported file picker to try the standalone extracted APNG. If unsupported, try the PNG fallback. The media ZIP is an editor export and has no automatic Projectivy mapping.
3. Observe visibility at rest, focus entry and exit, replay, neighboring navigation and motion.
4. Reboot and check what persists. Restore the original icon and verify the launcher state. Use the rehearsed backup recovery path if needed.

The editor requires no launcher private data, package changes, ADB, root or accessibility services. APKs, `.pltheme` interoperability and reactive wallpaper providers are outside this sprint.

[Projectivy 4.70 notes](https://github.com/spocky/miproja1/releases/tag/4.70) · [Projectivy 4.74 notes](https://github.com/spocky/miproja1/releases/tag/4.74)
