"""Download Deadlock game data from the Deadlock API and build clean JSON for the app.

Run after every patch:  python scripts/fetch_game_data.py
Raw API responses land in data/raw/deadlock-api/, cleaned files in data/game/.
Pass --skip-download to rebuild data/game/ from the raw files already on disk.
"""

import hashlib
import html
import json
import re
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

API = "https://api.deadlock-api.com"
ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw" / "deadlock-api"
OUT = ROOT / "data" / "game"
CURATED = ROOT / "data" / "curated"

ENDPOINTS = {
    "heroes": "/v1/assets/heroes",
    "items": "/v1/assets/items",
    "map": "/v1/assets/map",
    "npc-units": "/v1/assets/npc-units",
    "misc-entities": "/v1/assets/misc-entities",
    "generic-data": "/v1/assets/generic-data",
    "ranks": "/v1/assets/ranks",
    "ranked-seasons": "/v1/assets/ranked-seasons",
    "modifiers": "/v1/assets/modifiers",
    "build-tags": "/v1/assets/build-tags",
    "client-versions": "/v1/assets/client-versions",
    "patches": "/v2/patches",
    "patches-big-days": "/v1/patches/big-days",
    "hero-stats": "/v1/analytics/hero-stats",
    "item-stats": "/v1/analytics/item-stats",
}

ABILITY_SLOTS = ["signature1", "signature2", "signature3", "signature4"]
ABILITY_PROPS = {
    "AbilityCooldown": "cooldown_s",
    "AbilityDuration": "duration_s",
    "AbilityCastRange": "cast_range",
    "AbilityCharges": "charges",
    "AbilityChannelTime": "channel_s",
}
CAMP_KINDS = {"weak": "small", "medium": "medium", "strong": "large", "vault": "sinners_sacrifice"}


def download():
    RAW.mkdir(parents=True, exist_ok=True)
    for name, path in ENDPOINTS.items():
        req = urllib.request.Request(API + path, headers={"User-Agent": "wtf-deadlock/0.1"})
        with urllib.request.urlopen(req, timeout=120) as resp:
            (RAW / f"{name}.json").write_bytes(resp.read())
        print(f"downloaded {name}")


def load(name):
    return json.loads((RAW / f"{name}.json").read_text(encoding="utf-8"))


def clean(text):
    """Strip the game's tooltip HTML down to plain text."""
    if not text:
        return None
    text = re.sub(r"<br\s*/?>", "\n", text)
    text = re.sub(r"<[^>]+>", "", text)
    return html.unescape(text).strip() or None


def prop_value(props, key):
    value = (props.get(key) or {}).get("value")
    try:
        value = float(value)
    except (TypeError, ValueError):
        return None
    return value or None


def upgrade_text(ab, tier):
    """Fallback when the game has no tooltip text for an upgrade tier: word the raw stat bonuses."""
    ups = ab.get("upgrades") or []
    if len(ups) < tier:
        return None
    props = ab.get("properties") or {}
    parts = []
    for u in ups[tier - 1].get("property_upgrades", []):
        p = props.get(u["name"]) or {}
        label = p.get("label") or re.sub(r"(?<=[a-z])(?=[A-Z])", " ", u["name"]).removeprefix("Ability ")
        try:
            b = float(u["bonus"])
            value = f"{b:+g}{p.get('postfix', '')}"
        except (TypeError, ValueError):
            value = ("+" if re.match(r"\d", str(u["bonus"])) else "") + str(u["bonus"])
        parts.append(f"{value} {label}")
    return ", ".join(parts) or None


KEY_ICONS = {"7108f6": " Fire ", "67288c": " Alt-fire ", "4fd05d": " Alternate cast "}   # md5 of the icon's svg


def rich(text):
    """Tooltip HTML -> plain text where [[...]] marks the words the game highlights."""
    if not text:
        return None
    # Some tooltips show a key as an inline icon ("Hold Ability 4 or [icon] to..."): name the key instead.
    text = re.sub(r"<svg.*?</svg>", lambda m: KEY_ICONS.get(hashlib.md5(m.group().encode()).hexdigest()[:6], ""),
                  text, flags=re.S)
    text = re.sub(r"<img[^>]*>", "", text)
    text = re.sub(r"\s+", " ", text)                       # line breaks in the source are only formatting
    text = re.sub(r'<span class="[^"]*highlight[^"]*"[^>]*>\s*(.*?)\s*</span>', r"[[\1]]", text, flags=re.S)
    text = re.sub(r"\( | \)", lambda m: m.group().strip(), text).replace("Alt-Cast Alternate cast", "Alternate cast")
    text = clean(text)
    return text and re.sub(r" *\n *", "\n", text)


def stat(props, key, label=None, icon=None):
    """One stat as the game's ability tooltip shows it, or None when it's empty or zero."""
    p = props.get(key) or {}
    raw = str(p.get("value", "")).strip()
    m = re.match(r"^-?[\d.]+", raw)
    if not m or float(m.group()) == 0:
        return None
    value = m.group()
    value = value.rstrip("0").rstrip(".") if "." in value else value
    scale = p.get("scale_function") or {}
    return {
        "label": label or p.get("label") or key,
        "value": f"{p.get('prefix', '')}{value}{p.get('postfix', '')}".replace("{s:sign}", ""),
        "icon": icon or p.get("icon"),
        "kind": p.get("css_class"),
        "spirit": scale.get("stat_scale") if "tech" in scale.get("class_name", "") else None,
    }


def ability_card(ab):
    """What the in-game ability tooltip shows: header stats, then sections of text with stat boxes."""
    props = ab.get("properties") or {}
    td = ab.get("tooltip_details") or {}
    header = [stat(props, k) for k in ("AbilityCharges", "AbilityCooldown", "AbilityDuration", "AbilityCastRange",
                                        *td.get("additional_header_properties", []))]
    sections = []
    for s in td.get("info_sections", []):
        boxes = []
        for block in s.get("properties_block", []):
            for p in block.get("properties", []):
                if p.get("status_effect_name"):
                    boxes.append(stat(props, p.get("status_effect_value"), p["status_effect_name"],
                                      p.get("important_property_icon")))
                else:
                    boxes.append(stat(props, p.get("important_property"), icon=p.get("important_property_icon")))
        sections.append({
            "text": rich(s.get("loc_string")),
            "boxes": [b for b in boxes if b],
            "basic": [b for b in (stat(props, k) for k in s.get("basic_properties", [])) if b],
            "needs_upgrade": bool(s.get("property_upgrade_required")),
        })
    return {"header": [h for h in header if h], "sections": [s for s in sections if s["text"] or s["boxes"] or s["basic"]]}


def build_abilities(hero, items):
    abilities = []
    for i, slot in enumerate(ABILITY_SLOTS, start=1):
        ab = items.get(hero["items"].get(slot))
        if not ab:
            continue
        desc = ab.get("description") or {}
        props = ab.get("properties") or {}
        abilities.append({
            "slot": i,
            "is_ultimate": i == 4,
            "id": ab["id"],
            "class_name": ab["class_name"],
            "name": ab["name"],
            "summary": clean(desc.get("quip")),
            "description": clean(desc.get("desc")),
            "upgrades": [
                clean(desc.get(f"t{t}_desc")) or upgrade_text(ab, t) for t in (1, 2, 3)
            ],
            "upgrade_costs_ap": [1, 2, 5],
            "card": ability_card(ab),
            **{out: prop_value(props, key) for key, out in ABILITY_PROPS.items()},
            "image": ab.get("image_webp") or ab.get("image"),
        })
    return abilities


def build_heroes(heroes, items, stats):
    by_id = {s["hero_id"]: s for s in stats}
    out = []
    for h in heroes:
        if h.get("disabled") or not h.get("player_selectable"):
            continue
        desc = h.get("description") or {}
        s = h.get("starting_stats") or {}
        weapon = items.get(h["items"].get("weapon_primary")) or {}
        wi = weapon.get("weapon_info") or {}
        st = by_id.get(h["id"], {})
        out.append({
            "id": h["id"],
            "class_name": h["class_name"],
            "name": h["name"],
            "hero_type": h.get("hero_type"),
            "tags": h.get("tags") or [],
            "complexity": h.get("complexity"),
            "color": (h.get("colors") or {}).get("style_hex"),
            "new_or_in_development": bool(h.get("in_development")),
            "role": clean(desc.get("role")),
            "playstyle": clean(desc.get("playstyle")),
            "lore": clean(desc.get("lore")),
            "images": {k: v for k, v in (h.get("images") or {}).items() if k.endswith("_webp") or k == "icon_hero_card"},
            "stats": {
                "max_health": s.get("max_health", {}).get("value"),
                "health_regen": s.get("base_health_regen", {}).get("value"),
                "move_speed": s.get("max_move_speed", {}).get("value"),
                "sprint_speed": s.get("sprint_speed", {}).get("value"),
                "stamina": s.get("stamina", {}).get("value"),
                "light_melee": s.get("light_melee_damage", {}).get("value"),
                "heavy_melee": s.get("heavy_melee_damage", {}).get("value"),
            },
            "weapon": {
                "name": weapon.get("name"),
                "bullet_damage": wi.get("bullet_damage"),
                "clip_size": wi.get("clip_size"),
                "cycle_time": wi.get("cycle_time"),
                "reload_duration": wi.get("reload_duration"),
                "bullets_per_shot": wi.get("bullets"),
            },
            "abilities": build_abilities(h, items),
            "match_stats": {
                "matches": st.get("matches"),
                "wins": st.get("wins"),
                "win_rate": round(st["wins"] / st["matches"], 4) if st.get("matches") else None,
            },
        })
    return sorted(out, key=lambda h: h["name"])


def shop_groups(generic):
    """Map item class_name -> (shop tab, group) as the in-game shop arranges them."""
    groups = {}
    for key, tab in (("weapon_groups", "weapon"), ("armor_groups", "vitality"), ("spirit_groups", "spirit")):
        for g in generic.get(key, []):
            for u in g["upgrades"]:
                groups[u] = g["shop_group"].removeprefix("E")
    return groups


def build_items(items, stats, generic):
    by_id = {s["item_id"]: s for s in stats}
    groups = shop_groups(generic)
    out = []
    for it in items:
        if it.get("type") != "upgrade" or not it.get("shopable") or it.get("disabled"):
            continue
        desc = it.get("description") or {}
        st = by_id.get(it["id"], {})
        out.append({
            "id": it["id"],
            "class_name": it["class_name"],
            "name": it["name"],
            "slot": it.get("item_slot_type"),
            "tier": it.get("item_tier"),
            "cost": it.get("cost"),
            "activation": it.get("activation"),
            "is_active": it.get("is_active_item"),
            "passive": clean(desc.get("passive") or desc.get("desc")),
            "active": clean(desc.get("active")),
            "shop_group": groups.get(it["class_name"]),
            "in_main_shop": it["class_name"] in groups,
            "filters": it.get("shop_filters") or [],
            "corruptible": bool(it.get("corrupted_info")),
            "image": it.get("shop_image_webp") or it.get("image_webp"),
            "match_stats": {
                "matches": st.get("matches"),
                "win_rate": round(st["wins"] / st["matches"], 4) if st.get("matches") else None,
            },
        })
    return sorted(out, key=lambda i: (i["slot"] or "", i["tier"] or 0, i["name"]))


def build_map(m, generic):
    camps = [{
        "name": c["name"],
        "tier": CAMP_KINDS.get(c["kind"], c["kind"]),
        "x": c["left_relative"],
        "y": c["top_relative"],
        "z": round(c["position"][2]),
    } for c in m["neutral_camps"]]
    entities = {
        kind: [{"x": e["left_relative"], "y": e["top_relative"], "z": round(e["position"][2]),
                **{k: e[k] for k in ("team", "kind") if k in e}}
               for e in rows]
        for kind, rows in m["entities"].items()
    }
    to_rel = map_transform(m["radius"])
    ziplines = [{
        "color": z["color"],
        "points": [to_rel(z["origin"][0] + p[0], z["origin"][1] + p[1]) for p in z["P0_points"]],
    } for z in m["zipline_paths"]]
    objectives_file = CURATED / "objectives.json"
    objectives = [
        {"kind": o["kind"], "team": o["team"], **dict(zip("xy", to_rel(*o["world"])))}
        for o in json.loads(objectives_file.read_text(encoding="utf-8"))["objectives"]
    ] if objectives_file.exists() else []
    return {
        "name": "The Cursed Apple",
        "radius": m["radius"],
        "images": m["images"],
        "districts": generic.get("map_districts"),
        "objectives": objectives,
        "neutral_camps": camps,
        "entities": entities,
        "ziplines": ziplines,
        "underground_below_z": 100,
        "note": "x/y are 0-1 fractions of the minimap image, origin top-left; z is world height.",
    }


def map_transform(radius):
    """World units -> 0-1 minimap fractions (fits every camp's published position exactly)."""
    return lambda x, y: [round(0.5 + x / (2 * radius), 5), round(0.5 - y / (2 * radius), 5)]


# Kill heatmap by match phase. The API returns a 128-unit raster in world units.
HEATMAP_PHASES = {"all": (None, None), "0-10": (0, 600), "10-20": (600, 1200), "20-30": (1200, 1800), "30+": (1800, None)}


def download_heatmaps():
    for phase, (lo, hi) in HEATMAP_PHASES.items():
        query = "&".join(f"{k}={v}" for k, v in (("min_game_time_s", lo), ("max_game_time_s", hi)) if v is not None)
        req = urllib.request.Request(f"{API}/v1/analytics/kill-death-stats?{query}", headers={"User-Agent": "wtf-deadlock/0.1"})
        with urllib.request.urlopen(req, timeout=300) as resp:
            (RAW / f"kill-death-{phase}.json").write_bytes(resp.read())
        print(f"downloaded kill heatmap {phase}")


def build_heatmap(radius):
    to_rel = map_transform(radius)
    out = {"cell": round(128 / (2 * radius), 5), "phases": {}}
    for phase in HEATMAP_PHASES:
        cells = {}
        for r in load(f"kill-death-{phase}"):
            key = (r["position_x"], r["position_y"])
            cells[key] = cells.get(key, 0) + r["deaths"]
        out["phases"][phase] = [[*to_rel(x, y), n] for (x, y), n in cells.items() if n > 0]
    return out


def build_patches(patches):
    return [{
        "title": p.get("title"),
        "date": p.get("pub_date"),
        "link": p.get("link"),
        "source": p.get("source"),
    } for p in patches]


def write(name, data, compact=False):
    OUT.mkdir(parents=True, exist_ok=True)
    text = json.dumps(data, separators=(",", ":")) if compact else json.dumps(data, indent=2, ensure_ascii=False)
    (OUT / f"{name}.json").write_text(text, encoding="utf-8")
    print(f"wrote data/game/{name}.json ({len(data) if isinstance(data, list) else 'object'})")


def main():
    if "--skip-download" not in sys.argv:
        download()
        download_heatmaps()
    items = {i["class_name"]: i for i in load("items")}
    generic = load("generic-data")
    versions = load("client-versions")

    write("heroes", build_heroes(load("heroes"), items, load("hero-stats")))
    write("items", build_items(load("items"), load("item-stats"), generic))
    write("map", build_map(load("map"), generic))
    write("heatmap", build_heatmap(load("map")["radius"]), compact=True)
    write("patches", build_patches(load("patches")))
    write("economy", {
        "item_price_per_tier": generic.get("item_price_per_tier"),
        "trooper_kill_share": generic.get("trooper_kill_gold_share_frac"),
        "hero_kill_share": generic.get("hero_kill_gold_share_frac"),
        "objective_bounties": generic.get("objective_params"),
        "rejuvenator": generic.get("rejuv_params"),
        "street_brawl": generic.get("street_brawl"),
    })
    write("meta", {
        "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": API,
        "client_version": max(versions) if isinstance(versions, list) and versions else versions,
        "curated_files": sorted(p.name for p in CURATED.glob("*.json")) if CURATED.exists() else [],
    })


if __name__ == "__main__":
    main()
