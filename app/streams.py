"""Live streams: which of the streamers you follow are live right now, and whether they're playing Deadlock.

Free, no keys and no sign-in:
- Twitch: decapi.me (a free public helper) answers "is this channel live", its game and its title.
- YouTube: a channel's public /live page names the stream when it's live. YouTube doesn't say which
  game, so a stream counts as Deadlock when its title or tags mention it.

Who's checked: the streamers in streamers.json in the user folder (empty for a new player: only the
ones they add). Popular Deadlock streamers (popular(): the curated list plus the Home page creators
who stream) fill in after them when they're live.
Answers are cached for LIVE_TTL so the Home page can ask as often as it likes.
"""

import html
import json
import os
import re
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from app import creators, data

MINE = data.USER / "streamers.json"
CACHE = data.USER / "cache" / "live.json"
LIVE_TTL = 4 * 60
LOCK = threading.Lock()
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
                    "Chrome/130 Safari/537.36 wtf-deadlock/0.1", "Accept-Language": "en"}
TWITCH_RE = re.compile(r"^(?:https?://)?(?:www\.|m\.)?twitch\.tv/([A-Za-z0-9_]{3,25})/?$")
LOGIN_RE = re.compile(r"^[A-Za-z0-9_]{3,25}$")


def _get(url, limit=3_000_000):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=15) as resp:
        return resp.read(limit).decode("utf-8", "replace")


# ---------- your list ----------

def _creators():
    """The Twitch channels of the creators on the Home page (data/curated/feeds.json)."""
    cfg = data.read("curated", "feeds.json")
    return [{"platform": "twitch", "login": TWITCH_RE.match(c["twitch"]).group(1).lower(), "name": c["name"]}
            for c in cfg["creators"] if c.get("twitch") and TWITCH_RE.match(c["twitch"])]


def mine():
    """The streamers you follow. A new player starts with none: only the ones they add are "You follow"."""
    try:
        return json.loads(MINE.read_text(encoding="utf-8"))["streamers"]
    except (OSError, ValueError, KeyError, TypeError):
        return []


def _save(items):
    MINE.parent.mkdir(parents=True, exist_ok=True)
    tmp = MINE.with_suffix(".tmp")
    tmp.write_text(json.dumps({"streamers": items}, indent=1, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, MINE)


def key(s):
    return f"{s['platform']}:{s.get('login') or s.get('channel_id')}"


def everyone():
    return mine()


def add(link):
    """A twitch.tv link or name, or a YouTube channel link / @handle."""
    text = link.strip()
    m = TWITCH_RE.match(text)
    if m or (LOGIN_RE.match(text) and not text.startswith("@")):
        login = (m.group(1) if m else text).lower()
        s = {"platform": "twitch", "login": login, "name": login}
    elif "youtube.com" in text or "youtu.be" in text or text.startswith("@") or text.startswith("UC"):
        ch = creators.resolve(text)
        s = {"platform": "youtube", "channel_id": ch["channel_id"], "name": ch["name"], "handle": ch.get("handle")}
    else:
        raise ValueError("Paste a Twitch link (twitch.tv/name) or a YouTube channel link (youtube.com/@name).")
    with LOCK:
        items = mine()
        if any(key(x) == key(s) for x in items):
            raise ValueError(f"{s['name']} is already on your list.")
        _save([*items, s])
    return {"added": s["name"]}


def remove(k):
    with LOCK:
        _save([s for s in mine() if key(s) != k])
    return {}


# ---------- who's live ----------

def twitch(s):
    login = s["login"]
    up = _get(f"https://decapi.me/twitch/uptime/{login}", 2000).strip()
    if "offline" in up.lower() or "not found" in up.lower() or "error" in up.lower():
        return None
    game = _get(f"https://decapi.me/twitch/game/{login}", 2000).strip()
    title = _get(f"https://decapi.me/twitch/title/{login}", 2000).strip()
    return {"game": game, "title": title, "uptime": up, "deadlock": game.lower() == "deadlock",
            "url": f"https://www.twitch.tv/{login}",
            "thumb": f"https://static-cdn.jtvnw.net/previews-ttv/live_user_{login}-440x248.jpg?t={int(time.time() // 300)}"}


def youtube(s):
    page = _get(f"https://www.youtube.com/channel/{s['channel_id']}/live")
    m = re.search(r'<link rel="canonical" href="https://www\.youtube\.com/watch\?v=([\w-]{11})"', page)
    details = re.search(r'"videoDetails":\{"videoId":"([\w-]{11})".*?"isLive":true', page[:2_000_000], re.S)
    if not m or not details or details.group(1) != m.group(1):
        return None
    vid = m.group(1)
    title = re.search(r'<meta name="title" content="([^"]*)"', page)
    title = html.unescape(title.group(1)) if title else ""
    tags = re.search(r'"keywords":\[([^\]]*)\]', page)
    watching = re.search(r'"viewCount":\{"runs":\[\{"text":"([\d,.]+K?)"\},\{"text":" watching now"', page)
    return {"game": None, "title": title, "deadlock": "deadlock" in (title + (tags.group(1) if tags else "")).lower(),
            "viewers": watching.group(1) if watching else None, "video_id": vid,
            "url": f"https://www.youtube.com/watch?v={vid}", "thumb": f"https://i.ytimg.com/vi/{vid}/mqdefault_live.jpg"}


def popular():
    """Well-known Deadlock streamers (data/curated/popular_streamers.json), checked like your own list.
    They fill Live now after your streamers, when they're live and playing Deadlock."""
    try:
        cfg = data.read("curated", "popular_streamers.json")
        listed = [{"platform": "twitch", "login": c["twitch"].lower(), "name": c["name"]} for c in cfg["streamers"]]
    except (OSError, ValueError, KeyError):
        listed = []
    # The Home page's creators who stream count as popular too (once each).
    out, seen = [], set()
    for s in listed + _creators():
        if s["login"] not in seen:
            seen.add(s["login"])
            out.append({**s, "popular": True})
    return out


def _check(s):
    try:
        live = (twitch if s["platform"] == "twitch" else youtube)(s)
        return {**s, "key": key(s), "live": live}
    except Exception as exc:
        return {**s, "key": key(s), "live": None, "error": f"{type(exc).__name__}: {exc}"}


def live(force=False):
    people = everyone()
    want = {key(s) for s in people}
    try:
        cached = json.loads(CACHE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        cached = None
    if (cached and not force and time.time() - cached["checked_at"] < LIVE_TTL
            and {r["key"] for r in cached["streamers"]} == want):
        return cached
    extra = [p for p in popular() if key(p) not in want]
    with ThreadPoolExecutor(8) as pool:
        rows = list(pool.map(_check, people))
        top = [r for r in pool.map(_check, extra) if r.get("live") and r["live"].get("deadlock")]
    result = {"checked_at": int(time.time()), "streamers": rows, "top": top,
              "errors": sum(1 for r in rows if r.get("error"))}
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    CACHE.write_text(json.dumps(result), encoding="utf-8")
    return result
