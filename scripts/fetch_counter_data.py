"""Build the data the Items screen uses to suggest counter items.

Heroes: what kind of threat each one is, from the last 14 days of ranked matches (Deadlock API SQL):
  - gun / melee / spirit: share of their kills by bullets, melee, and everything else (abilities)
  - heal_pm: healing on themselves per minute
  - cc: how much crowd control their abilities have (stuns, sleeps, lifts... count 1, slows 0.3)
Items: what each shop item counters, from its stats in the game files:
  - spirit / gun / melee: how much it cuts that damage (resists, reflect, silence, enemy power cuts)
  - heal: anti-heal strength;  cc: debuff resist / immunity
  - which items it builds from and into, for upgrade suggestions
Souls curve: typical souls at each game minute, to tell how far ahead a fed enemy is.
Writes data/game/counters.json.   Usage: python scripts/fetch_counter_data.py   (about 1 minute)
"""

import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw" / "deadlock-api"
OUT = ROOT / "data" / "game" / "counters.json"
API = "https://api.deadlock-api.com"
DAYS = 14

HARD_CC = re.compile(r"^(StunDuration|ImmobilizeDuration|SleepDuration|SilenceDuration|HexDuration|LiftDuration|"
                     r"EnemyLiftDuration|LiftHeight|PullDuration|TetherDuration|PetrifyDamage|InitialFreezeTime)$")
SLOW = re.compile(r"Slow(Percent|Pct|Amount)?$|SlowPercent|SlowDuration", re.I)

# item property -> (counter tag, weight). Enemy-side penalties are negative in the files, so abs() is used.
ITEM_PROPS = {
    "TechResist": ("spirit", 1), "TechResistBelowThreshold": ("spirit", .5), "BuffTechResist": ("spirit", .5),
    "SpiritDamageReflectedPct": ("spirit", .6), "SpiritDamageReductionProc": ("spirit", .4),
    "TechPowerReduction": ("spirit", .6), "SilenceDuration": ("spirit", 8), "SpellParryDuration": ("spirit", 30),
    "BulletResist": ("gun", 1), "BulletResistBelowThreshold": ("gun", .5), "BuffBulletResist": ("gun", .5),
    "BulletResistPerStack": ("gun", 5), "DeflectionPercent": ("gun", .8), "FireRateSlow": ("gun", .6),
    "MeleeResistPercent": ("melee", 1), "ParryCooldownReduction": ("melee", 5), "LightMeleeReduction": ("melee", .5),
    "HealAmpReceivePenaltyPercent": ("heal", 1),
    "StatusResistancePercent": ("cc", 1), "StatusImmuneDuration": ("cc", 10), "SlowResistancePercent": ("cc", .4),
}
SHARED = {"OutgoingDamagePenaltyPercent": .6}   # cuts all enemy damage: counts for gun, spirit and melee
# Actives the stats don't describe: Unstoppable makes you immune to crowd control.
EXTRA = {"Unstoppable": {"cc": 40}, "Divine Barrier": {"cc": 15}}


def num(v):
    try:
        return float(str(v).rstrip("ms%"))
    except (TypeError, ValueError):
        return 0.0


def sql(query):
    """The SQL endpoint allows 2 requests a minute; wait and retry when rate limited."""
    for _ in range(5):
        url = f"{API}/v1/sql?" + urllib.parse.urlencode({"query": query})
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "wtf-deadlock/0.1"})
            with urllib.request.urlopen(req, timeout=180) as resp:
                return json.loads(resp.read())
        except urllib.error.HTTPError as e:
            if e.code != 429:
                raise RuntimeError(e.read().decode()[:300]) from e
            wait = json.loads(e.read()).get("error", {}).get("quota", {}).get("next_request_in", 30)
            print(f"  rate limited, waiting {wait}s")
            time.sleep(wait + 1)
    raise RuntimeError("SQL endpoint kept rate limiting")


def hero_threats(raw_heroes, abilities):
    since = (datetime.now(timezone.utc) - timedelta(days=DAYS)).strftime("%Y-%m-%d")
    rows = sql(f"""SELECT hero_id, count(*) AS n, sum(kills) AS k,
        sum(list_last("stats.bullet_kills")) AS bk, sum(list_last("stats.melee_kills")) AS mk,
        avg(list_last("stats.self_healing") * 60.0 / duration_s) AS heal_pm
        FROM match_player WHERE start_time > TIMESTAMP '{since}' AND match_mode = 'Ranked' AND duration_s > 900
        GROUP BY hero_id""")
    stats = {r["hero_id"]: r for r in rows}
    out = {}
    for h in raw_heroes:
        cc = 0.0
        for slot in ("signature1", "signature2", "signature3", "signature4"):
            props = (abilities.get(h["items"].get(slot)) or {}).get("properties") or {}
            live = [k for k, v in props.items() if num(v.get("value"))]
            cc += 1 if any(HARD_CC.match(k) for k in live) else .3 if any(SLOW.search(k) for k in live) else 0
        s = stats.get(h["id"])
        if not s or not s["k"]:
            continue
        k = s["k"]
        out[str(h["id"])] = {"gun": round(s["bk"] / k, 3), "melee": round(s["mk"] / k, 3),
                             "spirit": round((k - s["bk"] - s["mk"]) / k, 3),
                             "heal_pm": round(s["heal_pm"]), "cc": round(cc, 1), "matches": s["n"]}
    return out


def souls_curve():
    """Median souls of ranked players at the end of games of each length (5-minute steps), a stand-in
    for "typical souls at minute X" used to say how far ahead a fed enemy is."""
    since = (datetime.now(timezone.utc) - timedelta(days=7)).strftime("%Y-%m-%d")
    rows = sql(f"""SELECT round(duration_s / 300) * 5 AS minute, count(*) AS n, round(median(net_worth)) AS median
        FROM match_player WHERE start_time > TIMESTAMP '{since}' AND match_mode = 'Ranked'
        GROUP BY minute HAVING count(*) > 500 ORDER BY minute""")
    return {str(int(r["minute"])): int(r["median"]) for r in rows if r["minute"]}


def item_counters(raw_items):
    by_class = {x["class_name"]: x for x in raw_items}
    shop = [x for x in raw_items if x.get("type") == "upgrade" and x.get("shopable")]
    out = {}
    for x in shop:
        props = x.get("properties") or {}
        tags = {}
        for p, (tag, w) in ITEM_PROPS.items():
            if v := abs(num((props.get(p) or {}).get("value"))):
                tags[tag] = tags.get(tag, 0) + v * w
        if v := abs(num((props.get("OutgoingDamagePenaltyPercent") or {}).get("value"))):
            for tag in ("gun", "spirit", "melee"):
                tags[tag] = tags.get(tag, 0) + v * SHARED["OutgoingDamagePenaltyPercent"]
        for tag, v in EXTRA.get(x["name"], {}).items():
            tags[tag] = tags.get(tag, 0) + v
        builds_from = [by_class[c]["id"] for c in x.get("component_items") or [] if c in by_class]
        out[str(x["id"])] = {"name": x["name"], "tags": {k: round(v, 1) for k, v in tags.items()},
                             "from": builds_from}
    for iid, item in out.items():   # reverse links: what each item upgrades into
        for c in item["from"]:
            if str(c) in out:
                out[str(c)].setdefault("into", []).append(int(iid))
    return out


def main():
    raw_items = json.loads((RAW / "items.json").read_text(encoding="utf-8"))
    raw_heroes = [h for h in json.loads((RAW / "heroes.json").read_text(encoding="utf-8"))
                  if h.get("player_selectable") and not h.get("disabled")]
    abilities = {x["class_name"]: x for x in raw_items if x.get("type") == "ability"}
    print("Hero threats from ranked matches...")
    heroes = hero_threats(raw_heroes, abilities)
    items = item_counters(raw_items)
    print("Typical souls by game minute...")
    try:
        curve = souls_curve()
    except Exception as exc:   # optional: keep the last curve if the SQL endpoint is busy
        print(f"  skipped ({exc})")
        curve = json.loads(OUT.read_text(encoding="utf-8")).get("souls_curve", {}) if OUT.exists() else {}
    OUT.write_text(json.dumps({"generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                               "days": DAYS, "heroes": heroes, "items": items, "souls_curve": curve},
                              indent=1), encoding="utf-8")
    print(f"Wrote {OUT.relative_to(ROOT)}: {len(heroes)} heroes, {len(items)} items "
          f"({sum(1 for i in items.values() if i['tags'])} with counter stats)")


if __name__ == "__main__":
    sys.exit(main())
