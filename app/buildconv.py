"""Turn Deadlock API hero builds into the app's build format.

Used by scripts/fetch_recommended_builds.py (Deathy's picks) and by the app's "Import build" box.
"""

import json
import urllib.request
from datetime import datetime, timezone
from functools import cache

from app.data import read

API = "https://api.deadlock-api.com/v1/builds?only_latest=true&build_id="

# Ability point costs per upgrade tier: 1 AP -> tier 1, 2 AP -> tier 2, 5 AP -> tier 3.
TIER_BY_COST = {1: 1, 2: 2, 5: 3}


def fetch_rows(build_id):
    """All builds with this ID. IDs are only unique per hero, so there can be several."""
    req = urllib.request.Request(API + str(int(build_id)), headers={"User-Agent": "wtf-deadlock/0.1"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read())


@cache
def _names():
    items = {i["id"]: i["name"] for i in read("raw", "deadlock-api", "items.json")}
    heroes = {h["id"]: h["name"] for h in read("raw", "deadlock-api", "heroes.json")}
    patches = sorted((p["pub_date"], p["title"].strip()) for p in read("raw", "deadlock-api", "patches.json") if p.get("pub_date"))
    return items, heroes, patches


def item_name(item_id):
    return _names()[0].get(item_id) or str(item_id)


def hero_name(hero_id):
    return _names()[1].get(hero_id)


def iso(ts):
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="seconds") if ts else None


def patch_for(ts):
    """Latest official patch post published before the build was last updated."""
    if not ts:
        return None
    when = iso(ts)
    before = [title for date, title in _names()[2] if date <= when]
    return before[-1] if before else None


def skill_steps(changes):
    """Turn the game's currency changes into a clean skill path.

    currency_type 2 = ability unlock, 1 = ability points spent (delta -1/-2/-5 = upgrade tier 1/2/3).
    Authors' edits leave duplicates and refunds behind, so replay the steps and keep only the ones
    that actually move an ability forward: unlock first, then tiers 1, 2, 3 in order.
    """
    unlocked, tier, steps = set(), {}, []
    for c in changes:
        ability, delta = c["ability_id"], c.get("delta", 0)
        if delta >= 0:
            continue
        if c.get("currency_type") == 2:
            if ability not in unlocked:
                unlocked.add(ability)
                steps.append({"ability": item_name(ability), "kind": "unlock"})
        elif c.get("currency_type") == 1:
            want = TIER_BY_COST.get(-delta)
            if want and want == tier.get(ability, 0) + 1:
                unlocked.add(ability)
                tier[ability] = want
                steps.append({"ability": item_name(ability), "kind": "upgrade", "tier": want})
    return steps


def steam_name(account_id):
    """The build author's Steam name, or None if the lookup fails (builds only carry an account number)."""
    try:
        req = urllib.request.Request(f"https://api.deadlock-api.com/v1/players/steam?account_ids={int(account_id)}",
                                     headers={"User-Agent": "wtf-deadlock/0.1"})
        with urllib.request.urlopen(req, timeout=15) as resp:
            rows = json.loads(resp.read())
        return (rows[0].get("personaname") or None) if rows else None
    except Exception:
        return None


def convert(row, author=None, **extra):
    """One API build row -> the app's build dict."""
    hb = row["hero_build"]
    details = hb.get("details") or {}
    return {
        "hero": hero_name(hb["hero_id"]),
        "hero_id": hb["hero_id"],
        "build_id": hb["hero_build_id"],
        "version": hb.get("version"),
        "name": hb.get("name"),
        "author": author or f"player {hb.get('author_account_id')}",
        "description": hb.get("description"),
        "last_updated": iso(hb.get("last_updated_timestamp")),
        "patch_at_last_update": patch_for(hb.get("last_updated_timestamp")),
        "favorites": row.get("num_favorites"),
        "weekly_favorites": row.get("num_weekly_favorites"),
        "sections": [{
            "name": (c.get("name") or "").replace("#Citadel_HeroBuilds_", "") or None,
            "description": c.get("description"),
            "items": [{
                "id": m["ability_id"],
                "name": item_name(m["ability_id"]),
                "note": m.get("annotation") or None,
                "imbue_target": item_name(m["imbue_target_ability_id"]) if m.get("imbue_target_ability_id") else None,
            } for m in c.get("mods") or []],
        } for c in details.get("mod_categories") or []],
        "ability_order": skill_steps((details.get("ability_order") or {}).get("currency_changes", [])),
        **extra,
    }


def import_build(build_id, hero_id=None):
    """Look up a build code for the Import box. Returns the build, or the heroes to choose from."""
    # Some IDs come back as placeholder rows for no real hero ("reserved", hero 0): skip those.
    rows = [r for r in fetch_rows(build_id) if hero_name(r["hero_build"]["hero_id"])]
    if hero_id is not None:
        rows = [r for r in rows if r["hero_build"]["hero_id"] == int(hero_id)]
    if not rows:
        return {"ok": False, "error": f"No build found with ID {build_id}."}
    if len(rows) > 1:
        return {"ok": True, "choices": [{"hero_id": r["hero_build"]["hero_id"], "hero": hero_name(r["hero_build"]["hero_id"]),
                                         "name": r["hero_build"].get("name")} for r in rows]}
    author = steam_name(rows[0]["hero_build"].get("author_account_id"))
    return {"ok": True, "build": convert(rows[0], author=author, imported=True, source="Imported by build ID (Deadlock API)")}
