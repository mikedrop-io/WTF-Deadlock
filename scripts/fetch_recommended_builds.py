"""Fetch the in-game builds recommended on deadlockmeta.com and resolve them to item names.

Reads build IDs from data/curated/deadlockmeta.json, pulls each build from the Deadlock API,
and writes data/game/recommended_builds.json. Run fetch_game_data.py first (needs items/heroes).
Conversion lives in app/buildconv.py, shared with the app's Import build box.
"""

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from app import buildconv  # noqa: E402

CURATED = ROOT / "data" / "curated" / "deadlockmeta.json"
OUT = ROOT / "data" / "game" / "recommended_builds.json"


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    meta = json.loads(CURATED.read_text(encoding="utf-8"))
    hero_ids = {name: hid for hid, name in buildconv._names()[1].items()}

    out, problems = [], []
    for hero in meta["heroes"]:
        for rec in hero["builds"]:
            rows = buildconv.fetch_rows(rec["build_id"])
            # Build IDs are only unique per hero, so pick the one for the hero the site lists it under.
            match = [r for r in rows if r["hero_build"]["hero_id"] == hero_ids.get(hero["name"])]
            row = (match or rows or [None])[0]
            if not row:
                problems.append(f"{hero['name']}: build {rec['build_id']} not found")
                continue
            actual = buildconv.hero_name(row["hero_build"]["hero_id"])
            if actual and actual != hero["name"]:
                problems.append(f"{hero['name']}: build {rec['build_id']} is actually a {actual} build")
            build = buildconv.convert(row, author=rec["author"], listed_for=hero["name"], deathy_tier=hero["tier"],
                                      source=f"{meta['source']} (build via Deadlock API)")
            out.append(build)
            print(f"{hero['name']:<14} {rec['build_id']:>7}  {build['name']}")

    OUT.write_text(json.dumps({
        "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "tier_list_updated": meta["tier_list_updated"],
        "problems": problems,
        "builds": out,
    }, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\nwrote {len(out)} builds to {OUT.relative_to(ROOT)}")
    for p in problems:
        print("  !", p)


if __name__ == "__main__":
    main()
