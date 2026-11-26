"""Browse every published build in the game (the in-game build browser), and spot saved builds
whose authors have edited them since you saved them.

Live from the public Deadlock API. Results are cached for a few minutes, so new builds show up quickly.
"""

import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

from app import buildconv, stats
from app.data import read

SORTS = {
    "patch": "favorites",        # most favorites, edited since the last big update
    "favorites": "favorites",    # most favorites ever
    "newest": "published_at",
    "updated": "updated_at",
}
PAGE = 30

# Names nobody wants to scroll past. Kept short and plain on purpose; matched as whole words.
BLOCKED = re.compile(r"\b(rape\w*|n[i1]gg\w*|f[a4]gg?\w*|retard\w*|kys|hitler|nazi\w*)\b", re.I)


def _patch_start():
    """Unix time of the last big update, from the curated timeline."""
    day = read("curated", "timeline.json")["major_update"]["date"]
    return int(datetime.fromisoformat(day).replace(tzinfo=timezone.utc).timestamp())


def _ok(row):
    hb = row["hero_build"]
    name = (hb.get("name") or "").strip()
    return (buildconv.hero_name(hb["hero_id"])
            and not name.lower().startswith("copy of")
            and not BLOCKED.search(name) and not BLOCKED.search(hb.get("description") or ""))


def _query(hero_id, sort, text, language, start, field):
    params = {"only_latest": "true", "sort_by": SORTS.get(sort, "favorites"), "sort_direction": "desc",
              "limit": PAGE * 2, "start": start}
    if hero_id:
        params["hero_id"] = int(hero_id)
    if language:
        params["build_language"] = language
    if sort == "patch":
        params["min_unix_timestamp"] = _patch_start()
    if text:
        params[field] = text
    return stats.get("/v1/builds?" + stats.q(**params), hours=0.1)


def browse(hero_id=None, sort="patch", text="", language="English", start=0):
    """One page of builds, already converted to the app's build format, plus whether there are more."""
    text = (text or "").strip()
    rows = _query(hero_id, sort, text, language, start, "search_name")
    more = len(rows) >= PAGE * 2
    if text:   # also match the description; keep name matches first
        seen = {(r["hero_build"]["hero_id"], r["hero_build"]["hero_build_id"]) for r in rows}
        extra = _query(hero_id, sort, text, language, start, "search_description")
        rows += [r for r in extra if (r["hero_build"]["hero_id"], r["hero_build"]["hero_build_id"]) not in seen]
        more = more or len(extra) >= PAGE * 2
    rows = [r for r in rows if _ok(r)][:PAGE]
    names = stats.safe(stats.steam_names, [r["hero_build"].get("author_account_id") for r in rows]) or {}
    builds = []
    for r in rows:
        author_id = r["hero_build"].get("author_account_id")
        author = (names.get(author_id) or {}).get("name")
        builds.append(buildconv.convert(r, author=author, author_id=author_id, source="Build browser"))
    return {"builds": builds, "more": more, "next": start + PAGE * 2}


def author_builds(author_id, hero_id=None):
    """Every current build by one author (newest first)."""
    params = {"only_latest": "true", "author_id": int(author_id), "sort_by": "updated_at", "sort_direction": "desc", "limit": 100}
    if hero_id:
        params["hero_id"] = int(hero_id)
    rows = [r for r in stats.get("/v1/builds?" + stats.q(**params), hours=0.1) if _ok(r)]
    author = (stats.safe(stats.steam_names, [author_id]) or {}).get(int(author_id), {}).get("name")
    return {"builds": [buildconv.convert(r, author=author, author_id=int(author_id), source="Build browser") for r in rows],
            "more": False, "next": 0}


def _latest(build):
    rows = stats.get("/v1/builds?" + stats.q(only_latest="true", build_id=int(build["build_id"]), hero_id=int(build["hero_id"])),
                     hours=1)
    return rows[0] if rows else None


def check_updates(saved):
    """Saved builds whose author has published a newer version: [{hero_id, build_id, version}]."""
    saved = [b for b in saved if b.get("build_id") and b.get("hero_id") and b.get("version") is not None]

    def one(b):
        try:
            row = _latest(b)
        except Exception:
            return None
        if row and (row["hero_build"].get("version") or 0) > b["version"]:
            return {"hero_id": b["hero_id"], "build_id": b["build_id"], "version": row["hero_build"]["version"],
                    "old_version": b["version"]}
        return None

    with ThreadPoolExecutor(max_workers=6) as pool:
        return [x for x in pool.map(one, saved) if x]
