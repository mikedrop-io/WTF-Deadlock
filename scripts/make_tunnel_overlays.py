"""Build the Map screen's base image and the clean tunnel overlays for its Underground view.

map_base.png: the minimap's walkable area filled slate with bright edge lines (buildings stay
transparent), pre-rendered so the app doesn't run an SVG filter on every zoom and pan.

The source PNGs are dark tunnel shapes with a soft glow around them; this keeps only the solid
shapes, recolors them, and writes app/ui/img/tunnels_<name>.png. Needs Pillow (pip install pillow).
Run after a map update:  python scripts/make_tunnel_overlays.py
"""

import io
import json
import urllib.request
from pathlib import Path

from PIL import Image, ImageChops, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "app" / "ui" / "img"
COLOR = (64, 214, 200)
SOLID_ALPHA = 228   # glow pixels are semi-transparent; tunnel bodies are near-opaque


BASE_FILL = (50, 59, 72, 255)
BASE_EDGE = (157, 180, 212, 255)
BASE_SCALE = 2     # render at 2x for crisp edges when zoomed in


def make_base(url):
    req = urllib.request.Request(url, headers={"User-Agent": "wtf-deadlock/0.1"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        src = Image.open(io.BytesIO(resp.read())).convert("RGBA")
    size = (src.width * BASE_SCALE, src.height * BASE_SCALE)
    area = src.getchannel("A").resize(size, Image.LANCZOS).point(lambda a: 255 if a >= 128 else 0)
    edge = ImageChops.subtract(area, area.filter(ImageFilter.MinFilter(5)))
    out = Image.new("RGBA", size, (0, 0, 0, 0))
    out.paste(Image.new("RGBA", size, BASE_FILL), mask=area)
    out.paste(Image.new("RGBA", size, BASE_EDGE), mask=edge)
    out.save(OUT / "map_base.png", optimize=True)
    print(f"wrote {(OUT / 'map_base.png').relative_to(ROOT)}")


def main():
    images = json.loads((ROOT / "data" / "raw" / "deadlock-api" / "map.json").read_text(encoding="utf-8"))["images"]
    OUT.mkdir(parents=True, exist_ok=True)
    make_base(images["minimap"])
    for key in ("mid_tunnels", "rat_tunnels"):
        req = urllib.request.Request(images[key], headers={"User-Agent": "wtf-deadlock/0.1"})
        with urllib.request.urlopen(req, timeout=60) as resp:
            src = Image.open(io.BytesIO(resp.read())).convert("RGBA")
        alpha = src.getchannel("A").point(lambda a: 255 if a >= SOLID_ALPHA else 0)
        if key == "mid_tunnels":
            # One large filled area: draw its outline plus a faint fill so it doesn't hide the map.
            edge = ImageChops.subtract(alpha.filter(ImageFilter.MaxFilter(5)), alpha.filter(ImageFilter.MinFilter(3)))
            alpha = ImageChops.lighter(alpha.point(lambda a: 60 if a else 0), edge)
        out = Image.new("RGBA", src.size, COLOR + (0,))
        out.putalpha(alpha)
        path = OUT / f"tunnels_{key.split('_')[0]}.png"
        out.save(path, optimize=True)
        print(f"wrote {path.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
