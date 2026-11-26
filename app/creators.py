"""Deadlock content creators: the directory you curate, the ones each player follows, and their newest
videos with the builds those videos use.

No accounts or keys: a channel link is turned into its channel ID from the public channel page, new
videos come from YouTube's public feed for that channel, and build IDs are read from each video's
title and description, then looked up in the Deadlock API (like the Import build box). When a video
names no build ID but the creator's Steam account is known, their newest build for the hero in the
title is used instead.

Your directory: data/curated/creators.json (see content.py). Each player's follows and watched
videos: creators.json in the user folder. Downloaded feeds and builds: cache/creators/.
"""

import html
import json
import os
import re
import threading
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor

from app import buildconv, content, data

DIRECTORY = "creators.json"   # in data/curated/
MINE = data.USER / "creators.json"
CACHE = data.USER / "cache" / "creators"
LOCK = threading.Lock()
FEED_TTL = 30 * 60        # check a channel for new videos at most every 30 minutes
BUILD_TTL = 6 * 3600      # authors edit builds; look them up again after 6 hours
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) wtf-deadlock/0.1", "Accept-Language": "en"}
NS = {"a": "http://www.w3.org/2005/Atom", "yt": "http://www.youtube.com/xml/schemas/2015",
      "media": "http://search.yahoo.com/mrss/"}

# "Build ID: 512345", "BuildID: 512345", "build code - 512345", "In-game build 512345", "Hero build #512345" ...
BUILD_RE = re.compile(r"\bbuild(?:\s*(?:id|code))?\b[^\d\n]{0,25}?(\d{4,8})\b", re.I)
CHANNEL_ID_RE = re.compile(r"\b(UC[\w-]{22})\b")


def _get(url, timeout=15, limit=3_000_000):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout) as resp:
        return resp.read(limit)


def _cached(name, ttl, fetch, force=False):
    """A small file cache: reuse a fresh copy, else fetch; on failure fall back to any old copy."""
    path = CACHE / name
    if not force and path.exists() and time.time() - path.stat().st_mtime < ttl:
        return json.loads(path.read_text(encoding="utf-8"))
    try:
        value = fetch()
    except Exception:
        if path.exists():
            return json.loads(path.read_text(encoding="utf-8"))
        raise
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value), encoding="utf-8")
    os.replace(tmp, path)
    return value


# ---------- channels ----------

def resolve(text):
    """A channel link, @handle or channel ID -> {channel_id, name, handle, avatar}, from public pages."""
    text = text.strip()
    if not text:
        raise ValueError("Paste a YouTube channel link.")
    m = CHANNEL_ID_RE.search(text)
    if m and ("/channel/" in text or text == m.group(1)):
        page = f"https://www.youtube.com/channel/{m.group(1)}"
    elif text.startswith("@"):
        page = "https://www.youtube.com/" + urllib.parse.quote(text)
    else:
        url = urllib.parse.urlparse(text if "://" in text else "https://" + text)
        host = url.netloc.lower().removeprefix("www.").removeprefix("m.")
        if host not in ("youtube.com", "youtu.be") or not url.path.strip("/"):
            raise ValueError("That doesn't look like a YouTube channel link (for example youtube.com/@name).")
        page = "https://www.youtube.com" + url.path
    page_html = _get(page).decode("utf-8", "replace")

    def meta(pattern):
        found = re.search(pattern, page_html)
        return found and found.group(1)
    channel_id = meta(r'<meta itemprop="identifier" content="(UC[\w-]{22})"') or meta(r'channel/(UC[\w-]{22})"')
    if not channel_id:
        raise ValueError("Couldn't find that channel on YouTube.")
    handle = meta(r'"canonicalBaseUrl":"/(@[^"]+)"')
    return {
        "channel_id": channel_id,
        "name": html.unescape(meta(r'<meta property="og:title" content="([^"]*)"') or handle or channel_id),
        "handle": handle,
        "avatar": meta(r'<meta property="og:image" content="([^"]*)"'),
    }


def _parse_feed(xml):
    root = ET.fromstring(xml)
    out = []
    for e in root.findall("a:entry", NS):
        group = e.find("media:group", NS)
        thumb = group.find("media:thumbnail", NS) if group is not None else None
        video_id = e.findtext("yt:videoId", "", NS)
        out.append({
            "video_id": video_id,
            "title": e.findtext("a:title", "", NS),
            "published": e.findtext("a:published", None, NS),
            "description": group.findtext("media:description", "", NS) if group is not None else "",
            "thumbnail": thumb.get("url") if thumb is not None else None,
            "url": f"https://www.youtube.com/watch?v={video_id}",
        })
    return out


def videos(channel_id, force=False):
    """A channel's newest videos (YouTube's public feed lists about 15)."""
    url = "https://www.youtube.com/feeds/videos.xml?channel_id=" + urllib.parse.quote(channel_id)
    return _cached(f"feed_{channel_id}.json", FEED_TTL, lambda: _parse_feed(_get(url)), force)


# ---------- builds ----------

def _heroes():
    return {hid: name for hid, name in buildconv._names()[1].items() if name}


def heroes_named(text):
    """Hero IDs whose names appear in a title, longest names first ("Lady Geist" before "Geist")."""
    low = text.lower()
    return [hid for hid, name in sorted(_heroes().items(), key=lambda x: -len(x[1]))
            if re.search(r"(?<!\w)" + re.escape(name.lower()) + r"(?!\w)", low)]


def build_ids(text):
    years = {str(y) for y in range(2020, 2036)}
    return list(dict.fromkeys(i for i in BUILD_RE.findall(text) if i not in years))[:3]


def _rows(build_id):
    return _cached(f"build_{build_id}.json", BUILD_TTL, lambda: buildconv.fetch_rows(build_id))


def _author_rows(account_id):
    url = f"https://api.deadlock-api.com/v1/builds?only_latest=true&limit=100&author_id={int(account_id)}"
    return _cached(f"author_{account_id}.json", BUILD_TTL, lambda: json.loads(_get(url, timeout=30, limit=20_000_000)))


def _pick(rows, hero_ids, creator):
    """Build IDs are only unique per hero: prefer the hero in the title, then the creator's own build
    (their Steam account, or their name in the build's name)."""
    rows = [r for r in rows if r["hero_build"]["hero_id"] in _heroes()]
    account_id, name = creator.get("steam_account_id"), (creator.get("name") or "").lower()
    for test in (lambda r: r["hero_build"]["hero_id"] in hero_ids,
                 lambda r: account_id and r["hero_build"].get("author_account_id") == int(account_id),
                 lambda r: len(name) >= 3 and name in (r["hero_build"].get("name") or "").lower(),
                 lambda r: True):
        match = [r for r in rows if test(r)]
        if match:
            return max(match, key=lambda r: r.get("num_favorites") or 0)
    return None


def _convert(row, creator, video, guessed):
    return buildconv.convert(row, author=creator["name"], kind="creator", guessed=guessed,
                             video_id=video["video_id"], channel_id=creator["channel_id"])


def builds_for(video, creator):
    """The builds a video uses: IDs it names, else the creator's newest build for the hero in the title."""
    text = f"{video['title']}\n{video['description']}"
    hero_ids = heroes_named(video["title"]) or heroes_named(video["description"][:300])
    out = []
    for bid in build_ids(text):
        try:
            row = _pick(_rows(bid), hero_ids, creator)
        except Exception:
            row = None
        if row:
            out.append(_convert(row, creator, video, False))
    if not out and hero_ids and creator.get("steam_account_id"):
        try:
            mine = [r for r in _author_rows(creator["steam_account_id"]) if r["hero_build"]["hero_id"] == hero_ids[0]]
        except Exception:
            mine = []
        if mine:
            newest = max(mine, key=lambda r: r["hero_build"].get("last_updated_timestamp") or 0)
            out.append(_convert(newest, creator, video, True))
    return out


def is_deadlock(video, has_builds):
    text = f"{video['title']}\n{video['description']}".lower()
    return has_builds or "deadlock" in text or bool(heroes_named(video["title"]))


# ---------- the player's follows ----------

def directory():
    return content.load(DIRECTORY, "creators")


def _mine():
    try:
        doc = json.loads(MINE.read_text(encoding="utf-8"))
        return {"follows": doc.get("follows", []), "watched": doc.get("watched", [])}
    except (OSError, ValueError, AttributeError):
        return {"follows": [], "watched": []}


def _save_mine(doc):
    MINE.parent.mkdir(parents=True, exist_ok=True)
    tmp = MINE.with_suffix(".tmp")
    tmp.write_text(json.dumps(doc, indent=1, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, MINE)


def follows():
    """Followed creators, with the directory's details (name, picture, Steam account) kept current."""
    listed = {c["channel_id"]: c for c in directory()["creators"]}
    return [{**f, **listed.get(f["channel_id"], {})} for f in _mine()["follows"]]


def state():
    mine = _mine()
    return {"directory": directory()["creators"], "follows": follows(), "watched": mine["watched"]}


def set_follows(channel_ids):
    """Follow exactly these directory creators (the picker's Done); creators added by link stay."""
    with LOCK:
        mine = _mine()
        listed = {c["channel_id"]: c for c in directory()["creators"]}
        keep = [f for f in mine["follows"] if f["channel_id"] not in listed]
        mine["follows"] = keep + [{"channel_id": cid} for cid in dict.fromkeys(channel_ids) if cid in listed]
        _save_mine(mine)
    return state()


def follow_link(text):
    """Follow a creator who isn't in the directory, by their channel link."""
    channel = resolve(text)
    with LOCK:
        mine = _mine()
        mine["follows"] = [f for f in mine["follows"] if f["channel_id"] != channel["channel_id"]] + [channel]
        _save_mine(mine)
    return {**state(), "added": channel["name"]}


def unfollow(channel_id):
    with LOCK:
        mine = _mine()
        mine["follows"] = [f for f in mine["follows"] if f["channel_id"] != channel_id]
        _save_mine(mine)
    return state()


def set_watched(video_id, on=True):
    with LOCK:
        mine = _mine()
        watched = [v for v in mine["watched"] if v != video_id]
        mine["watched"] = ([video_id] if on else []) + watched[:1999]
        _save_mine(mine)
    return mine["watched"]


def feed(force=False):
    """Newest Deadlock videos from every followed creator, each with its builds. Newest first."""
    creators = follows()

    def one(creator):
        try:
            vids = videos(creator["channel_id"], force)
        except Exception as exc:
            return [], f"{creator.get('name') or creator['channel_id']}: {type(exc).__name__}"
        out = []
        for v in vids:
            found = builds_for(v, creator)
            if is_deadlock(v, bool(found)):
                out.append({**{k: v[k] for k in ("video_id", "title", "published", "thumbnail", "url")},
                            "channel_id": creator["channel_id"], "creator": creator.get("name"),
                            "avatar": creator.get("avatar"), "builds": found})
        return out, None

    with ThreadPoolExecutor(8) as pool:
        results = list(pool.map(one, creators))
    items = sorted((v for vids, _ in results for v in vids), key=lambda v: v["published"] or "", reverse=True)
    return {"videos": items, "errors": [e for _, e in results if e], "watched": _mine()["watched"]}


# ---------- your directory (developer only, from the Manage creators page) ----------

def _author_of(build_id):
    rows = [r for r in buildconv.fetch_rows(build_id) if r["hero_build"]["hero_id"] in _heroes()]
    if not rows:
        raise ValueError(f"No build found with ID {build_id}.")
    return rows[0]["hero_build"]["author_account_id"]


def dir_add(link, build_id=None, note=""):
    """Add a creator by channel link. One of their build IDs links their Steam account (optional)."""
    channel = resolve(link)
    if build_id:
        channel["steam_account_id"] = _author_of(int(build_id))
    if note.strip():
        channel["note"] = note.strip()
    listed = [c for c in directory()["creators"] if c["channel_id"] != channel["channel_id"]]
    return {"added": channel["name"], **content.save(DIRECTORY, "creators", [*listed, channel])}


def dir_update(channel_id, build_id=None, note=None):
    out = []
    for c in directory()["creators"]:
        if c["channel_id"] == channel_id:
            c = dict(c)
            if build_id is not None:
                if str(build_id).strip():
                    c["steam_account_id"] = _author_of(int(build_id))
                else:
                    c.pop("steam_account_id", None)
            if note is not None:
                c["note"] = note.strip()
        out.append(c)
    return content.save(DIRECTORY, "creators", out)


def dir_remove(channel_id):
    return content.save(DIRECTORY, "creators", [c for c in directory()["creators"] if c["channel_id"] != channel_id])


def dir_refresh():
    """Pick up channel name and picture changes."""
    out = []
    for c in directory()["creators"]:
        try:
            out.append({**c, **resolve(f"https://www.youtube.com/channel/{c['channel_id']}"), "channel_id": c["channel_id"]})
        except Exception:
            out.append(c)
    return content.save(DIRECTORY, "creators", out)
