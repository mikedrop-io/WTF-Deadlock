"""Load the game data files built by scripts/ and shape them for the UI."""

import json
import os
import shutil
from functools import cache
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"   # game data that ships with the app (the same for everyone)
# Your own files: settings, saved builds, match history, caches and logs. Kept in your Windows user
# folder like other apps do, so updating or deleting the app never loses them, and they never end up
# in the project folder that goes to GitHub.
APPDATA = Path(os.environ.get("APPDATA") or Path.home())
USER = APPDATA / "WTF Deadlock"
OLD_USER = APPDATA / "Deadlock Trainer"   # the app's name before WTF Deadlock
# New-user test mode (test_new_user.bat): the app runs on a blank profile in a throwaway folder, as if
# it had never been opened on this PC. Your real settings, builds and history aren't touched.
NEW_USER = os.environ.get("DT_NEW_USER") == "1"
if NEW_USER:
    USER = Path(os.environ.get("TEMP") or Path.home()) / "WTF Deadlock (new user test)"


def prepare_user_dir():
    """Create the user folder. The first time, bring over what older versions kept."""
    if USER.exists():
        return
    if not NEW_USER and OLD_USER.is_dir():   # renamed app: move the old folder over whole
        try:
            OLD_USER.rename(USER)
        except OSError:                      # something still has a file open in it; copy instead
            shutil.copytree(OLD_USER, USER, dirs_exist_ok=True)
        return
    USER.mkdir(parents=True)
    if NEW_USER:
        return
    for name in ("settings.json", "imported_builds.json"):
        if (DATA / name).is_file():
            shutil.copy2(DATA / name, USER / name)
    if (DATA / "players").is_dir():
        shutil.copytree(DATA / "players", USER / "players")


def read(*parts):
    return json.loads(DATA.joinpath(*parts).read_text(encoding="utf-8"))


@cache
def item_lookup():
    """Every purchasable item and ability by id, small enough to send to the UI once.
    Shop items also carry their effects, shop group and overall win rate for the build view."""
    shop = {i["id"]: i for i in read("game", "items.json")}
    out = {}
    for it in read("raw", "deadlock-api", "items.json"):
        if it.get("type") not in ("upgrade", "ability"):
            continue
        s = shop.get(it["id"], {})
        out[it["id"]] = {
            "name": it["name"],
            "type": it["type"],
            "slot": it.get("item_slot_type"),
            "tier": it.get("item_tier"),
            "cost": it.get("cost"),
            "image": it.get("shop_image_webp") or it.get("image_webp") or it.get("image"),
            "passive": s.get("passive"),
            "active": s.get("active"),
            "group": s.get("shop_group"),
            "win_rate": (s.get("match_stats") or {}).get("win_rate"),
        }
    return out


@cache
def heroes():
    """Heroes merged with Deathy's tier and note, plus any bundled builds."""
    meta = {h["name"]: h for h in read("curated", "deadlockmeta.json")["heroes"]}
    # Bundled builds are optional.
    def bundled(name):
        return read("game", name)["builds"] if (DATA / "game" / name).exists() else []
    # A build listed under the wrong hero on the site still lands on its real hero; drop repeats.
    builds = list({(b["hero"], b["build_id"]): {**b, "kind": "deathy"}
                   for b in bundled("recommended_builds.json")}.values())
    pro = [{**b, "kind": "pro"} for b in bundled("pro_builds.json")]
    out = []
    for h in read("game", "heroes.json"):
        dm = meta.get(h["name"], {})
        out.append({
            **h,
            "deathy": {
                "tier": dm.get("tier"),
                "note": dm.get("note"),
                "players": dm.get("players", []),
            },
            "builds": [b for b in builds if b["hero"] == h["name"]]
                      + [{**b, "deathy_tier": dm.get("tier")} for b in pro if b["hero_id"] == h["id"]],
        })
    return out


def bootstrap():
    """Everything the UI needs at startup in one call."""
    meta = read("curated", "deadlockmeta.json")
    return {
        "heroes": heroes(),
        "items": item_lookup(),
        "timeline": read("curated", "timeline.json"),
        "combos": read("curated", "combos.json")["combos"],
        "guides": read("curated", "hero_guides.json")["guides"],
        "map": read("game", "map.json"),
        "meta": read("game", "meta.json"),
        "deathy": {k: meta[k] for k in ("source", "author", "tier_list_updated", "tiers")},
    }
