"""Original synthetic test assets, frozen for the browser and held-out campaign."""
import sys
from pathlib import Path

from PIL import Image, ImageDraw

FAMILIES = (
    ("offset-ellipses", (137, 98)),
    ("angled-slit", (73, 173)),
    ("stacked-tabs", (180, 82)),
    ("pinwheel", (116, 118)),
    ("split-arches", (89, 164)),
    ("broken-chevron", (149, 87)),
    ("trailing-dots", (168, 72)),
    ("crescent-notches", (121, 137)),
    ("skew-squares", (106, 112)),
    ("translucent-steps", (91, 181)),
)


def make_fixtures(folder):
    folder.mkdir(parents=True, exist_ok=True)
    for i, (name, (width, height)) in enumerate(FAMILIES):
        image = Image.new("RGBA", (width, height))
        draw = ImageDraw.Draw(image)
        c = (225 - i * 11, 50 + i * 18, 215 - i * 8, 255)
        d = (24 + i * 15, 220 - i * 7, 180, 148)
        w, h = width, height
        if i in (0, 4, 7):
            draw.ellipse((w // 12, h // 12, w * 3 // 4, h * 6 // 7), fill=c)
            draw.ellipse((w // 4, h // 4, w // 2, h // 2), fill=(0, 0, 0, 0))
            draw.ellipse((w * 4 // 5, h // 3, w - 2, h * 3 // 4), fill=d)
        elif i in (2, 6, 9):
            for row in range(3):
                draw.rounded_rectangle(
                    (6 + row * 8, 4 + row * h // 3, w - 8 - row * 4, (row + 1) * h // 3 - 1),
                    radius=5, fill=d if row == 1 else c,
                )
        else:
            draw.polygon(((w // 2, 2), (w - 4, h // 3), (w // 3, h - 8), (5, h // 2)), fill=c)
            draw.polygon(((w // 3, h // 4), (w // 2, h // 4), (w // 3, h // 2)), fill=(0, 0, 0, 0))
            draw.rectangle((w * 3 // 4, h * 3 // 4, w - 3, h - 5), fill=d)
        filename = folder / (name + ".png")
        if i == 6:
            image.convert("RGB").save(filename.with_suffix(".jpg"), quality=91)
        elif i == 8:
            image.save(filename.with_suffix(".webp"), lossless=True)
        else:
            image.save(filename)
    (folder / "external.svg").write_text(
        '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.invalid/x"/></svg>',
        encoding="utf-8",
    )
    (folder / "malformed.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"\0" * 32)


if __name__ == "__main__":
    make_fixtures(Path(sys.argv[1]))
