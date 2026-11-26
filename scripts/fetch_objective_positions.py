"""Read current objective positions out of a recorded match, via the Deadlock API's demo query.

The assets API's objective_positions are from an older map layout, so this asks the API to run SQL
over a recent match's demo and pull each objective entity's position, team and max health.
Takes ~1 minute (the API downloads and parses the demo). Writes data/curated/objectives.json.

Usage:  python scripts/fetch_objective_positions.py [match_id]
Without a match_id it uses the match the API's demo schema was built from (a recent one).
"""

import json
import sys
import time
import urllib.request
from compression import zstd
from datetime import datetime, timezone
from pathlib import Path

API = "https://api.deadlock-api.com"
HEADERS = {"User-Agent": "wtf-deadlock/0.1", "Content-Type": "application/json"}
OUT = Path(__file__).resolve().parent.parent / "data" / "curated" / "objectives.json"

# Demo entity table -> objective type. Shrines have no table of their own in the demo schema.
TABLES = {
    "CNPC_TrooperBoss": "guardian",
    "CNPC_Boss_Tier2": "walker",
    "CNPC_BarrackBoss": "base_guardian",
    "CNPC_Boss_Tier3": "patron",
    "CNPC_MidBoss": "midboss",
    "CNPC_BaseDefenseSentry": "base_sentry",
}
COLS = ('MIN("m_iTeamNum") AS team, MIN("CBodyComponent__m_cellX") AS cx, MIN("CBodyComponent__m_cellY") AS cy, '
        'MIN("CBodyComponent__m_vecX") AS vx, MIN("CBodyComponent__m_vecY") AS vy')


def call(path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(API + path, data=data, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=120) as resp:
        return json.loads(resp.read())


def world(cell, offset):
    """Source 2 network position: 512-unit cells, origin shifted by 32768."""
    return cell * 512 - 32768 + offset


def main():
    match_id = int(sys.argv[1]) if len(sys.argv) > 1 else call("/v1/matches/demo/schema")["match_id"]
    query = " UNION ALL ".join(
        f"SELECT '{kind}' AS kind, entity_index, {COLS} FROM {table} GROUP BY entity_index"
        for table, kind in TABLES.items())
    job = call("/v1/matches/demo/query", {"match_id": match_id, "query": query, "format": "ndjson"})
    print(f"querying match {match_id} (about a minute)...", flush=True)
    for _ in range(60):
        status = call(f"/v1/matches/demo/query/{job['job_id']}")
        if status["status"] in ("done", "failed"):
            break
        time.sleep(8)
    if status["status"] != "done":
        sys.exit(f"query failed: {status.get('error') or status['status']}")

    req = urllib.request.Request(status["result_url"], headers=HEADERS)
    with urllib.request.urlopen(req, timeout=120) as resp:
        rows = [json.loads(line) for line in zstd.decompress(resp.read()).decode().splitlines() if line.strip()]

    seen, objectives = set(), []
    for r in rows:
        x, y = round(world(r["cx"], r["vx"])), round(world(r["cy"], r["vy"]))
        if (r["kind"], x, y) in seen:  # the Mid Boss respawns as a new entity at the same spot
            continue
        seen.add((r["kind"], x, y))
        team = {2: 0, 3: 1}.get(r["team"])  # game team numbers -> 0 Hidden King / 1 Archmother
        objectives.append({"kind": r["kind"], "team": team, "world": [x, y]})
    objectives.sort(key=lambda o: (o["kind"], o["team"] if o["team"] is not None else 9, o["world"]))

    OUT.write_text(json.dumps({
        "_about": "Objective positions read from a match demo via the Deadlock API (see scripts/fetch_objective_positions.py). World units; team 0 = Hidden King (Amber), 1 = Archmother (Sapphire). Shrines are not in the demo tables.",
        "match_id": match_id,
        "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "objectives": objectives,
    }, indent=1), encoding="utf-8")
    counts = {}
    for o in objectives:
        counts[o["kind"]] = counts.get(o["kind"], 0) + 1
    print(f"wrote {OUT.name}: {counts}")


if __name__ == "__main__":
    main()
