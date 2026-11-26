"""Print a player's recent matches with where their souls came from, from the command line.

Usage:  python scripts/match_review.py <steam_account_id> [--count 5]

Takes the Steam friend code (SteamID3) or a 7656... SteamID64. Same logic as the app's
My Matches screen (app/matches.py); raw responses are cached under players/<account_id>/
in your user folder (%APPDATA%\\WTF Deadlock).
"""

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.matches import BUCKETS, recent_matches  # noqa: E402


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser()
    ap.add_argument("account_id")
    ap.add_argument("--count", type=int, default=5)
    args = ap.parse_args()

    result = recent_matches(args.account_id, args.count)
    print(f"{result['total_matches']} matches on record for account {result['account_id']}\n")
    for m in result["matches"]:
        print(f"Match {m['match_id']}  {m['hero']}  {'WIN ' if m['won'] else 'LOSS'}  "
              f"{m['kills']}/{m['deaths']}/{m['assists']}  {m['duration_s'] // 60} min  lane {m['lane']}")
        for c in m["checkpoints"]:
            parts = [f"{k} {c['mine'][k]:>6,} ({c['mine'][k] - c['lobby'][k]:+,})" for k in BUCKETS + ["net_worth"]]
            print(f"  {c['label']:<6}  " + "  ".join(parts))
        print("  (numbers in brackets: difference from the lobby average)\n")


if __name__ == "__main__":
    main()
