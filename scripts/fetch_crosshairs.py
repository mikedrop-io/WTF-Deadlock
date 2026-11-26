"""Download the community crosshair database from deadlockit.com for the Crosshairs screen.

Each crosshair's settings are read from the list pages, and its in-game import code ("DL.…", paste it
in Deadlock's crosshair settings) is built here from those settings.
Writes data/game/crosshairs.json.   Usage: python scripts/fetch_crosshairs.py   (about 3 minutes)
"""

import base64
import html
import json
import re
import struct
import sys
import time
import urllib.request
import zlib
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "game" / "crosshairs.json"
SITE = "https://www.deadlockit.com"
PAUSE_S = 0.6           # be gentle with a small community site
MAX_PAGES = 400

# The import code is a small key/value list, zstd-framed (stored, not compressed), with a CRC32.
# Keys are the game's setting ids; values are text. Format version as the game writes it today.
CODE_VERSION = 6731
FIELDS = [   # (setting id, name, kind, span class on the site)
    ("a2939bc602", "disableHeroReticles", "bool", None),
    ("c6f8f7fa06", "staticGap", "bool", "pipStatic"),
    ("ed9feaa606", "width", "num", "widthValue"),
    ("b4c4d6f30c", "height", "num", "heightValue"),
    ("cba4d1e907", "gap", "num", "gap"),
    ("e5dd99d204", "pipOpacity", "num", "pipOpacityValue"),
    ("f387a7b603", "lineBorder", "num", "lineBorderValue"),
    ("f7f1d4a005", "lineBorderGap", "num", "lineBorderGapValue"),
    ("d6c1ddbe0c", "lineBorderOpacity", "num", "lineBorderOpacityValue"),
    ("92c2c9f009", "dotSize", "num", "dotSizeValue"),
    ("d5e58779", "dotOpacity", "num", "dotOpacityValue"),
    ("9dbafaf70f", "dotBorder", "num", "dotBorderValue"),
    ("dce0a6d00f", "dotBorderGap", "num", "dotBorderGapValue"),
    ("d9b285a908", "dotBorderOpacity", "num", "dotBorderOpacityValue"),
    ("9cc1fd8601", "red", "num", "redValue"),
    ("8188809907", "green", "num", "greenValue"),
    ("b39af2e304", "blue", "num", "blueValue"),
    ("99a8d3f707", "redBorder", "num", "redBorderValue"),
    ("dbd0e0a103", "greenBorder", "num", "greenBorderValue"),
    ("eccf8be805", "blueBorder", "num", "blueBorderValue"),
]
CATEGORY = {"Normal": "normal", "Troll": "troll", "Streamer": "streamer"}


def varint(n):
    out = bytearray()
    while n >= 0x80:
        out.append(n & 0x7F | 0x80)
        n >>= 7
    out.append(n)
    return bytes(out)


def num_text(v):
    """Numbers as the game writes them: up to 4 decimals, no trailing zeros ("2", "0.7", "-11")."""
    v = round(float(v or 0), 4)
    return str(int(v)) if v == int(v) else repr(v)


def encode(values):
    payload = b""
    for key, name, kind, _ in FIELDS:
        text = ("false" if values.get(name) is False else "true") if kind == "bool" else num_text(values.get(name))
        k, v = bytes.fromhex(key), text.encode()
        entry = bytes([1, len(k)]) + k + bytes([2, len(v)]) + v
        payload += bytes([2, len(entry)]) + entry
    body = bytes([1, 2]) + varint(CODE_VERSION) + bytes([2]) + varint(len(payload)) + payload
    n = len(body)
    block = (n << 3) | 1   # last block, stored (uncompressed)
    frame = (b"\x28\xb5\x2f\xfd" + bytes([0xA0]) + struct.pack("<I", n)
             + bytes([block & 255, block >> 8 & 255, block >> 16 & 255]) + body)
    raw = bytes([1, 1]) + struct.pack("<I", zlib.crc32(body)) + frame
    return "DL." + base64.b64encode(raw).decode().replace("+", ".").replace("/", "_")


def get(path):
    req = urllib.request.Request(SITE + path, headers={"User-Agent": "wtf-deadlock/0.1 (personal app)"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return resp.read().decode("utf-8")


CARD = re.compile(r'<div class="crosshair-display-container">(.*?)<button class="preview-btn view-crosshair"', re.S)
SPAN = re.compile(r'<span class="(\w+)">([^<]*)</span>')
NAME = re.compile(r'<p class=["\']crosshair-name["\']>(.*?)<span>([^<]*)</span>', re.S)


def parse_page(text):
    out = []
    for card in CARD.findall(text):
        spans = dict(SPAN.findall(card))
        name = NAME.search(card)
        if not name or "url" not in spans:
            continue
        values = {"disableHeroReticles": True}
        for _, field, kind, span in FIELDS[1:]:
            raw = spans.get(span, "").strip()
            values[field] = raw == "true" if kind == "bool" else float(raw or 0)
        out.append({
            "name": html.unescape(name.group(1)).strip() or "Untitled",
            "category": CATEGORY.get(name.group(2).strip(), name.group(2).strip().lower()),
            "hero": html.unescape(spans.get("heroes", "")).strip() or None,
            "url": SITE + spans["url"],
            "values": values,
            "code": encode(values),
        })
    return out


def main():
    found, seen = [], set()
    for page in range(MAX_PAGES):
        rows = parse_page(get(f"/?page={page}"))
        if not rows:
            break
        for r in rows:
            # The same crosshair is often uploaded several times; the site lists newest first, keep that one.
            if r["category"] == "troll":   # joke crosshairs aren't useful in a match
                continue
            if r["url"] not in seen and (r["name"].lower(), r["code"]) not in seen:
                seen.update({r["url"], (r["name"].lower(), r["code"])})
                found.append(r)
        print(f"  page {page + 1}: {len(found)} crosshairs", end="\r")
        time.sleep(PAUSE_S)
    print()
    if not found:
        sys.exit("No crosshairs found; the site layout may have changed.")
    OUT.write_text(json.dumps({"source": SITE, "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                               "crosshairs": found}, indent=0, ensure_ascii=False), encoding="utf-8")
    cats = {c: sum(1 for r in found if r["category"] == c) for c in {r["category"] for r in found}}
    print(f"Wrote {OUT.relative_to(ROOT)}: {len(found)} crosshairs {cats}")


if __name__ == "__main__":
    main()
