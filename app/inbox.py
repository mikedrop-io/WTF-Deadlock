"""Video inbox: paste a YouTube or TikTok link, and the app finds the build the video uses.

The video's title and description come from public pages: YouTube's watch page, and TikTok's oEmbed
(its caption is the description). No accounts, keys or downloads. Build IDs are read the same way as
for creator videos (creators.build_ids) and looked up in the Deadlock API. Each video waits in the
inbox until the player keeps its build (it goes to My builds) or discards it.

Stored in video_inbox.json in the user folder.
"""

import json
import os
import re
import threading
import time

from app import buildconv, creators, data

INBOX = data.USER / "video_inbox.json"
LOCK = threading.Lock()
MAX = 50

YT_RE = re.compile(r"(?:youtube\.com/(?:watch\?(?:.*&)?v=|shorts/|live/|embed/)|youtu\.be/)([\w-]{11})")
TT_RE = re.compile(r"tiktok\.com/(?:@[\w.-]+/video|v|embed(?:/v2)?)/(\d{8,25})")
TT_SHORT_RE = re.compile(r"^https?://(?:vm|vt|www)\.tiktok\.com/(?:t/)?[\w-]+/?", re.I)


# ---------- reading a video ----------

def _youtube(video_id):
    page = creators._get(f"https://www.youtube.com/watch?v={video_id}&hl=en").decode("utf-8", "replace")
    m = re.search(r"ytInitialPlayerResponse\s*=\s*(\{.+?\})\s*;\s*(?:var |</script>)", page)
    details = {}
    if m:
        try:
            details = json.loads(m.group(1)).get("videoDetails") or {}
        except ValueError:
            details = {}
    if not details:
        raise ValueError("Couldn't read that YouTube video. Is it private or deleted?")
    return {
        "platform": "youtube",
        "video_id": video_id,
        "url": f"https://www.youtube.com/watch?v={video_id}",
        "title": details.get("title") or "",
        "author": details.get("author") or "",
        "description": details.get("shortDescription") or "",
        "thumbnail": f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg",
    }


def _tiktok(url, video_id):
    """The video page carries the caption (TikTok's description), the author and a cover image."""
    page = creators._get(url, timeout=20, limit=5_000_000).decode("utf-8", "replace")
    m = re.search(r'<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>(.+?)</script>', page, re.S)
    item = {}
    if m:
        try:
            scope = json.loads(m.group(1)).get("__DEFAULT_SCOPE__", {})
            item = scope.get("webapp.video-detail", {}).get("itemInfo", {}).get("itemStruct") or {}
        except ValueError:
            item = {}
    if not item:
        raise ValueError("Couldn't read that TikTok video. Is it private or deleted?")
    caption = item.get("desc") or ""
    author = (item.get("author") or {}).get("nickname") or (item.get("author") or {}).get("uniqueId") or ""
    return {
        "platform": "tiktok",
        "video_id": str(item.get("id") or video_id),
        "url": url,
        "title": re.sub(r"\s*#\S+", "", caption).strip()[:120] or f"TikTok by {author or 'unknown'}",
        "author": author,
        "description": caption,
        "thumbnail": (item.get("video") or {}).get("cover"),
    }


def _expand(url):
    """Short TikTok links (vm.tiktok.com/...) redirect to the full video link."""
    import urllib.request
    req = urllib.request.Request(url, headers=creators.UA)
    with urllib.request.urlopen(req, timeout=15) as resp:
        return resp.geturl()


def read_video(link):
    link = (link or "").strip()
    if not link:
        raise ValueError("Paste a YouTube or TikTok link.")
    if "://" not in link:
        link = "https://" + link
    m = YT_RE.search(link)
    if m:
        return _youtube(m.group(1))
    if "tiktok.com" in link.lower():
        if not TT_RE.search(link) and TT_SHORT_RE.match(link):
            link = _expand(link)
        m = TT_RE.search(link)
        if not m:
            raise ValueError("That TikTok link doesn't point to a video.")
        return _tiktok(link.split("?")[0], m.group(1))
    raise ValueError("That isn't a YouTube or TikTok video link.")


# ---------- finding the build ----------

def _builds(video):
    """Builds for the IDs the video names. IDs are only unique per hero, so prefer the hero it mentions."""
    text = f"{video['title']}\n{video['description']}"
    hero_ids = creators.heroes_named(video["title"]) or creators.heroes_named(video["description"][:400])
    out = []
    for bid in creators.build_ids(text):
        try:
            row = creators._pick(creators._rows(bid), hero_ids, {"name": video["author"]})
        except Exception:
            row = None
        if row:
            out.append(_convert(row, video))
    return out, hero_ids


def _convert(row, video):
    author = buildconv.steam_name(row["hero_build"].get("author_account_id")) or video["author"]
    return buildconv.convert(row, author=author, imported=True, source=f"From a video: {video['title']}",
                             video_url=video["url"])


# ---------- the inbox ----------

def _load():
    try:
        return json.loads(INBOX.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []


def _save(items):
    INBOX.parent.mkdir(parents=True, exist_ok=True)
    tmp = INBOX.with_suffix(".tmp")
    tmp.write_text(json.dumps(items[:MAX], indent=1), encoding="utf-8")
    os.replace(tmp, INBOX)


def items():
    with LOCK:
        return _load()


def _key(video):
    return f"{video['platform']}:{video['video_id']}"


def add(link):
    """Read a video and put it at the top of the inbox. Returns the new entry."""
    video = read_video(link)
    builds, hero_ids = _builds(video)
    entry = {
        "key": _key(video),
        **{k: video[k] for k in ("platform", "video_id", "url", "title", "author", "thumbnail")},
        "hero_ids": hero_ids[:2],
        "builds": builds,
        "added": time.strftime("%Y-%m-%dT%H:%M:%S"),
    }
    with LOCK:
        before = _load()
        rest = [x for x in before if x["key"] != entry["key"]]
        _save([entry, *rest])
    return {"entry": entry, "again": len(rest) < len(before)}


def set_build(key, build_id, hero_id=None):
    """Attach a build ID typed by the player (when the video named none, or the wrong one)."""
    with LOCK:
        entry = next((x for x in _load() if x["key"] == key), None)
    if not entry:
        raise ValueError("That video isn't in your inbox any more.")
    hid = hero_id if hero_id is not None else (entry["hero_ids"][0] if len(entry.get("hero_ids") or []) == 1 else None)
    result = buildconv.import_build(int(build_id), hid)
    if not result.get("ok") and hid is not None and hero_id is None:
        result = buildconv.import_build(int(build_id))   # the hero guess was wrong: show every hero
    if not result.get("ok") or result.get("choices"):
        return result
    b = result["build"]
    b.update(source=f"From a video: {entry['title']}", video_url=entry["url"])
    with LOCK:
        all_items = _load()
        for x in all_items:
            if x["key"] == key:
                x["builds"] = [b, *[y for y in x["builds"] if (y["hero_id"], y["build_id"]) != (b["hero_id"], b["build_id"])]]
                entry = x
        _save(all_items)
    return {"ok": True, "entry": entry}


def take(key):
    """Remove a video from the inbox and return it (for Keep and Discard)."""
    with LOCK:
        all_items = _load()
        entry = next((x for x in all_items if x["key"] == key), None)
        _save([x for x in all_items if x["key"] != key])
    return entry
