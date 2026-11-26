"""Home screen feeds: official Steam news, creators' latest YouTube videos, and r/DeadlockTheGame.

Everything is fetched in parallel and cached in cache/feeds.json in your user folder for CACHE_MINUTES. A source that
fails keeps its last good copy and reports the error, so one broken feed never blanks the page.
YouTube's RSS feeds are switched off, so videos are read from each channel's public Videos page.
"""

import html
import json
import re
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from app.data import USER, read

CACHE = USER / "cache" / "feeds.json"
CACHE_MINUTES = 30
BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36"
STEAM_NEWS = "https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid={app}&count=30&maxlength=0"
STEAM_IMAGE = "https://clan.fastly.steamstatic.com/images/"
AGE_UNITS = {"s": 1, "m": 60, "h": 3600, "d": 86400, "w": 604800, "mo": 2592000, "y": 31536000}


def fetch(url, ua=BROWSER_UA):
    req = urllib.request.Request(url, headers={"User-Agent": ua, "Accept-Language": "en-US,en;q=0.9"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.read().decode("utf-8", "replace")


def plain(text, limit=None):
    """Strip Steam BBCode/HTML down to readable text."""
    text = re.sub(r"\{STEAM_CLAN(?:_LOC)?_IMAGE\}\S*|\[img\].*?\[/img\]|\[previewyoutube=.*?\[/previewyoutube\]", " ", text or "", flags=re.S)
    text = re.sub(r"\[/?[^\]]+\]|<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", html.unescape(text)).strip()
    return text[:limit].rsplit(" ", 1)[0] + "…" if limit and len(text) > limit else text


# ---------- Steam news ----------
def steam_news(app_id):
    items = json.loads(fetch(STEAM_NEWS.format(app=app_id)))["appnews"]["newsitems"]
    out = []
    for n in items:
        image = re.search(r"\{STEAM_CLAN(?:_LOC)?_IMAGE\}(/[^\s\[\]\"<]+\.(?:png|jpe?g|gif|webp))", n.get("contents", ""))
        out.append({
            "title": n["title"],
            "url": n["url"],
            "date": n["date"],
            "source": n.get("feedlabel") or n.get("feedname"),
            "official": n.get("feed_type") == 1 or n.get("feedname") == "steam_community_announcements",
            "summary": plain(n.get("contents"), 260),
            "image": STEAM_IMAGE + image.group(1).lstrip("/") if image else None,
        })
    return out


# ---------- YouTube ----------
def _lockups(o):
    if isinstance(o, dict):
        if "lockupViewModel" in o:
            yield o["lockupViewModel"]
        for v in o.values():
            yield from _lockups(v)
    elif isinstance(o, list):
        for v in o:
            yield from _lockups(v)


def _age_seconds(text):
    """'14h ago', '3 days ago', '2w ago' -> seconds (approximate; YouTube only gives relative times)."""
    m = re.search(r"(\d+)\s*(mo|[smhdwy])", (text or "").replace("month", "mo").replace("min", "m"))
    return int(m.group(1)) * AGE_UNITS[m.group(2)] if m else None


def youtube_videos(creator, now, limit=8):
    for attempt in range(2):  # YouTube occasionally serves a page variant without the data blob
        page = fetch(f"https://www.youtube.com/channel/{creator['youtube']}/videos")
        m = re.search(r"(?:var ytInitialData|window\[\"ytInitialData\"\])\s*=\s*(\{.*?\});\s*</script>", page, re.S)
        if m:
            break
        time.sleep(1.5)
    else:
        raise ValueError("no video data on channel page")
    data = json.loads(m.group(1))
    out = []
    for lock in _lockups(data):
        if lock.get("contentType") != "LOCKUP_CONTENT_TYPE_VIDEO":
            continue
        meta = lock["metadata"]["lockupMetadataViewModel"]
        parts = [p["text"]["content"] for row in meta["metadata"]["contentMetadataViewModel"].get("metadataRows", [])
                 for p in row.get("metadataParts", [])]
        thumb = lock["contentImage"]["thumbnailViewModel"]
        badges = [b["thumbnailBadgeViewModel"]["text"] for o in thumb.get("overlays", [])
                  for b in o.get("thumbnailBottomOverlayViewModel", {}).get("badges", [])]
        age = _age_seconds(parts[-1] if parts else "")
        out.append({
            "id": lock["contentId"],
            "title": meta["title"]["content"],
            "url": f"https://www.youtube.com/watch?v={lock['contentId']}",
            "thumb": f"https://i.ytimg.com/vi/{lock['contentId']}/mqdefault.jpg",
            "duration": badges[0] if badges else None,
            "views": parts[0] if len(parts) > 1 else None,
            "age": parts[-1] if parts else None,
            "published": now - age if age is not None else None,
            "channel": creator["name"],
            "group": creator["group"],
        })
        if len(out) >= limit:
            break
    return out


def is_english(text):
    letters = [c for c in text if c.isalpha()]
    return not letters or sum(c.isascii() for c in letters) / len(letters) > 0.9


# ---------- assemble ----------
def build(previous=None):
    cfg = read("curated", "feeds.json")
    previous = previous or {}
    now = int(time.time())
    errors = {}
    jobs = {"steam": (steam_news, cfg["official"]["steam_app_id"])}
    for c in cfg["creators"]:
        jobs[f"yt:{c['name']}"] = (youtube_videos, c, now)

    results = {}
    with ThreadPoolExecutor(8) as pool:
        futures = {key: pool.submit(fn, *args) for key, (fn, *args) in jobs.items()}
        for key, fut in futures.items():
            try:
                results[key] = fut.result()
            except Exception as exc:
                errors[key] = f"{type(exc).__name__}: {exc}"
                results[key] = previous.get("raw", {}).get(key, [])

    news = results["steam"]
    videos = sorted((v for k, vs in results.items() if k.startswith("yt:") for v in vs),
                    key=lambda v: v["published"] or 0, reverse=True)
    return {
        "fetched_at": now,
        "official_news": [n for n in news if n["official"]],
        "press": [n for n in news if not n["official"] and is_english(n["title"])],
        "videos": videos,
        "config": {k: cfg[k] for k in ("official", "community", "groups", "creators")},
        "errors": errors,
        "raw": results,
    }


def get_feeds(force=False):
    cached = json.loads(CACHE.read_text(encoding="utf-8")) if CACHE.exists() else None
    if cached and not force and time.time() - cached["fetched_at"] < CACHE_MINUTES * 60:
        cfg = read("curated", "feeds.json")   # links and labels always follow the current file
        cached["config"] = {k: cfg[k] for k in ("official", "community", "groups", "creators")}
        return cached
    fresh = build(cached)
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    CACHE.write_text(json.dumps(fresh), encoding="utf-8")
    return fresh
