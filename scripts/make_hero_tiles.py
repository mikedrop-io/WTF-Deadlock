"""Build local art for the hero select tiles: cropped backdrop, portrait and name logo per hero.

The game's hero backgrounds are 4096x2312 mostly-transparent images (~1.5 MB each), so this crops
each to its painted area and shrinks it, and saves the portrait card and name logo next to it in
app/ui/img/heroes/. Needs Pillow. Run after new heroes are added:  python scripts/make_hero_tiles.py
"""

import io
import json
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "app" / "ui" / "img" / "heroes"
BG_WIDTH = 720


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "wtf-deadlock/0.1"})
    with urllib.request.urlopen(req, timeout=120) as resp:
        return resp.read()


def build(hero):
    name, img = hero["class_name"], hero["images"]
    bg = Image.open(io.BytesIO(get(img["background_image_webp"]))).convert("RGBA")
    bg = bg.crop(bg.getchannel("A").point(lambda a: 255 if a > 24 else 0).getbbox())
    bg.thumbnail((BG_WIDTH, BG_WIDTH))
    bg.save(OUT / f"{name}_bg.webp", quality=82, method=6)
    (OUT / f"{name}_card.webp").write_bytes(get(img["icon_hero_card_webp"]))
    (OUT / f"{name}_name.svg").write_bytes(get(img["name_image"]))
    return hero["name"]


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    heroes = [h for h in json.loads((ROOT / "data" / "raw" / "deadlock-api" / "heroes.json").read_text(encoding="utf-8"))
              if h.get("player_selectable") and not h.get("disabled")]
    with ThreadPoolExecutor(6) as pool:
        for name in pool.map(build, heroes):
            print("ok", name)
    total = sum(f.stat().st_size for f in OUT.iterdir())
    print(f"{len(heroes)} heroes, {total / 1e6:.1f} MB in {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
