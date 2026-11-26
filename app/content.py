"""Lists you curate for every player (the creator directory), shipped in data/curated/ and updated online.

You edit them on the app's Manage creators page (only shown when running from source) and push the
files to GitHub. Every copy of the app downloads the newest version from CONTENT_BASE when it starts,
so players get your changes without reinstalling. Until the download works (offline, or no repo yet)
they get the copy that shipped inside the app, or the last one downloaded.
"""

import json
import os
import sys
import urllib.request
from datetime import datetime, timezone

from app import data

# Raw GitHub link to the data/curated/ folder, e.g.
# "https://raw.githubusercontent.com/<you>/<repo>/main/data/curated/".
# Empty until the project is on GitHub: players then just get the bundled copies.
CONTENT_BASE = ""


def is_dev():
    """Running from source (run.bat / python -m app.main), not the .exe players get."""
    return not getattr(sys, "frozen", False)


def bundled(name):
    return data.DATA / "curated" / name


def cached(name):
    return data.USER / "cache" / "content" / name


def _read(path, key):
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
        return doc if isinstance(doc, dict) and isinstance(doc.get(key), list) else None
    except (OSError, ValueError):
        return None


def load(name, key):
    """The newest copy on this PC: the project file when developing, else bundled or downloaded."""
    shipped = _read(bundled(name), key) or {"updated": None, key: []}
    if is_dev():
        return shipped
    down = _read(cached(name), key)
    return down if down and (down.get("updated") or "") > (shipped.get("updated") or "") else shipped


def refresh(name, key):
    """Download the published file. Returns it if it's newer than what this PC has, else None."""
    if not CONTENT_BASE or is_dev():
        return None
    req = urllib.request.Request(CONTENT_BASE + name, headers={"User-Agent": "wtf-deadlock/0.1"})
    with urllib.request.urlopen(req, timeout=10) as resp:
        doc = json.loads(resp.read(5_000_000))
    if not isinstance(doc, dict) or not isinstance(doc.get(key), list):
        return None
    if (doc.get("updated") or "") <= (load(name, key).get("updated") or ""):
        return None
    path = cached(name)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(doc), encoding="utf-8")
    os.replace(tmp, path)
    return doc


def save(name, key, items):
    """Write a curated list (developer only) with a new date, so players' apps download it."""
    doc = {"updated": datetime.now(timezone.utc).isoformat(timespec="seconds"), key: items}
    path = bundled(name)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(doc, indent=1, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, path)
    return doc
