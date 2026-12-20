"""Verify actual ZIP media with an independent PNG/APNG decoder (Pillow)."""
import hashlib
import io
import json
from pathlib import Path
import struct
import sys
import zipfile

from PIL import Image, features


def scanline_hash(rgba):
    stride = rgba.width * 4
    pixels = rgba.tobytes()
    return hashlib.sha256(b"".join(
        b"\0" + pixels[i:i + stride] for i in range(0, len(pixels), stride)
    )).hexdigest()


def check_export(folder):
    golden = json.loads((folder / "golden.json").read_text(encoding="utf-8"))
    with zipfile.ZipFile(folder / "batch.zip") as zip_file:
        assert zip_file.testzip() is None
        manifest = json.loads(zip_file.read("manifest.json"))
        expected = manifest["timing"]
        assert len(manifest["files"]) == 10
        assert len(zip_file.namelist()) == len(set(zip_file.namelist())) == 22
        assert all(not name.startswith("/") and ".." not in Path(name).parts for name in zip_file.namelist())
        assert all(entry.compress_type == zipfile.ZIP_STORED for entry in zip_file.infolist())
        def check_receipt(receipt):
            data = zip_file.read(receipt["path"])
            assert len(data) == receipt["bytes"]
            assert hashlib.sha256(data).hexdigest() == receipt["sha256"]
            return data
        recipe = json.loads(check_receipt(manifest["recipe"]))
        assert recipe["output"] == {"size": 256, "fps": 15, "seconds": 1.2}
        assert len(recipe["shared"]["layers"]) == 3 and len(recipe["overrides"]) == 1
        assert len(recipe["comparisons"]) == 1
        changes = 0
        all_frames = 0
        for record in manifest["files"]:
            apng = check_receipt(record["animation"])
            png = check_receipt(record["fallback"])
            assert apng.startswith(b"\x89PNG\r\n\x1a\n") and png.startswith(b"\x89PNG\r\n\x1a\n")
            offset = 8
            types = []
            while offset < len(apng):
                length, tag = struct.unpack_from(">I4s", apng, offset)
                types.append(tag)
                offset += length + 12
            assert offset == len(apng) and types.count(b"fcTL") == expected["frames"]
            assert types.count(b"fdAT") == expected["frames"] - 1
            static = Image.open(io.BytesIO(png))
            animation = Image.open(io.BytesIO(apng))
            assert static.format == animation.format == "PNG"
            assert static.n_frames == 1 and animation.n_frames == expected["frames"]
            assert animation.info.get("loop") == 0 and not animation.info.get("default_image")
            assert static.mode == animation.mode == "RGBA"
            assert static.size == animation.size == tuple(manifest["dimensions"])
            first = static.tobytes()
            first_alpha = static.getchannel("A").tobytes()
            assert min(first_alpha) == 0 and max(first_alpha) > 0
            assert first == animation.tobytes()
            frames_changed = 0
            for index in range(animation.n_frames):
                animation.seek(index)
                pixels = animation.tobytes()
                duration = 1000 * expected["delayNumerator"] / expected["delayDenominator"]
                assert abs(animation.info["duration"] - duration) < .001
                assert scanline_hash(animation) == record["frameScanlineSha256"][index]
                alpha = animation.getchannel("A").tobytes()
                assert all(a == b for a, b in zip(first_alpha, alpha) if a)
                frames_changed += pixels != first
                if golden["asset"] == record["asset"]:
                    sample = next((s for s in golden["samples"] if s["index"] == index), None)
                    if sample:
                        assert pixels == bytes(sample["raw"])
                all_frames += 1
            changes += frames_changed > 0
        assert changes == 10
    print(f"Pillow {features.version('pil')} independently decoded {all_frames} APNG frames and 10 PNG fallbacks")
    print("Signatures, ZIP and file digests, timings, repeat, alpha coverage, rest PNG and preview golden samples passed")
    print(f"Batch ZIP {(folder / 'batch.zip').stat().st_size:,} bytes")


if __name__ == "__main__":
    check_export(Path(sys.argv[1]))
