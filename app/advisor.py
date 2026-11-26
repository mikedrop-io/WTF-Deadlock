"""Item advice for the Items screen: what to buy, upgrade or sell against this enemy team, on this hero.

An item is only suggested if players of your hero actually buy it, so a gun hero isn't told to buy
spirit items just because they resist spirit damage. Then it is scored on:
  - counter: how well it answers what the enemies deal (from data/game/counters.json, built by
    scripts/fetch_counter_data.py): spirit / gun / melee damage share, healing, crowd control.
    What you own or your build already covers lowers the need for more of the same.
  - fit: how often players of your hero buy it
  - matchup: how much more your hero wins with it in games against each of these enemies, compared
    with all its games (Deadlock API item stats, cached for 12 hours in cache/advisor/ in your user folder)
During a match the live scoreboard (what Tab shows) makes this about this game, not the hero:
  - what an enemy bought shifts their gun / spirit split (souls spent on weapon vs spirit items)
  - their real healing per minute replaces the hero's usual healing as the game goes on
  - an enemy ahead on souls and hero damage counts up to FED_WEIGHT times as much, one behind less
An enemy you mark as fed always counts FED_WEIGHT times as much.
"""

import json
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from functools import cache

from app.data import USER, item_lookup, read

API = "https://api.deadlock-api.com/v1/analytics/item-stats"
CACHE = USER / "cache" / "advisor"
CACHE_HOURS = 12
MIN_PICK = 0.02        # bought in at least 2% of your hero's games to count as "fits your hero"
SHRINK = 400           # matchup win-rate gaps from few games are pulled toward 0
TAG_FULL = 30          # counter strength that counts as a full answer (e.g. 30% spirit resist)
COVERED = {"spirit": 60, "gun": 60, "melee": 50, "heal": 35, "cc": 40}   # counter strength you own that
#                        fully answers a threat; anti-heal doesn't stack, so one anti-heal item covers it
PER_THREAT = 2         # at most this many counter suggestions aimed at the same threat
HEAL_NORMAL = 350      # healing per minute most heroes do; more than this is a healing threat
CC_NORMAL = 1.2        # crowd control score of a typical hero (counters.json "cc")
FED_WEIGHT = 3         # a fed enemy counts this many times as much as the others
BUILD_BONUS = .2       # score added to items in the build you're following
ITEM_SHARE = .6         # at most this much of an enemy's gun / spirit split comes from their items...
ITEM_FULL = 9000       # ...reached once they've spent this many souls on weapon + spirit items
HEAL_FULL_MIN = 10     # from this minute, their real healing per minute fully replaces the hero average
LEAD_FULL_MIN = 8      # before this minute, being ahead counts for less (early leads are small and swingy)
BEHIND_WEIGHT = .6     # an enemy far behind counts this much
TIERS_BY_MINUTE = [(8, {1, 2}), (16, {1, 2, 3}), (25, {2, 3, 4}), (10**9, {3, 4, 5})]


@cache
def counters():
    return read("game", "counters.json")


def item_stats(hero_id, enemy_id=None):
    """Per-item wins/matches for a hero, optionally only in games against one enemy hero."""
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / f"{hero_id}-{enemy_id or 'all'}.json"
    if path.exists() and time.time() - path.stat().st_mtime < CACHE_HOURS * 3600:
        return json.loads(path.read_text(encoding="utf-8"))
    url = f"{API}?hero_id={int(hero_id)}" + (f"&enemy_hero_ids={int(enemy_id)}" if enemy_id else "")
    req = urllib.request.Request(url, headers={"User-Agent": "wtf-deadlock/0.1"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        rows = {str(r["item_id"]): {"w": r["wins"], "n": r["matches"]} for r in json.loads(resp.read())}
    path.write_text(json.dumps(rows), encoding="utf-8")
    return rows


def profile(e, row=None, minute=None):
    """What one enemy does: the hero's usual profile (counters.json), moved toward what this player
    actually does in this match when the live scoreboard row is known."""
    base = counters()["heroes"].get(str(e))
    if not base:
        return None
    p = dict(base, from_items=False)
    if not row:
        return p
    items = item_lookup()
    spent = {"weapon": 0, "spirit": 0}
    for i in row.get("items") or []:
        it = items.get(int(i))
        if it and it["type"] == "upgrade" and it["slot"] in spent:
            spent[it["slot"]] += it["cost"] or 0
    offense = spent["weapon"] + spent["spirit"]
    if offense:
        k = ITEM_SHARE * min(1, offense / ITEM_FULL)
        both = p["gun"] + p["spirit"]   # melee stays as the hero does it
        gun = (1 - k) * p["gun"] + k * both * spent["weapon"] / offense
        p["gun"], p["spirit"] = round(gun, 3), round(both - gun, 3)
        p["from_items"] = max(("gun", "spirit"), key=p.get) != max(("gun", "spirit"), key=base.get)
    if minute and minute >= 3 and row.get("healing") is not None:
        k = min(1, minute / HEAL_FULL_MIN)
        p["heal_pm"] = round((1 - k) * p["heal_pm"] + k * row["healing"] / minute)
    return p


def lead_weights(enemy_ids, live, fed, minute):
    """How much each enemy counts: more when ahead of the match on souls and hero damage, less when
    behind. Marked as fed always counts at least FED_WEIGHT."""
    rows = [r for r in live.values() if r]
    avg = {k: sum(r.get(k) or 0 for r in rows) / len(rows) if rows else 0 for k in ("souls", "damage")}
    early = min(1, (minute or 0) / LEAD_FULL_MIN)
    weight = {}
    for e in enemy_ids:
        r, w = live.get(e), 1
        if r and avg["souls"] > 0:
            ratio = (r.get("souls") or 0) / avg["souls"]
            if avg["damage"] > 0:
                ratio = .6 * ratio + .4 * (r.get("damage") or 0) / avg["damage"]
            w = 1 + (ratio - 1) * 4 if ratio >= 1 else 1 - (1 - ratio) * 1.5   # 1.25x -> 2, 1.5x -> 3
            w = 1 + (min(FED_WEIGHT, max(BEHIND_WEIGHT, w)) - 1) * early
        weight[e] = round(max(w, FED_WEIGHT) if e in fed else w, 2)
    return weight


def threats(enemy_ids, names, profiles, weight):
    """How hard the enemy team leans on each damage type, healing and crowd control (0..1 each),
    plus which enemies are behind it, for the reasons shown on each suggestion."""
    profs = [(names.get(e, "?"), profiles.get(e), weight.get(e, 1)) for e in enemy_ids]
    profs = [(n, p, w) for n, p, w in profs if p]
    if not profs:
        return {}, {}
    total = sum(w for *_, w in profs)
    pressure = {t: sum(p[t] * w for _, p, w in profs) / total for t in ("gun", "spirit", "melee")}
    pressure["heal"] = min(1, sum(max(0, p["heal_pm"] - HEAL_NORMAL) * w for _, p, w in profs) / 1000)
    # Most heroes have a slow or a stun; only a team with more than usual makes it a threat.
    pressure["cc"] = min(1, max(0, sum(p["cc"] * w for _, p, w in profs) / total - CC_NORMAL) / CC_NORMAL)

    def ranked(tag, cutoff):   # enemies who count most first, then by how much they lean on it
        return [n for n, p, w in sorted(profs, key=lambda x: (-x[2], -x[1][tag])) if p[tag] >= cutoff][:3]
    who = {"spirit": ranked("spirit", .6), "gun": ranked("gun", .45), "melee": ranked("melee", .25),
           "heal": ranked("heal_pm", HEAL_NORMAL + 100), "cc": ranked("cc", 2)}
    return {k: round(v, 3) for k, v in pressure.items()}, who


REASON = {
    "spirit": "Cuts spirit damage, the main threat from {who}",
    "gun": "Cuts gun damage, the main threat from {who}",
    "melee": "Cuts melee damage, a big threat from {who}",
    "heal": "Anti-heal against {who}",
    "cc": "Resists stuns and slows from {who}",
}
COVER = {"spirit": "spirit damage", "gun": "gun damage", "melee": "melee damage", "heal": "anti-heal",
         "cc": "stuns and slows"}


def coverage(item_ids):
    """How much of each threat the given items already answer (sum of their counter strengths)."""
    cov = {}
    for i in item_ids:
        for tag, v in counters()["items"].get(str(i), {}).get("tags", {}).items():
            cov[tag] = cov.get(tag, 0) + v
    return cov


def typical_souls(minute):
    """Median souls of a ranked player at this game minute (counters.json souls curve)."""
    curve = sorted((int(m), v) for m, v in counters().get("souls_curve", {}).items())
    if minute is None or len(curve) < 2:
        return None
    for (m0, v0), (m1, v1) in zip(curve, curve[1:]):
        if minute <= m1:
            return v0 + (v1 - v0) * max(0, minute - m0) / (m1 - m0)
    return curve[-1][1]


def play_tips(pressure, who, fed, names, minute, profiles=None):
    """A few plain rules of thumb for this matchup. Not from match data, so kept short and general."""
    tips = []
    for e, souls in fed.items():
        name, prof = names.get(e, "That hero"), (profiles or {}).get(e) or counters()["heroes"].get(str(e), {})
        normal = typical_souls(minute)
        if souls and normal and souls / normal >= 1.15:
            ahead = f" ({souls:,} souls, about {souls / normal:.1f}× a typical player at {int(minute)}:00)"
        else:
            ahead = f" ({souls:,} souls)" if souls else ""
        tips.append(f"{name} is fed{ahead}. Don't fight them alone: stay with your team, and take objectives "
                    f"on the far side of the map when they show up somewhere else.")
        kind = max(("gun", "spirit", "melee"), key=lambda t: prof.get(t, 0)) if prof else None
        tips.append({
            "gun": f"{name} kills mostly with their gun: fight around corners and cover, and close the gap "
                   f"or back off rather than trading shots in the open.",
            "spirit": f"{name} kills mostly with abilities: wait for them to use their big abilities before "
                      f"you commit, and spread out against area damage.",
            "melee": f"{name} wants to get close: keep your distance, and parry their heavy melee.",
        }.get(kind, ""))
    if pressure.get("heal", 0) >= .5 and who.get("heal"):
        tips.append(f"{', '.join(who['heal'])} heal a lot, so long fights favor them. Get anti-heal and fight in short bursts.")
    if pressure.get("cc", 0) >= .4 and who.get("cc"):
        tips.append(f"{', '.join(who['cc'])} have lots of crowd control: don't bunch up, and hold an escape "
                    f"or Unstoppable for their stun.")
    return [t for t in tips if t][:4]


PER_ENEMY = 3          # items shown under each enemy
MIN_VS_GAMES = 300     # matchup win rates from fewer games than this are too noisy to show
SHORT = {"spirit": "Spirit resist", "gun": "Bullet resist", "melee": "Melee resist", "heal": "Anti-heal",
         "cc": "Stun & slow resist"}


def enemy_threats(p):
    """What one enemy does (a profile()), 0..1 per threat (same scale as threats() for a whole team)."""
    if not p:
        return {}
    return {"gun": p["gun"], "spirit": p["spirit"], "melee": p["melee"],
            "heal": min(1, max(0, p["heal_pm"] - HEAL_NORMAL) / 400),
            "cc": min(1, max(0, p["cc"] - CC_NORMAL) / CC_NORMAL)}


def enemy_column(e, heroes, stats, buyable, vs, offset, have, planned, prof=None):
    """One enemy: what they kill with, and the few items that answer them best for your hero."""
    pressure = enemy_threats(prof)
    label = [{"spirit": "Spirit damage", "gun": "Gun damage", "melee": "Melee damage"}[max(
        ("spirit", "gun", "melee"), key=lambda t: pressure.get(t, 0))]] if pressure else []
    if label and prof.get("from_items"):
        label[0] += " (their items)"   # what they bought differs from how the hero is usually played
    label += [x for t, x in (("heal", "Heals a lot"), ("cc", "Lots of stuns")) if pressure.get(t, 0) >= .35]
    rows = vs.get(e, {})
    counter_picks, lift_picks = [], []
    for x in buyable:
        iid = str(x["id"])
        tags = counters()["items"].get(iid, {}).get("tags", {})
        hits = sorted(((t, pressure.get(t, 0) * min(v / TAG_FULL, 1.25) * max(0, 1 - have.get(t, 0) / COVERED[t]))
                       for t, v in tags.items()), key=lambda h: -h[1])
        counter = sum(v for _, v in hits)
        r, ref = rows.get(iid), stats.get(iid)
        lift = 0
        if r and r["n"] >= MIN_VS_GAMES and ref and ref["n"]:   # how much more your hero wins with it vs this enemy
            lift = (r["w"] / r["n"] - ref["w"] / ref["n"] - offset.get(e, 0)) * r["n"] / (r["n"] + SHRINK)
        card = {"id": x["id"], "name": x["name"], "image": x["image"], "tier": x["tier"], "cost": x["cost"],
                "slot": x["slot"], "in_build": x["in_build"]}
        if counter >= .1 and hits[0][1] >= .1:
            fit = counter * (.5 + .5 * min(x["pick"] / .3, 1)) + (BUILD_BONUS if iid in planned else 0)
            counter_picks.append((fit, {**card, "why": SHORT[hits[0][0]]}))
        if lift >= .005 and x["pick"] >= .05:
            lift_picks.append((lift + (BUILD_BONUS / 20 if iid in planned else 0),
                               {**card, "why": f"+{lift * 100:.1f}% wins vs them"}))
    # One item that answers what they do, then the items your hero wins more with against them.
    picks = [c for _, c in sorted(counter_picks, key=lambda c: -c[0])[:1]]
    for _, c in sorted(lift_picks, key=lambda c: -c[0]):
        if len(picks) < PER_ENEMY and all(c["id"] != p["id"] for p in picks):
            picks.append(c)
    for _, c in sorted(counter_picks, key=lambda c: -c[0])[1:]:   # too little matchup data: more counters
        if len(picks) < PER_ENEMY and all(c["id"] != p["id"] for p in picks):
            picks.append(c)
    return {"id": e, "name": heroes.get(e, "?"), "threat": label, "items": picks}


# What to look for in an item against one fed enemy, by what they do (enemy_threats).
CONSIDER = {
    "spirit": ("Most of their damage comes from abilities", "look for Spirit resist"),
    "gun": ("Most of their damage comes from their gun", "look for Bullet resist"),
    "melee": ("They fight up close with melee", "look for Melee resist, and parry their heavy melee"),
    "heal": ("They heal a lot", "add Anti-heal so your damage sticks"),
    "cc": ("They stun and slow a lot", "look for Debuff resist or an Unstoppable item"),
}


def focus_card(e, heroes, column, have, owned, minute, prof=None):
    """For an enemy marked as fed: what makes them dangerous, what to look for in an item, what to buy
    first, and how to play against them."""
    items = item_lookup()
    pressure = enemy_threats(prof)
    main = max(("spirit", "gun", "melee"), key=lambda t: pressure.get(t, 0)) if pressure else None
    kinds = ([main] if main else []) + [t for t in ("heal", "cc") if pressure.get(t, 0) >= .35]
    consider = []
    for t in kinds:
        what, look = CONSIDER[t]
        tag = "melee" if t == "melee" else t
        mine = [items[int(i)]["name"] for i in sorted(owned)
                if int(i) in items and counters()["items"].get(i, {}).get("tags", {}).get(tag, 0) >= 10]
        done = have.get(tag, 0) >= COVERED[tag]
        consider.append({"threat": t, "text": f"{what}: {look}.",
                         "have": mine[:2], "covered": done})
    tips = play_tips({}, {}, {e: 0}, heroes, minute, {e: prof})[1:2]   # the line about how they kill
    return {"id": e, "name": heroes.get(e, "?"), "consider": consider, "items": column["items"],
            "tips": ["Don't fight them alone: stay with your team, and take objectives on the far side "
                     "of the map when they show up somewhere else."] + tips}


def advise(hero_id, enemy_ids, owned_ids=(), minute=None, build_ids=(), fed=None, live=None):
    """fed: {enemy hero id: souls, 0 if unknown} for enemies marked as fed.
    live: the live scoreboard, {hero id: {souls, damage, healing, items}} for every player in the match.
    build_ids: items in the build you're following. Suggestions already in it are called out."""
    items = item_lookup()
    heroes = {h["id"]: h["name"] for h in read("game", "heroes.json")}
    hero = heroes.get(int(hero_id), "your hero")
    enemy_ids = [int(e) for e in enemy_ids][:6]
    fed = {int(e): int(s or 0) for e, s in (fed or {}).items() if int(e) in enemy_ids}
    owned = {str(i) for i in owned_ids}
    planned = {str(i) for i in build_ids} - owned
    live = {int(h): r for h, r in (live or {}).items() if r}
    profiles = {e: profile(e, live.get(e), minute) for e in enemy_ids}
    weight = lead_weights(enemy_ids, live, fed, minute)
    pressure, who = threats(enemy_ids, heroes, profiles, weight)

    with ThreadPoolExecutor(max_workers=7) as pool:
        base = pool.submit(item_stats, hero_id)
        vs = dict(zip(enemy_ids, pool.map(lambda e: item_stats(hero_id, e), enemy_ids)))
        base = base.result()
    total = max((r["n"] for r in base.values()), default=0) or 1   # most-bought item ~ all games

    def gap(row, ref):
        return row["w"] / row["n"] - ref["w"] / ref["n"]

    # Your hero may simply win less against an enemy; only what an item adds beyond that counts.
    offset = {}
    for e, rows in vs.items():
        both = [(rows[i], base[i]) for i in rows if i in base and rows[i]["n"]]
        n = sum(r["n"] for r, _ in both)
        offset[e] = sum(gap(r, b) * r["n"] for r, b in both) / n if n else 0

    # Items you can't usefully buy: owned, and the lower tiers your owned items were built from.
    built_from = {str(c) for o in owned for c in counters()["items"].get(o, {}).get("from", [])}
    tiers = next((t for limit, t in TIERS_BY_MINUTE if minute is not None and minute < limit), None)
    # Builds list many optional items, so only what you've bought counts as already answering a threat;
    # build items are preferred over other items that do the same job (BUILD_BONUS).
    have = coverage(owned)

    def evaluate(iid):
        it, row, cdata = items.get(int(iid)), base.get(iid), counters()["items"].get(iid, {})
        if not it or it["type"] != "upgrade" or not row:
            return None
        pick = row["n"] / total
        gaps = []
        for e, rows in vs.items():
            r = rows.get(iid)
            if r and r["n"]:
                gaps.append((gap(r, row) - offset[e]) * r["n"] / (r["n"] + SHRINK) * weight[e])
        lift = sum(gaps) / sum(weight.values()) if enemy_ids else 0
        hits = []
        for t, v in cdata.get("tags", {}).items():
            # what your other items (owned + build) already do against this threat
            already = have.get(t, 0) - (v if iid in owned else 0)
            hits.append((t, pressure.get(t, 0) * min(v / TAG_FULL, 1.25) * max(0, 1 - already / COVERED[t])))
        hits.sort(key=lambda x: -x[1])
        counter = sum(v for _, v in hits)
        reasons = [REASON[t].format(who=", ".join(who[t])) for t, v in hits if v >= .12 and who.get(t)][:2]
        reasons.append(f"{hero} players buy it in {pick:.0%} of games")
        if abs(lift) >= .005 and enemy_ids:
            reasons.append(f"{hero} wins {abs(lift) * 100:.1f}% {'more' if lift > 0 else 'less'} often with it against these heroes")
        return {"id": int(iid), "name": it["name"], "tier": it["tier"], "slot": it["slot"], "cost": it["cost"],
                "threat": hits[0][0] if hits and hits[0][1] > 0 else None,
                "image": it["image"], "pick": round(pick, 3), "lift": round(lift, 4), "counter": round(counter, 3),
                "score": round(counter * (.5 + .5 * min(pick / .3, 1)) + 2 * lift + (BUILD_BONUS if iid in planned else 0), 4),
                "reasons": reasons, "in_build": iid in planned}

    pool_ids = [iid for iid, r in base.items() if r["n"] / total >= MIN_PICK] + [i for i in planned if i in base]
    shop = [x for x in map(evaluate, dict.fromkeys(pool_ids)) if x]
    buyable = [x for x in shop if str(x["id"]) not in owned and str(x["id"]) not in built_from
               and (tiers is None or x["tier"] in tiers)]

    counter_picks, per = [], {}
    for x in sorted((x for x in buyable if x["counter"] >= .15), key=lambda x: -x["score"]):
        if per.get(x["threat"], 0) < PER_THREAT and len(counter_picks) < 4:
            counter_picks.append(x)
            per[x["threat"]] = per.get(x["threat"], 0) + 1
    taken = {x["id"] for x in counter_picks}
    matchup_picks = sorted((x for x in buyable if x["id"] not in taken and x["lift"] >= .01 and x["pick"] >= .05),
                           key=lambda x: -x["lift"])[:3]
    upgrades = []
    for o in owned:
        for into in counters()["items"].get(o, {}).get("into", []):
            x = next((s for s in shop if s["id"] == into and str(into) not in owned), None)
            if x:
                upgrades.append({**x, "from": items.get(int(o), {}).get("name"), "from_id": int(o)})
    upgrades.sort(key=lambda x: (not x["in_build"], -x["score"]))
    # With a full inventory, the owned item doing the least against this team is the one to swap.
    sell = None
    owned_eval = [x for x in map(evaluate, owned) if x]
    if len(owned) >= 10 and owned_eval:
        sell = min(owned_eval, key=lambda x: (x["tier"] or 0, x["score"]))
    per_enemy = [enemy_column(e, heroes, base, buyable, vs, offset, have, planned, profiles[e]) for e in enemy_ids]
    for c in per_enemy:
        c["weight"] = weight[c["id"]]
    focus = [focus_card(e, heroes, next(c for c in per_enemy if c["id"] == e), have, owned, minute, profiles[e])
             for e in fed]
    # Threats your items already answer, so you can see why nothing more is suggested for them.
    covered = []
    for t, label in COVER.items():
        if pressure.get(t, 0) >= (.15 if t in ("heal", "cc") else .3) and have.get(t, 0) >= TAG_FULL * .6:
            names = [items[int(i)]["name"] for i in sorted(owned)
                     if int(i) in items and counters()["items"].get(i, {}).get("tags", {}).get(t, 0) >= 10]
            covered.append({"threat": label, "items": names[:3]})
    return {"hero": hero, "pressure": pressure, "who": who, "counter": counter_picks, "matchup": matchup_picks,
            "upgrades": upgrades[:3], "sell": sell, "tiers": sorted(tiers) if tiers else None, "covered": covered,
            "per_enemy": per_enemy, "focus": focus,
            "tips": play_tips(pressure, who, fed, heroes, minute, profiles), "live": bool(live), "fed": [heroes.get(e) for e in fed],
            "games": total, "data_days": counters().get("days")}
