from pathlib import Path
import sys

from PIL import Image, ImageOps


def make_icons(source):
    output = Path(__file__).resolve().parent
    with Image.open(source) as image:
        artwork = ImageOps.pad(image.convert("RGBA"), (512, 512), method=Image.Resampling.LANCZOS)

    artwork.save(output / "icon.png", optimize=True)
    tray = artwork.resize((32, 32), Image.Resampling.LANCZOS)
    tray.save(output / "tray.png", optimize=True)
    sizes = [(n, n) for n in (16, 20, 24, 32, 40, 48, 64, 96, 128, 256)]
    artwork.save(output / "icon.ico", sizes=sizes)


if __name__ == "__main__":
    make_icons(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).with_name("icon.png"))
