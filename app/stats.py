"""Extra numbers from the public Deadlock API: your profile, the players in your match, a hero's
stats and the meta. Every answer is cached in cache/stats/ in your user folder, so pages open fast
and the API isn't asked twice for the same thing. If the API can't be reached, the last cached
answer is used."""

import hashlib
import json
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from functools import cache

from app.data import USER, read
from app.matches import normalize_account

API = "https://api.deadlock-api.com"
CACHE = USER / "cache" / "stats"
DAY = 86400
REGIONS = {"NAmerica": "North America", "Europe": "Europe", "Asia": "Asia", "SAmerica": "South America", "Oceania": "Oceania"}
REGION_NAMES = {   # the server regions the API reports for a player
    "us_north_central": "US Central", "us_southeast": "US South East", "us_south_central": "US South",
    "us_west": "US West", "us_east": "US East", "europe": "Europe", "eu_west": "Europe West", "eu_east": "Europe East",
    "asia": "Asia", "south_america": "South America", "oceania": "Oceania",
}


def get(path, hours=6, timeout=60):
    """GET an API path, cached for `hours`. Falls back to an older cached copy if the API fails."""
    CACHE.mkdir(parents=True, exist_ok=True)
    file = CACHE / (hashlib.sha1(path.encode()).hexdigest()[:24] + ".json")
    if file.exists() and time.time() - file.stat().st_mtime < hours * 3600:
        return json.loads(file.read_text(encoding="utf-8"))
    try:
        req = urllib.request.Request(API + path, headers={"User-Agent": "wtf-deadlock/0.1"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = json.loads(resp.read())
    except Exception:
        if file.exists():
            return json.loads(file.read_text(encoding="utf-8"))
        raise
    file.write_text(json.dumps(body), encoding="utf-8")
    return body


def safe(fn, *args):
    """Run one part of a page; a part that fails is left out instead of failing the whole page."""
    try:
        return fn(*args)
    except Exception as exc:
        print(f"stats: {getattr(fn, '__name__', fn)} failed: {type(exc).__name__}: {exc}")
        return None


def parallel(**jobs):
    """Run {name: (fn, *args)} at the same time; {name: result or None}."""
    with ThreadPoolExecutor(max_workers=8) as pool:
        futures = {k: pool.submit(safe, *v) for k, v in jobs.items()}
        return {k: f.result() for k, f in futures.items()}


def since(days):
    """A start time rounded to the day, so the cached answer is reused all day."""
    return int(time.time() // DAY * DAY - days * DAY)


def q(**params):
    return urllib.parse.urlencode({k: v for k, v in params.items() if v is not None})


# ---------- ranks ----------

@cache
def rank_table():
    return {r["tier"]: r for r in read("raw", "deadlock-api", "ranks.json")}


def rank_info(badge):
    """A badge number (rank * 10 + subrank) -> name, subrank, colour and picture."""
    if not badge:
        return None
    tier, sub = divmod(int(badge), 10)
    r = rank_table().get(tier)
    if not r:
        return None
    imgs = r.get("images", {})
    return {"badge": badge, "tier": tier, "sub": sub, "name": r["name"], "color": r.get("color"),
            "image": imgs.get(f"small_subrank{sub}_webp") or imgs.get("large_webp") or imgs.get("small_webp")}


def steam_names(ids):
    ids = sorted({int(i) for i in ids if i})
    if not ids:
        return {}
    rows = get("/v1/players/steam?" + q(account_ids=",".join(map(str, ids))), hours=24)
    return {r["account_id"]: {"name": r.get("personaname"), "avatar": r.get("avatarmedium") or r.get("avatar")} for r in rows}


def rank_spread():
    """How many players hold each badge, and the share at or below it."""
    rows = sorted(get("/v1/players/rank/distribution", hours=24), key=lambda r: r["badge"])
    total = sum(r["players"] for r in rows) or 1
    out, below = [], 0
    for r in rows:
        below += r["players"]
        out.append({"badge": r["badge"], "players": r["players"], "share": r["players"] / total, "at_or_below": below / total})
    return out


def hero_row(r):
    games = r.get("matches_played") or 0
    return {"hero_id": r["hero_id"], "games": games, "wins": r.get("wins", 0),
            "kills": r.get("kills", 0), "deaths": r.get("deaths", 0), "assists": r.get("assists", 0),
            "last_played": r.get("last_played"), "souls_min": r.get("networth_per_min"),
            "damage_min": r.get("damage_per_min"), "time_played": r.get("time_played")}


# ---------- you, at a glance (Match History) ----------

def profile(account_id):
    account = normalize_account(account_id)
    parts = parallel(
        rank=(get, f"/v1/players/{account}/rank", 1),
        region=(get, f"/v1/players/{account}/region", 24),
        heroes=(get, "/v1/players/hero-stats?" + q(account_ids=account), 3),
        mates=(get, f"/v1/players/{account}/mate-stats?" + q(min_matches_played=3), 6),
        enemies=(get, f"/v1/players/{account}/enemy-stats?" + q(min_matches_played=3), 6),
        history=(get, f"/v1/players/{account}/match-history", 0.1, 120),
        spread=(rank_spread,),
    )
    out = {"account_id": account}

    r = parts["rank"]
    if r and r.get("badge"):
        last = r.get("last_match") or {}
        out["rank"] = {**rank_info(r["badge"]), "change": last.get("player_rank_desired_progress_change"),
                       "streak": last.get("player_rank_initial_win_streak"),
                       "protection": last.get("player_rank_initial_demotion_protection_games"),
                       "calibration": last.get("player_rank_initial_calibration_games")}
        spread = parts["spread"] or []
        here = next((s for s in spread if s["badge"] == r["badge"]), None)
        if here:
            out["rank"]["ahead_percent"] = round((here["at_or_below"] - here["share"]) * 100, 1)
        out["spread"] = [{**s, "name": (rank_info(s["badge"]) or {}).get("name"), "color": (rank_info(s["badge"]) or {}).get("color")} for s in spread]

    reg = parts["region"]
    if reg and reg.get("region"):
        out["region"] = REGION_NAMES.get(reg["region"], reg["region"].replace("_", " ").title())

    hist = parts["history"] or []
    if hist:
        cutoff = time.time() - 30 * DAY
        recent = [m for m in hist if (m.get("start_time") or 0) >= cutoff]
        won = lambda m: m.get("match_result") == m.get("player_team")
        streak = 0
        for m in hist:
            if streak >= 0 and won(m):
                streak += 1
            elif streak <= 0 and not won(m):
                streak -= 1
            else:
                break
        n = len(recent) or 1
        out["last30"] = {
            "games": len(recent), "wins": sum(won(m) for m in recent),
            "kills": round(sum(m["player_kills"] for m in recent) / n, 1),
            "deaths": round(sum(m["player_deaths"] for m in recent) / n, 1),
            "assists": round(sum(m["player_assists"] for m in recent) / n, 1),
            "souls": round(sum(m["net_worth"] for m in recent) / n),
            "minutes": round(sum(m["match_duration_s"] for m in recent) / n / 60, 1),
            "hours": round(sum(m["match_duration_s"] for m in recent) / 3600, 1),
        }
        out["streak"] = streak
        out["total_games"] = len(hist)

    heroes = sorted((hero_row(r) for r in parts["heroes"] or [] if r.get("matches_played")), key=lambda r: -r["games"])
    out["heroes"] = heroes

    mates = sorted(parts["mates"] or [], key=lambda m: -m["matches_played"])[:12]
    enemies = sorted(parts["enemies"] or [], key=lambda m: -m["matches_played"])[:12]
    names = safe(steam_names, [m["mate_id"] for m in mates] + [e["enemy_id"] for e in enemies]) or {}
    out["mates"] = [{"account_id": m["mate_id"], **names.get(m["mate_id"], {}), "games": m["matches_played"], "wins": m["wins"],
                     "last_match": max(m.get("matches") or [0])} for m in mates]
    out["enemies"] = [{"account_id": e["enemy_id"], **names.get(e["enemy_id"], {}), "games": e["matches_played"], "wins": e["wins"]}
                      for e in enemies]
    return out


def friends_feed(account_ids):
    """The newest match of each of these players (your regular teammates), newest first."""
    ids = [normalize_account(a) for a in account_ids][:8]
    histories = parallel(**{str(a): (get, f"/v1/players/{a}/match-history", 0.25, 60) for a in ids})
    names = safe(steam_names, ids) or {}
    rows = []
    for a in ids:
        for m in (histories.get(str(a)) or [])[:3]:
            rows.append({"account_id": a, "name": names.get(a, {}).get("name"), "match_id": m["match_id"],
                         "hero_id": m["hero_id"], "start_time": m.get("start_time"),
                         "won": m.get("match_result") == m.get("player_team"),
                         "kills": m["player_kills"], "deaths": m["player_deaths"], "assists": m["player_assists"],
                         "souls": m["net_worth"], "duration_s": m["match_duration_s"]})
    return sorted(rows, key=lambda r: -(r["start_time"] or 0))[:15]


# ---------- the players in your match (Match page) ----------

def lobby(accounts, me=None):
    """accounts: {hero_id: account_id} for the players in your match. For each: rank, games and win rate
    on the hero they're playing, their most played hero, and your record with or against them."""
    accounts = {int(h): int(a) for h, a in (accounts or {}).items() if a}
    if not accounts:
        return {"players": {}}
    me = normalize_account(me) if me else None
    ids = ",".join(map(str, sorted(set(accounts.values()))))
    parts = parallel(
        ranks=(get, "/v1/players/rank?" + q(account_ids=ids), 0.5),
        heroes=(get, "/v1/players/hero-stats?" + q(account_ids=ids), 3),
        mates=(get, f"/v1/players/{me}/mate-stats?" + q(min_matches_played=1), 6) if me else (lambda: None,),
        enemies=(get, f"/v1/players/{me}/enemy-stats?" + q(min_matches_played=1), 6) if me else (lambda: None,),
    )
    ranks = {r["account_id"]: r for r in parts["ranks"] or []}
    by_player = {}
    for r in parts["heroes"] or []:
        by_player.setdefault(r["account_id"], []).append(r)
    mates = {m["mate_id"]: m for m in parts["mates"] or []}
    enemies = {e["enemy_id"]: e for e in parts["enemies"] or []}
    out = {}
    for hero_id, account in accounts.items():
        rows = by_player.get(account, [])
        on = next((r for r in rows if r["hero_id"] == hero_id), None)
        main = max(rows, key=lambda r: r.get("matches_played") or 0, default=None)
        total = sum(r.get("matches_played") or 0 for r in rows)
        rk = ranks.get(account) or {}
        with_you, vs_you = mates.get(account), enemies.get(account)
        out[hero_id] = {
            "account_id": account,
            "rank": rank_info(rk.get("badge")),
            "games": total, "wins": sum(r.get("wins") or 0 for r in rows),
            "hero": hero_row(on) if on else None,
            "main": hero_row(main) if main else None,
            "with_you": {"games": with_you["matches_played"], "wins": with_you["wins"]} if with_you else None,
            # their wins against you: the API counts this player's wins, so yours are the rest
            "vs_you": {"games": vs_you["matches_played"], "your_wins": vs_you["matches_played"] - vs_you["wins"]} if vs_you else None,
        }
    return {"players": out}


# ---------- a hero's numbers (Hero page, Stats tab) ----------

def everyone_heroes():
    return get("/v1/analytics/hero-stats?" + q(min_unix_timestamp=since(14)), hours=12)


def bans():
    return get("/v1/analytics/hero-ban-stats?" + q(min_unix_timestamp=since(14)), hours=12)


def swaps():
    return get("/v1/analytics/hero-swap-stats?" + q(min_unix_timestamp=since(14)), hours=12)


def meta_rows():
    """Every hero: win rate, pick rate, ban rate, swaps, from the last two weeks."""
    parts = parallel(stats=(everyone_heroes,), bans=(bans,), swaps=(swaps,))
    stats = parts["stats"] or []
    total_matches = sum(r["matches"] for r in stats) / 12 or 1
    ban = {r["hero_id"]: r for r in parts["bans"] or []}
    swap = {r["hero_id"]: r for r in parts["swaps"] or []}
    rows = []
    for r in stats:
        games = r["matches"] or 1
        b, s = ban.get(r["hero_id"]), swap.get(r["hero_id"])
        rows.append({
            "hero_id": r["hero_id"], "games": r["matches"], "win_rate": r["wins"] / games,
            "pick_rate": r["matches"] / total_matches,
            "ban_rate": b["bans"] / b["matches"] if b and b.get("matches") else None,
            "kills": r["total_kills"] / games, "deaths": r["total_deaths"] / games, "assists": r["total_assists"] / games,
            "souls": r["total_net_worth"] / games, "damage": r["total_player_damage"] / games,
            "accuracy": r["total_shots_hit"] / max(1, r["total_shots_hit"] + r["total_shots_missed"]),
            "swapped_in": s["swapped_in"] / s["matches"] if s and s.get("matches") else None,
            "swapped_away": s["swapped_away"] / s["pregame_picks"] if s and s.get("pregame_picks") else None,
        })
    return rows


def wr(wins, games):
    return wins / games if games else None


def hero_stats(hero_id):
    hero_id = int(hero_id)
    t = since(14)
    parts = parallel(
        meta=(meta_rows,),
        synergy=(get, "/v1/analytics/hero-synergy-stats?" + q(min_unix_timestamp=t, min_matches=200), 12),
        counters=(get, "/v1/analytics/hero-counter-stats?" + q(min_unix_timestamp=t, min_matches=200), 12),
        max_first=(get, "/v1/analytics/ability-max-first-stats?" + q(hero_id=hero_id, min_unix_timestamp=t), 12),
        pairs=(get, "/v1/analytics/item-permutation-stats?" + q(hero_id=hero_id, comb_size=2, min_unix_timestamp=t, min_matches=300), 12),
        flow=(get, "/v1/analytics/item-flow-stats?" + q(hero_ids=hero_id, min_unix_timestamp=t), 12, 90),
        players=(get, "/v1/analytics/scoreboards/players?" + q(hero_id=hero_id, sort_by="wins", min_matches=20, limit=10, min_unix_timestamp=since(30)), 12),
    )
    out = {"hero_id": hero_id}
    meta = parts["meta"] or []
    row = next((r for r in meta if r["hero_id"] == hero_id), None)
    if row:
        out["overview"] = row
        out["ranks"] = {k: 1 + sum(1 for r in meta if (r[k] or 0) > (row[k] or 0)) for k in ("win_rate", "pick_rate", "ban_rate")}
        out["hero_count"] = len(meta)

    syn = []
    for r in parts["synergy"] or []:
        if hero_id in (r["hero_id1"], r["hero_id2"]):
            other = r["hero_id2"] if r["hero_id1"] == hero_id else r["hero_id1"]
            syn.append({"hero_id": other, "games": r["matches_played"], "win_rate": wr(r["wins"], r["matches_played"])})
    syn.sort(key=lambda r: -r["win_rate"])
    out["partners"] = {"best": syn[:5], "worst": syn[-5:][::-1]} if syn else None

    vs = [{"hero_id": r["enemy_hero_id"], "games": r["matches_played"], "win_rate": wr(r["wins"], r["matches_played"])}
          for r in parts["counters"] or [] if r["hero_id"] == hero_id]
    vs.sort(key=lambda r: r["win_rate"])
    out["matchups"] = {"hardest": vs[:5], "easiest": vs[-5:][::-1]} if vs else None

    mf = [{"ability_id": r["ability_id"], "games": r["matches"], "win_rate": wr(r["wins"], r["matches"])}
          for r in parts["max_first"] or [] if r.get("matches")]
    total = sum(r["games"] for r in mf) or 1
    out["max_first"] = sorted(({**r, "share": r["games"] / total} for r in mf), key=lambda r: -r["games"])

    pairs = [{"item_ids": r["item_ids"], "games": r["matches"], "win_rate": wr(r["wins"], r["matches"])}
             for r in parts["pairs"] or [] if r.get("matches")]
    out["item_pairs"] = sorted(pairs, key=lambda r: -r["win_rate"])[:8]

    flow = parts["flow"] or {}
    columns = {}
    for n in flow.get("nodes", []):
        columns.setdefault(n["column"], []).append(n)
    order, seen = [], set()
    for col in sorted(columns):
        for n in sorted(columns[col], key=lambda n: -n["matches"]):
            if n["item_id"] not in seen:
                seen.add(n["item_id"])
                order.append({"item_id": n["item_id"], "step": col + 1, "games": n["matches"],
                              "win_rate": n.get("adjusted_win_rate") or wr(n["wins"], n["matches"]),
                              "souls_at_buy": round(n.get("avg_net_worth_at_buy") or 0)})
                break
    out["buy_order"] = order

    players = parts["players"]
    rows = players.get("entries", players) if isinstance(players, dict) else players or []
    names = safe(steam_names, [r.get("account_id") for r in rows]) or {}
    out["top_players"] = [{"account_id": r.get("account_id"), "name": names.get(r.get("account_id"), {}).get("name"),
                           "wins": r.get("value"), "games": r.get("matches")} for r in rows[:10]]
    return out


# ---------- the meta (Meta page) ----------

def game_average():
    rows = get("/v1/analytics/game-stats?" + q(min_unix_timestamp=since(14)), hours=12)
    return rows[0] if rows else None


def meta():
    parts = parallel(heroes=(meta_rows,), game=(game_average,), spread=(rank_spread,))
    spread = parts["spread"] or []
    for s in spread:
        info = rank_info(s["badge"]) or {}
        s.update(name=info.get("name"), color=info.get("color"), image=info.get("image"))
    return {"heroes": parts["heroes"] or [], "game": parts["game"], "spread": spread}


def leaderboard(region="NAmerica", hero_id=None):
    region = region if region in REGIONS else "NAmerica"
    path = f"/v1/leaderboard/{region}" + (f"/{int(hero_id)}" if hero_id else "")
    rows = get(path, hours=3).get("entries", [])[:100]
    return {"region": region, "hero_id": hero_id, "entries": [
        {"rank": r.get("rank"), "name": r.get("account_name"), "heroes": r.get("top_hero_ids") or [],
         "badge": rank_info(r.get("badge_level")) if r.get("badge_level") else None} for r in rows]}


# ---------- extras ----------

@cache
def accolade_names():
    return {a["id"]: a.get("flavor_name") or a.get("class_name") for a in get("/v1/assets/accolades", hours=24 * 7)}


def accolades(player):
    """Awards a player earned in a match (the game's end-of-match accolades)."""
    names = safe(accolade_names) or {}
    return [{"id": a["accolade_id"], "name": names.get(a["accolade_id"]), "value": a.get("accolade_stat_value"),
             "level": a.get("accolade_threshold_achieved")}
            for a in player.get("accolades") or [] if (a.get("accolade_threshold_achieved") or 0) > 0 and names.get(a["accolade_id"])]
