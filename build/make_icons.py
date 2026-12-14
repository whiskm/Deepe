"""Значки Deepe из одной картинки: icon.png (512 px), tray.png (32 px) и icon.ico для Windows.

    python build/make_icons.py [картинка]       значки Дипи (по умолчанию из build/icon.png)
    python build/make_icons.py --ico-only       только .ico из готовых icon.png и icon-orb.png
"""
from io import BytesIO
from pathlib import Path
import struct
import sys

from PIL import Image, ImageOps

ICO_SIZES = (16, 20, 24, 32, 40, 48, 64, 96, 128, 256)


def _bmp_entry(image):
    """Размер до 128 px: 32-битный BMP (BITMAPINFOHEADER, строки снизу вверх, BGRA) и маска AND по прозрачности."""
    size = image.width
    pixels = image.load()
    header = struct.pack("<IiiHHIIiiII", 40, size, size * 2, 1, 32, 0, 0, 0, 0, 0, 0)
    color = bytearray()
    mask = bytearray()
    row_bytes = ((size + 31) // 32) * 4
    for y in range(size - 1, -1, -1):
        bits = bytearray(row_bytes)
        for x in range(size):
            r, g, b, a = pixels[x, y]
            color += bytes((b, g, r, a))
            if a == 0:
                bits[x // 8] |= 0x80 >> (x % 8)
        mask += bits
    return header + bytes(color) + bytes(mask)


def _png_entry(image):
    out = BytesIO()
    image.save(out, format="PNG", optimize=True)
    return out.getvalue()


def save_ico(artwork, path):
    """.ico для Windows: 16-128 px в BMP, 256 px в PNG, как у значков самой Windows.

    Pillow пишет все размеры в PNG. Малые PNG-размеры оболочка Windows читает не везде:
    кнопка Deepe на панели задач и значок exe выходили пустыми.
    """
    entries = []
    for n in ICO_SIZES:
        image = artwork.resize((n, n), Image.Resampling.LANCZOS).convert("RGBA")
        entries.append((n, _png_entry(image) if n >= 256 else _bmp_entry(image)))
    offset = 6 + 16 * len(entries)
    directory = struct.pack("<HHH", 0, 1, len(entries))
    for n, data in entries:
        side = 0 if n >= 256 else n
        directory += struct.pack("<BBBBHHII", side, side, 0, 0, 1, 32, len(data), offset)
        offset += len(data)
    Path(path).write_bytes(directory + b"".join(data for _, data in entries))


def make_icons(source):
    output = Path(__file__).resolve().parent
    with Image.open(source) as image:
        artwork = ImageOps.pad(image.convert("RGBA"), (512, 512), method=Image.Resampling.LANCZOS)

    artwork.save(output / "icon.png", optimize=True)
    tray = artwork.resize((32, 32), Image.Resampling.LANCZOS)
    tray.save(output / "tray.png", optimize=True)
    save_ico(artwork, output / "icon.ico")


def make_ico_only():
    output = Path(__file__).resolve().parent
    for name in ("icon", "icon-orb"):
        with Image.open(output / f"{name}.png") as image:
            save_ico(image.convert("RGBA"), output / f"{name}.ico")


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--ico-only":
        make_ico_only()
    else:
        make_icons(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).with_name("icon.png"))
