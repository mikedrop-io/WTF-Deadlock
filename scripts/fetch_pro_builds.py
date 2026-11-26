"""Build "pro builds": what the top-ranked players on each hero actually buy and how they skill.

For every hero: take the leaderboard #1s from each region (then #2s, ...), keep the first 3 players
with enough recent matches on that hero, and turn their match stats into a build. Valve has no hero
leaderboard yet for the newest heroes; for those, the highest-ranked players in top-rank (Eternus,
badge 111+) matches on the hero stand in.
  - items grouped by phase from the average buy time (early < 10:00, mid < 22:00, late after)
  - core (bought in 60%+ of their games), flex (35-60%), situational (20-35%); rarer items dropped
  - their most-played ability point order
Same source deadlocklabs.gg uses (the Deadlock API), so it refreshes with each patch.
Writes data/game/pro_builds.json.   Usage: python scripts/fetch_pro_builds.py [--missing]
--missing keeps the existing file and only fills heroes that have no pro builds yet.
--fix-skills refills empty skill orders in the existing file.
"""

import json
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from app import buildconv  # noqa: E402
from app.data import read  # noqa: E402

API = "https://api.deadlock-api.com"
OUT = ROOT / "data" / "game" / "pro_builds.json"
REGIONS = ["NAmerica", "Europe", "Asia", "SAmerica", "Oceania"]
PER_HERO = 3
MIN_MATCHES = 15        # recent matches on the hero needed for a trustworthy build
MAX_RANK = 10           # look this far down each regional leaderboard
PHASES = [("Early game", "Lane phase · 0:00–10:00", 600), ("Mid game", "Objective spikes · 10:00–22:00", 1320),
          ("Late game", "Power timings · 22:00+", 10**9)]
ROLES = [(0.60, "Core"), (0.35, "Flex"), (0.20, "Situational")]
ANALYTICS_GAP_S = 0.35  # analytics endpoints share a 200 requests/minute limit


def get(path, analytics=False):
    for attempt in range(4):
        try:
            req = urllib.request.Request(API + path, headers={"User-Agent": "wtf-deadlock/0.1"})
            with urllib.request.urlopen(req, timeout=60) as resp:
                data = json.loads(resp.read())
            if analytics:
                time.sleep(ANALYTICS_GAP_S)
            return data
        except urllib.error.HTTPError as e:
            if e.code == 429:
                time.sleep(15 * (attempt + 1))   # rate limited: back off and retry
                continue
            if e.code == 404:
                return []
            raise
    raise RuntimeError(f"gave up on {path}")


def fmt(s):
    s = int(round(s))
    return f"{s // 60}:{s % 60:02d}"


def player_items(hero_id, account_id, upgrades):
    rows = [r for r in get(f"/v1/analytics/item-stats?hero_id={hero_id}&account_id={account_id}", analytics=True)
            if r["item_id"] in upgrades]
    total = max((r["matches"] for r in rows), default=0)   # starting items are bought nearly every game
    return rows, total


def skill_steps(order):
    """Ability-order stats list one ability per point: first point unlocks it, the next three upgrade it."""
    seen, steps = {}, []
    for ability_id in order:
        n = seen.get(ability_id, 0)
        if n > 3:
            continue
        seen[ability_id] = n + 1
        name = buildconv.item_name(ability_id)
        steps.append({"ability": name, "kind": "unlock"} if n == 0 else {"ability": name, "kind": "upgrade", "tier": n})
    return steps


def skill_orders(hero_id, account_id):
    # min_matches=1: the API skips orders used fewer than 10 times by default, and pros vary theirs slightly.
    return get(f"/v1/analytics/ability-order-stats?hero_id={hero_id}&account_id={account_id}&min_matches=1", analytics=True)


def fix_skills():
    """Refill skill orders on an existing file (for builds fetched before min_matches=1)."""
    data = json.loads(OUT.read_text(encoding="utf-8"))
    fixed = 0
    for b in data["builds"]:
        if b["ability_order"]:
            continue
        orders = skill_orders(b["hero_id"], b["pro"]["account_id"])
        if orders:
            top = max(orders, key=lambda o: o.get("matches", 0))
            b["ability_order"] = skill_steps(top["abilities"])
            b["skill_order_share"] = round(top["matches"] / sum(o["matches"] for o in orders), 3)
            fixed += 1
    OUT.write_text(json.dumps(data, indent=1, ensure_ascii=False), encoding="utf-8")
    print(f"filled skill orders for {fixed} builds; {sum(1 for b in data['builds'] if not b['ability_order'])} still empty")


def make_build(hero, player, rows, total, orders):
    sections = []
    for title, desc, until in PHASES:
        start = 0 if not sections else PHASES[len(sections) - 1][2]
        items = []
        for r in sorted(rows, key=lambda r: r["avg_buy_time_s"] or 0):
            pick = r["matches"] / total
            role = next((name for cut, name in ROLES if pick >= cut), None)
            t = r["avg_buy_time_s"] or 0
            if role and start <= t < until:
                wr = r["wins"] / r["matches"] if r["matches"] else 0
                items.append({"id": r["item_id"], "name": buildconv.item_name(r["item_id"]), "role": role.lower(),
                              "note": f"{role} · bought in {pick:.0%} of games · around {fmt(t)} · {wr:.0%} win rate",
                              "pick_rate": round(pick, 3), "buy_time_s": round(t), "win_rate": round(wr, 3)})
        if items:
            sections.append({"name": title, "description": desc, "items": items})
    top = max(orders, key=lambda o: o.get("matches", 0)) if orders else None
    wins = max(rows, key=lambda r: r["matches"])
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    return {
        "hero": hero["name"], "hero_id": hero["id"],
        "build_id": f"pro-{player['account_id']}",
        "name": f"{player['name']}'s {hero['name']} (pro)",
        "author": player["name"], "version": None,
        "description": (f"Built from {total} recent matches by {player['name']}, "
                        + (f"#{player['rank']} on the {player['region']} {hero['name']} leaderboard. " if player["region"] != "Eternus"
                           else f"one of the highest-ranked {hero['name']} players in Eternus matches (no official leaderboard yet). ")
                        + "Items are grouped by when they buy them; the note on each says how often."),
        "last_updated": now, "patch_at_last_update": None,
        "pro": {"player": player["name"], "account_id": player["account_id"], "region": player["region"],
                "rank": player["rank"], "matches": total, "win_rate": round(wins["wins"] / wins["matches"], 3)},
        "sections": sections,
        "ability_order": skill_steps(top["abilities"]) if top else [],
        "skill_order_share": round(top["matches"] / sum(o["matches"] for o in orders), 3) if top else None,
        "source": "Top-ranked players on this hero (Deadlock API leaderboards and match stats)",
    }


def eternus_candidates(hero_id):
    """No Valve leaderboard for this hero: rank players by badge in top-rank matches on it."""
    rows = get(f"/v1/analytics/scoreboards/players?hero_id={hero_id}&min_average_badge=111&sort_by=rank"
               f"&sort_direction=desc&min_matches={MIN_MATCHES}&limit={MAX_RANK}", analytics=True)
    return [(r["rank"], "Eternus", {"account_name": buildconv.steam_name(r["account_id"]),
                                    "possible_account_ids": [r["account_id"]]}) for r in rows]


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    heroes = read("game", "heroes.json")
    upgrades = {i["id"] for i in read("raw", "deadlock-api", "items.json") if i.get("type") == "upgrade"}
    builds, summary = [], []
    if "--missing" in sys.argv and OUT.exists():
        builds = json.loads(OUT.read_text(encoding="utf-8"))["builds"]
        have = {b["hero_id"] for b in builds}
        heroes = [h for h in heroes if h["id"] not in have]
        print(f"filling {len(heroes)} heroes without pro builds: {', '.join(h['name'] for h in heroes)}")
    for hero in heroes:
        boards = {region: (get(f"/v1/leaderboard/{region}/{hero['id']}") or {}).get("entries", [])[:MAX_RANK] for region in REGIONS}
        # Rank 1s first (all regions), then rank 2s, ...
        candidates = [(e.get("rank") or rank + 1, region, e) for region, entries in boards.items() for rank, e in enumerate(entries)]
        candidates.sort(key=lambda c: (c[0], REGIONS.index(c[1])))
        if not candidates:
            candidates = eternus_candidates(hero["id"])
        picked = []
        for rank, region, entry in candidates:
            if len(picked) == PER_HERO:
                break
            best = None
            for account_id in (entry.get("possible_account_ids") or [])[:3]:
                rows, total = player_items(hero["id"], account_id, upgrades)
                if total >= MIN_MATCHES and (best is None or total > best[2]):
                    best = (account_id, rows, total)
            if not best:
                continue
            account_id, rows, total = best
            orders = skill_orders(hero["id"], account_id)
            player = {"name": entry.get("account_name") or f"player {account_id}", "account_id": account_id,
                      "region": region, "rank": rank}
            picked.append(make_build(hero, player, rows, total, orders))
        builds += picked
        summary.append(f"{hero['name']}: {len(picked)}")
        print(f"{hero['name']:<14} {len(picked)} pro builds  " + ", ".join(f"{b['author']} ({b['pro']['region']} #{b['pro']['rank']}, {b['pro']['matches']} games)" for b in picked), flush=True)

    OUT.write_text(json.dumps({
        "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "about": "Top 3 leaderboard players per hero with enough recent matches; items and skill order from their match stats.",
        "builds": builds,
    }, indent=1, ensure_ascii=False), encoding="utf-8")
    print(f"\nwrote {len(builds)} pro builds for {len({b['hero_id'] for b in builds})} heroes to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    fix_skills() if "--fix-skills" in sys.argv else main()
