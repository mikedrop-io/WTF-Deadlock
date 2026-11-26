"""Find the match you're in right now, so the Match screen can fill in all the heroes for you.

Two ways, both reading only files and public data. Nothing touches the game itself: no memory reading,
no input, no game files changed.
  - The game's own log (console.log, written when Deadlock runs with -condebug) names your match while
    it loads and says when it starts. The Deadlock API then reads every hero from Valve's public spectator
    broadcast of that match. Works in every match; heroes usually arrive before the match starts.
    During the match, the scoreboard is read from the same broadcast every 30 seconds: for every player,
    what the in-game scoreboard (Tab) shows. Name, hero, level, souls, kills / deaths / assists, max
    health, ability upgrades, items and respawn time. Nothing it doesn't show (current health, cooldowns,
    positions, unspent souls).
  - The API's list of live matches (the in-game Watch tab). Only holds the top ~200 matches.
"""

import json
import os
import re
import subprocess
import threading
import time
import urllib.parse
import urllib.request
import winreg
from datetime import datetime
from pathlib import Path

from app.data import USER
from app.matches import API, get, normalize_account

GAME_APP_ID = "1422450"
LOG_POLL_S = 2
LIVE_WAIT_S = 600      # the API holds the request open until Valve's broadcast starts
LINE = re.compile(r"^(\d\d/\d\d \d\d:\d\d:\d\d) (.*)$")
MATCH_CREATED = re.compile(r"Lobby \d+ for Match (\d+) created")
MATCH_DESTROYED = re.compile(r"Lobby \d+ for Match (\d+) destroyed")
HEROES_SQL = ('SELECT "m_iTeamNum" AS team, "m_PlayerDataGlobal__m_nHeroID" AS hero, "m_unEconAccountID" AS account '
              'FROM CCitadelPlayerController WHERE "m_PlayerDataGlobal__m_nHeroID" > 0')
# The match's game mode (Valve's enum: 1 = normal 6v6, 4 = Street Brawl). Only normal matches get the
# Match screen; the game's log looks the same for every mode, so ask the broadcast.
MODE_SQL = 'SELECT "m_pGameRules__m_eGameMode" AS mode FROM CCitadelGameRulesProxy'
MODE_WAIT_S = 30
MODE_NORMAL, MODE_NAMES =1, {4: "Street Brawl", 2: "1v1", 3: "Sandbox", 5: "Explore NYC"}
SETTLE_S = 15         # the broadcast repeats players and doesn't send all 12 at once: collect this long
# The Tab scoreboard. The broadcast sends every player every tick (hundreds of MB a match), so take a
# short snapshot now and then instead of keeping the stream open.
_SCOREBOARD = {"hero": "m_nHeroID", "level": "m_iLevel", "souls": "m_iGoldNetWorth", "kills": "m_iPlayerKills",
               "deaths": "m_iDeaths", "assists": "m_iPlayerAssists", "health_max": "m_iHealthMax", "alive": "m_bAlive",
               "respawn_at": "m_flRespawnTime", "last_hits": "m_iLastHits", "denies": "m_iDenies",
               "damage": "m_iHeroDamage", "healing": "m_iHeroHealing", "obj_damage": "m_iObjectiveDamage",
               "items": "m_vecUpgrades", "ability_ids": "m_vecAbilityUpgradeState__m_ItemID",
               "ability_info": "m_vecAbilityUpgradeState__m_nUpgradeInfo"}
SCOREBOARD_SQL = ("SELECT tick, \"m_iTeamNum\" AS team, \"m_iszPlayerName\" AS name, "
                  + ", ".join(f'"m_PlayerDataGlobal__{col}" AS {key}' for key, col in _SCOREBOARD.items())
                  + ' FROM CCitadelPlayerController WHERE "m_PlayerDataGlobal__m_nHeroID" > 0')
TICKS_PER_S = 64
ITEMS_EVERY_S = 30
ITEMS_SNAPSHOT_S = 8   # read at most this long per snapshot (normally all 12 arrive in well under a second)
DIAG_LOG = USER / "logs" / "live.log"


def diag(text):
    """One line in logs/live.log in your user folder, to see afterwards what happened during a match."""
    try:
        DIAG_LOG.parent.mkdir(parents=True, exist_ok=True)
        with DIAG_LOG.open("a", encoding="utf-8") as f:
            f.write(f"{datetime.now():%Y-%m-%d %H:%M:%S}  {text}\n")
    except OSError:
        pass


def game_running():
    """True while deadlock.exe is open (read from the Windows task list)."""
    try:
        out = subprocess.run(["tasklist", "/FI", "IMAGENAME eq deadlock.exe", "/NH"], capture_output=True,
                             text=True, timeout=10, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).stdout
    except (OSError, subprocess.SubprocessError):
        return None   # can't tell
    return "deadlock.exe" in out.lower()


def find_match(account_id):
    """Your live match as {match_id, start_time, me, allies, enemies} (hero ids), or None if it isn't listed."""
    account = normalize_account(account_id)
    for m in get(f"/v1/matches/active?account_id={account}"):
        me = next((p for p in m.get("players", []) if p.get("account_id") == account), None)
        if not me:
            continue
        others = [p for p in m["players"] if p is not me and p.get("hero_id")]
        return {
            "match_id": m["match_id"],
            "start_time": m.get("start_time"),
            "mode": m.get("game_mode_parsed"),
            "me": me.get("hero_id"),
            "allies": [p["hero_id"] for p in others if p["team"] == me["team"]],
            "enemies": [p["hero_id"] for p in others if p["team"] != me["team"]],
            "accounts": {p["hero_id"]: p["account_id"] for p in m["players"] if p.get("hero_id") and p.get("account_id")},
        }
    return None


# ---------- your match from the game's log + the live broadcast ----------

def steam_root():
    """Steam's install folder, from the registry key Steam keeps for itself (read only)."""
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Valve\Steam") as key:
            return Path(winreg.QueryValueEx(key, "SteamPath")[0])
    except OSError:
        return None


def steam_account():
    """The friend code of the Steam account last used on this PC (its userdata folder name)."""
    if os.environ.get("DT_NEW_USER") == "1":   # new-user test: act like someone else's PC
        return None
    root = steam_root()
    users = root / "userdata" if root else None
    if not users or not users.is_dir():
        return None
    ids = [d for d in users.iterdir() if d.is_dir() and d.name.isdigit() and d.name != "0"]
    return max(ids, key=lambda d: d.stat().st_mtime).name if ids else None


def find_game_log():
    """Deadlock's console.log, looked up in every Steam library folder. DT_GAME_LOG overrides it (for tests)."""
    if os.environ.get("DT_GAME_LOG"):
        return Path(os.environ["DT_GAME_LOG"])
    if os.environ.get("DT_NEW_USER") == "1":   # new-user test: like a player who hasn't added -condebug yet
        return None
    game = find_game_folder()
    return game / "game" / "citadel" / "console.log" if game else None


def find_game_folder():
    """The Deadlock install folder (steamapps/common/Deadlock), looked up in every Steam library."""
    root = steam_root()
    if not root:
        return None
    libraries = [root]
    try:
        vdf = (root / "steamapps" / "libraryfolders.vdf").read_text(encoding="utf-8", errors="replace")
        libraries += [Path(p.replace("\\\\", "\\")) for p in re.findall(r'"path"\s+"([^"]+)"', vdf)]
    except OSError:
        pass
    for lib in libraries:
        game = lib / "steamapps" / "common" / "Deadlock"
        if (lib / "steamapps" / f"appmanifest_{GAME_APP_ID}.acf").exists() or game.is_dir():
            return game
    return None


def live_heroes(match_id, account):
    """Every hero in a live match from its spectator broadcast, split into {me, allies, enemies}."""
    url = f"{API}/v1/matches/demo/live/query?" + urllib.parse.urlencode({"match_id": match_id, "query": HEROES_SQL})
    req = urllib.request.Request(url, headers={"User-Agent": "wtf-deadlock/0.1"})
    players, first = {}, None   # account -> latest row
    with urllib.request.urlopen(req, timeout=LIVE_WAIT_S) as resp:
        event = ""
        for raw in resp:   # server-sent events: "event: <name>" then "data: <json>"
            line = raw.decode("utf-8", "replace").strip()
            if line.startswith("event:"):
                event = line[6:].strip()
            elif line.startswith("data:"):
                data = json.loads(line[5:] or "{}")
                if event == "error":
                    raise RuntimeError(data.get("error", "broadcast error"))
                if "hero" in data:
                    players[data["account"]] = data
                    first = first or time.time()
                if event == "end" or len(players) >= 12 or (first and time.time() - first > SETTLE_S):
                    break
    diag(f"match {match_id}: broadcast gave {len(players)} players")
    me = players.get(account)
    if not me:
        return None
    others = [p for p in players.values() if p is not me]
    return {"me": me["hero"],
            "allies": [p["hero"] for p in others if p["team"] == me["team"]],
            "enemies": [p["hero"] for p in others if p["team"] != me["team"]],
            # who plays each hero, for the lobby columns on the Match page
            "accounts": {p["hero"]: acc for acc, p in players.items() if p.get("hero") and acc}}


def mode_number(raw):
    """The broadcast sends the mode as hex bytes, little-endian ("0400000000000000" = 4, Street Brawl)."""
    if isinstance(raw, int):
        return raw
    try:
        return int(str(raw)[:2], 16)
    except ValueError:
        return None


def live_mode(match_id, timeout=MODE_WAIT_S):
    """The game mode number of a live match, from the first game-rules row of its broadcast (None if unknown)."""
    url = f"{API}/v1/matches/demo/live/query?" + urllib.parse.urlencode({"match_id": match_id, "query": MODE_SQL})
    req = urllib.request.Request(url, headers={"User-Agent": "wtf-deadlock/0.1"})
    start = time.time()
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        event = ""
        for raw in resp:
            if time.time() - start > timeout:
                break
            line = raw.decode("utf-8", "replace").strip()
            if line.startswith("event:"):
                event = line[6:].strip()
            elif line.startswith("data:"):
                data = json.loads(line[5:] or "{}")
                if event == "error":
                    raise RuntimeError(data.get("error", "broadcast error"))
                if data.get("mode") is not None:
                    return mode_number(data["mode"])
                if event == "end":
                    break
    return None


def item_id(raw):
    """The broadcast lists items as hex: the first 4 bytes are the item id, little-endian."""
    try:
        return int.from_bytes(bytes.fromhex(str(raw)[:8]), "little")
    except ValueError:
        return None


def scoreboard_row(d):
    """One broadcast row -> what the Tab scoreboard shows for that player."""
    abilities = []
    for raw_id, raw_info in zip(d.get("ability_ids") or [], d.get("ability_info") or []):
        bits = bytes.fromhex(str(raw_info)[:8].ljust(8, "0"))[2]   # bit 0 = unlocked, bits 1-3 = upgrades bought
        abilities.append({"id": item_id(raw_id), "unlocked": bool(bits & 1), "upgrades": bin(bits >> 1).count("1")})
    dead = d.get("alive") is False
    return {
        "hero": d["hero"], "team": d.get("team"), "name": d.get("name"), "level": d.get("level"),
        "souls": d.get("souls"), "kills": d.get("kills"), "deaths": d.get("deaths"), "assists": d.get("assists"),
        "health_max": d.get("health_max"), "alive": not dead,
        "last_hits": d.get("last_hits"), "denies": d.get("denies"),
        "damage": d.get("damage"), "healing": d.get("healing"), "obj_damage": d.get("obj_damage"),
        # respawn_at is server time; the tick says what time it is now
        "respawn_in": max(0, round((d.get("respawn_at") or 0) - d.get("tick", 0) / TICKS_PER_S)) if dead else 0,
        "items": [i for i in map(item_id, d.get("items") or []) if i],
        "abilities": abilities,
    }


def live_scoreboard(match_id, players=12):
    """{hero_id: scoreboard row} for everyone in a live match, from one short look at its broadcast.
    The spectate behind it is cached by the API for an hour, so repeat looks don't use up the hourly limit."""
    url = f"{API}/v1/matches/demo/live/query?" + urllib.parse.urlencode({"match_id": match_id, "query": SCOREBOARD_SQL})
    req = urllib.request.Request(url, headers={"User-Agent": "wtf-deadlock/0.1"})
    out, start = {}, time.time()
    with urllib.request.urlopen(req, timeout=60) as resp:
        event = ""
        for raw in resp:
            line = raw.decode("utf-8", "replace").strip()
            if line.startswith("event:"):
                event = line[6:].strip()
            elif line.startswith("data:"):
                data = json.loads(line[5:] or "{}")
                if event == "error":
                    raise RuntimeError(data.get("error", "broadcast error"))
                if data.get("hero"):
                    out[data["hero"]] = scoreboard_row(data)
                if event == "end" or len(out) >= players or (out and time.time() - start > ITEMS_SNAPSHOT_S):
                    break
    return out


def log_time(stamp):
    """'11/01 12:01:38' (local time, no year) -> epoch seconds."""
    now = datetime.now()
    t = datetime.strptime(f"{now.year}/{stamp}", "%Y/%m/%d %H:%M:%S")
    if t > now.replace(microsecond=0) and (t - now).days > 1:   # a log from last December, read in January
        t = t.replace(year=now.year - 1)
    return t.timestamp()


class LogWatcher:
    """Follows console.log in the background and keeps the state of your current match."""

    def __init__(self, account_fn):
        self.account_fn = account_fn
        self.lock = threading.Lock()
        self.log, self.pos, self.partial, self.head = None, 0, "", b""
        # {match_id, heroes, heroes_status: pending|waiting|found|not_in_match|error|skipped, started_at, ended_at}
        self.match = None
        threading.Thread(target=self.run, daemon=True).start()

    def status(self):
        with self.lock:
            log = self.log
            return {"log_found": bool(log and log.exists()), "log_path": str(log) if log else None,
                    "match": dict(self.match) if self.match else None}

    def run(self):
        while True:
            try:
                self.read()
            except Exception as exc:   # a bad read shouldn't end the watcher; try again next time
                if str(exc) != getattr(self, "_last_error", None):
                    self._last_error = str(exc)
                    diag(f"watcher: reading the game log failed ({type(exc).__name__}: {exc})")
            time.sleep(LOG_POLL_S)

    def read(self):
        log = self.log or find_game_log()
        with self.lock:
            self.log = log
        if not log or not log.exists():
            return
        size = os.stat(log).st_size   # os.stat opens the file, so the size is current while the game writes
        # A new game launch starts a fresh log. It can grow past where we were in the old one before we
        # look again, so compare the file's first line too, not only its size.
        with log.open("rb") as f:
            head = f.read(64)
        if size < self.pos or (self.head and head[:len(self.head)] != self.head):
            if self.pos:
                diag("watcher: the game started a new log, reading it from the top")
            self.pos, self.partial = 0, ""
        if len(head) >= len(self.head):
            self.head = head
        if size == self.pos:
            return
        with log.open("rb") as f:
            f.seek(self.pos)
            chunk = f.read(size - self.pos)
        self.pos += len(chunk)
        lines = (self.partial + chunk.decode("utf-8", "replace")).split("\n")
        self.partial = lines.pop()
        for line in lines:
            self.handle(line.rstrip("\r"))
        # Ask the broadcast only once the whole chunk is read: replaying an old log at startup shouldn't
        # spend a lookup on a match that already ended, or on one from a game that's since been closed.
        pending = self.match and self.match["heroes_status"] == "pending"
        running = game_running() if pending else None
        with self.lock:
            mid = self.match["match_id"] if pending else None
            if mid and (self.match["ended_at"] or running is False):
                self.match["heroes_status"] = "skipped"
                diag(f"match {mid}: old match in the log, not looked up")
                mid = None
            elif mid:
                self.match["heroes_status"] = "waiting"
        if mid:
            threading.Thread(target=self.fetch_heroes, args=(mid,), daemon=True).start()

    def handle(self, line):
        m = LINE.match(line)
        if not m:
            return
        stamp, text = m.groups()
        if (c := MATCH_CREATED.search(text)):
            mid = c.group(1)
            with self.lock:
                if self.match and self.match["match_id"] == mid and not self.match["ended_at"]:
                    return   # the same match again (a reconnect): keep what we have
                self.match = {"match_id": mid, "heroes": None, "heroes_status": "pending", "mode": None,
                              "started_at": None, "ended_at": None, "scoreboard": None, "scoreboard_at": None}
            diag(f"match {mid}: created (log line {stamp})")
        elif (d := MATCH_DESTROYED.search(text)):
            with self.lock:
                if self.match and self.match["match_id"] == d.group(1):
                    self.match["ended_at"] = log_time(stamp)
                    diag(f"match {d.group(1)}: ended (log line {stamp})")
        elif "OnGameStateChanged: GameInProgress" in text:
            # The hideout logs this too, so only count it inside a match. The game clock reads 0:00 here.
            with self.lock:
                if self.match and not self.match["ended_at"] and not self.match["started_at"]:
                    self.match["started_at"] = log_time(stamp)
                    diag(f"match {self.match['match_id']}: game in progress (log line {stamp})")

    def fetch_heroes(self, mid):
        result, status = None, "error"
        try:
            account = normalize_account(self.account_fn())
            for attempt in range(2):   # the broadcast sometimes isn't spectatable on the first try
                diag(f"match {mid}: asking the live broadcast (try {attempt + 1}, account {account})")
                try:
                    result = live_heroes(mid, account)
                    status = "found" if result else "not_in_match"
                    break
                except Exception as exc:
                    diag(f"match {mid}: broadcast failed ({type(exc).__name__}: {exc})")
                    if attempt:
                        raise
                    time.sleep(30)
        except Exception:
            status = "error"
        # Street Brawl and other modes: tell the Match screen and stop here (no heroes, no scoreboard).
        # Asked once the broadcast is up (after the heroes), so it's quick; if it can't be read, carry on
        # as a normal match, as before.
        mode = None
        try:
            mode = live_mode(mid, timeout=MODE_WAIT_S)
        except Exception as exc:
            diag(f"match {mid}: reading the game mode failed ({type(exc).__name__}: {exc})")
        diag(f"match {mid}: game mode {mode}")
        if mode is not None and mode != MODE_NORMAL:
            with self.lock:
                if self.match and self.match["match_id"] == mid:
                    self.match["mode"] = MODE_NAMES.get(mode, "another mode")
                    self.match["heroes_status"] = "other_mode"
            return
        with self.lock:
            if self.match and self.match["match_id"] == mid:
                self.match["heroes"], self.match["heroes_status"] = result, status
                self.match["mode"] = "normal" if mode == MODE_NORMAL else None
        diag(f"match {mid}: heroes {status} {result}")
        if result:
            self.track_scoreboard(mid, 1 + len(result["allies"]) + len(result["enemies"]))

    def current(self, mid):
        with self.lock:
            return bool(self.match and self.match["match_id"] == mid and not self.match["ended_at"])

    def track_scoreboard(self, mid, players):
        """The scoreboard, refreshed every ITEMS_EVERY_S until the match ends."""
        fails = 0
        while self.current(mid):
            try:
                board = live_scoreboard(mid, players)
                fails = 0
                with self.lock:
                    if self.match and self.match["match_id"] == mid:
                        self.match["scoreboard"], self.match["scoreboard_at"] = board, time.time()
            except Exception as exc:
                fails += 1
                diag(f"match {mid}: scoreboard failed ({type(exc).__name__}: {exc})")
                if fails >= 5:   # the broadcast is gone (match over, or the API is down): stop asking
                    diag(f"match {mid}: stopped reading the scoreboard")
                    return
            time.sleep(ITEMS_EVERY_S * min(fails + 1, 4))


_watcher = None
_watcher_lock = threading.Lock()


def watcher(account_fn):
    """The one shared LogWatcher (the desktop window and the phone server both read it)."""
    global _watcher
    with _watcher_lock:
        if _watcher is None:
            _watcher = LogWatcher(account_fn)
        return _watcher
