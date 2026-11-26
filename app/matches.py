"""Match history and soul-source review from the Deadlock API, cached in your user folder (players/)."""

import json
import urllib.request

from app.data import USER, read

API = "https://api.deadlock-api.com"
STEAM64_BASE = 76561197960265728
CHECKPOINT_S = 600
BUCKETS = ["lane", "jungle", "kills", "objectives", "breakables"]


def get(path):
    req = urllib.request.Request(API + path, headers={"User-Agent": "wtf-deadlock/0.1"})
    with urllib.request.urlopen(req, timeout=120) as resp:
        return json.loads(resp.read())


def normalize_account(account_id):
    """Accept a friend code (SteamID3) or a 7656... SteamID64."""
    account_id = int(str(account_id).strip())
    return account_id - STEAM64_BASE if account_id > STEAM64_BASE else account_id


def souls_split(snapshot):
    """Group the game's soul sources into the buckets that matter for farm-vs-push decisions."""
    return {
        "lane": snapshot["gold_lane_creep"] + snapshot["gold_lane_creep_orbs"],
        "jungle": snapshot["gold_neutral_creep"] + snapshot["gold_neutral_creep_orbs"],
        "kills": snapshot["gold_player"] + snapshot["gold_player_orbs"],
        "objectives": snapshot["gold_boss"] + snapshot["gold_boss_orb"],
        "breakables": snapshot["gold_treasure"],
        "net_worth": snapshot["net_worth"],
    }


def at_time(player, t):
    """Last stats snapshot at or before t seconds (snapshots come every ~3 minutes)."""
    snaps = [s for s in player.get("stats", []) if s["time_stamp_s"] <= t]
    return souls_split(snaps[-1]) if snaps else None


def lobby_average(players, t):
    rows = [r for r in (at_time(p, t) for p in players) if r]
    return {k: round(sum(r[k] for r in rows) / len(rows)) for k in rows[0]} if rows else None


def match_metadata(account, match_id):
    path = USER / "players" / str(account) / "matches" / f"{match_id}.json"
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    match = get(f"/v1/matches/{match_id}/metadata")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(match), encoding="utf-8")
    return match


def accolades(player):
    from app import stats   # stats imports this module
    return stats.safe(stats.accolades, player) or []


def review_match(account, match_id, hero_names):
    info = match_metadata(account, match_id)
    info = info.get("match_info", info)
    me = next(p for p in info["players"] if p["account_id"] == account)
    checkpoints = []
    for label, t in (("10 min", CHECKPOINT_S), ("End", info["duration_s"])):
        mine, avg = at_time(me, t), lobby_average(info["players"], t)
        if mine and avg:
            checkpoints.append({"label": label, "mine": mine, "lobby": avg})
    return {
        "match_id": match_id,
        "hero": hero_names.get(me["hero_id"], str(me["hero_id"])),
        "hero_id": me["hero_id"],
        "won": me["team"] == info["winning_team"],
        "kills": me["kills"], "deaths": me["deaths"], "assists": me["assists"],
        "net_worth": me["net_worth"],
        "duration_s": info["duration_s"],
        "start_time": info.get("start_time"),
        "lane": me.get("assigned_lane"),
        "checkpoints": checkpoints,
        "awards": accolades(me),
    }


def recent_matches(account_id, count=5):
    account = normalize_account(account_id)
    history = get(f"/v1/players/{account}/match-history")
    folder = USER / "players" / str(account)
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "history.json").write_text(json.dumps(history), encoding="utf-8")
    hero_names = {h["id"]: h["name"] for h in read("raw", "deadlock-api", "heroes.json")}
    return {
        "account_id": account,
        "total_matches": len(history),
        "matches": [review_match(account, row["match_id"], hero_names) for row in history[:count]],
    }
