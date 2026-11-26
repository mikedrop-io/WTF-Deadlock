"""WTF Deadlock desktop app: a pywebview window over the HTML UI in app/ui/.

Run with:  .venv\\Scripts\\python -m app.main   (or double-click run.bat, or the built WTFDeadlock.exe)
"""

import io
import json
import os
import secrets
import sys
import threading
import traceback
import urllib.error
import urllib.parse
from pathlib import Path

from app import data

data.prepare_user_dir()
if sys.stderr is None:   # no console (run.bat's pythonw, or the .exe): keep errors in logs/app.log in the user folder
    _log = data.USER / "logs" / "app.log"
    _log.parent.mkdir(parents=True, exist_ok=True)
    sys.stdout = sys.stderr = open(_log, "a", encoding="utf-8", buffering=1)

import webview

from app import advisor, buildbrowse, buildconv, content, feeds, inbox, keys, live, matches, remote, stats, streams, tts, webserver

UI = Path(__file__).resolve().parent / "ui" / "index.html"
SETTINGS = data.USER / "settings.json"
IMPORTS = data.USER / "imported_builds.json"
SETTINGS_LOCK = threading.Lock()   # shared by the desktop window's Api and the phone server's
PHONE_PORT = 8780   # phones on the home network / Tailscale open http://<this PC>:8780
PHONE_LOCK = threading.Lock()
_phone_server = None   # the phone server while phone access is on (off until the user turns it on)


def start_phone_server():
    """Start the phone server if it isn't running. True if it's running afterwards."""
    global _phone_server
    with PHONE_LOCK:
        if _phone_server is None:
            api = Api(desktop=False)
            _phone_server = webserver.serve(api, "0.0.0.0", PHONE_PORT, key=api.phone_key(), background=True)
        return _phone_server is not None


def stop_phone_server():
    global _phone_server
    with PHONE_LOCK:
        if _phone_server is not None:
            _phone_server.shutdown()
            _phone_server.server_close()
            _phone_server = None


class Api:
    """Methods the UI calls as window.pywebview.api.<name>(); each returns JSON-able data."""

    def __init__(self, desktop=True):
        self.desktop = desktop   # False for the phone server's copy: phones can't switch phone access
    def bootstrap(self):
        return {**data.bootstrap(), "settings": self.get_settings(), "imports": self.get_imports(),
                "dev": self.desktop and content.is_dev(),
                # Your Deadlock keys (defaults plus any you rebound), for the hero combos.
                "keys": keys.keys() if self.desktop else keys.DEFAULTS,
                # The Steam account last signed in on this PC, so match history works without typing a code.
                "steam_account": live.steam_account() if self.desktop else None}

    # ---------- lookups that turn a link into a channel (Live now streamers) ----------

    @staticmethod
    def _creator_call(fn, *args):
        try:
            return {"ok": True, **fn(*args)}
        except ValueError as exc:   # a message meant for the player ("That doesn't look like a channel link")
            return {"ok": False, "error": str(exc)}
        except urllib.error.HTTPError as exc:
            return {"ok": False, "error": "Couldn't find that on YouTube." if exc.code == 404 else f"YouTube said no ({exc.code})."}
        except Exception as exc:
            traceback.print_exc()
            return {"ok": False, "error": f"Couldn't reach YouTube or the build service ({type(exc).__name__})."}

    def open_url(self, url, title=""):
        """Open a web page (news post, article) in its own app window, not the browser.
        The page gets no access to the app: no js_api, so it can't call these methods."""
        url = str(url)
        if not self.desktop or urllib.parse.urlparse(url).scheme not in ("http", "https"):
            return {"ok": False}
        host = urllib.parse.urlparse(url).netloc.lower().removeprefix("www.")
        webview.create_window(str(title)[:80] or host, url=url, width=1100, height=800, background_color="#14110f")
        return {"ok": True}

    def live_streams(self, force=False):
        """Which followed streamers are live now (Twitch and YouTube), and whether it's Deadlock."""
        try:
            return {"ok": True, **streams.live(force)}
        except Exception as exc:
            traceback.print_exc()
            return {"ok": False, "error": f"{type(exc).__name__}: {exc}"}

    def streamers(self):
        return {"ok": True, "streamers": [{**s, "key": streams.key(s)} for s in streams.everyone()]}

    def add_streamer(self, link):
        return self._creator_call(streams.add, link)

    def remove_streamer(self, key):
        return self._creator_call(streams.remove, key)

    def get_feeds(self, force=False):
        try:
            return {"ok": True, **feeds.get_feeds(force)}
        except Exception as exc:
            traceback.print_exc()
            return {"ok": False, "error": f"{type(exc).__name__}: {exc}"}

    def import_build(self, build_id, hero_id=None, save=True):
        """Look up a build code; save it so it shows in the Builds list next time (unless save is False)."""
        try:
            result = buildconv.import_build(build_id, hero_id)
            if not result.get("ok") and hero_id is not None:
                other = buildconv.import_build(build_id)   # maybe it's a build for another hero
                if other.get("ok"):
                    heroes = [other["build"]["hero"]] if other.get("build") else [c["hero"] for c in other["choices"]]
                    result["error"] = f"Build {build_id} is for {', '.join(h for h in heroes if h)}, not your hero."
        except Exception as exc:
            traceback.print_exc()
            return {"ok": False, "error": f"Couldn't reach the build service ({type(exc).__name__})."}
        if result.get("build") and save:
            self.save_import(result["build"])
        return result

    def save_import(self, build):
        """Add a build to your saved list (newest first, at most 200)."""
        saved = [x for x in self.get_imports() if (x["hero_id"], x["build_id"]) != (build["hero_id"], build["build_id"])]
        IMPORTS.write_text(json.dumps([{**build, "imported": True}, *saved][:200], indent=1), encoding="utf-8")
        return {"ok": True, "imports": self.get_imports()}

    def get_imports(self):
        return json.loads(IMPORTS.read_text(encoding="utf-8")) if IMPORTS.exists() else []

    def remove_import(self, hero_id, build_id):
        kept = [x for x in self.get_imports() if (x["hero_id"], x["build_id"]) != (int(hero_id), int(build_id))]
        IMPORTS.write_text(json.dumps(kept, indent=1), encoding="utf-8")
        return {"ok": True}

    # ---------- build browser: every published build in the game ----------

    def browse_builds(self, hero_id=None, sort="patch", text="", language="English", start=0, author_id=None):
        try:
            if author_id:
                return {"ok": True, **buildbrowse.author_builds(author_id, hero_id)}
            return {"ok": True, **buildbrowse.browse(hero_id, sort, text, language, int(start or 0))}
        except Exception as exc:
            traceback.print_exc()
            return {"ok": False, "error": f"Couldn't reach the build list ({type(exc).__name__})."}

    def build_updates(self):
        """Saved builds whose author has published a newer version."""
        try:
            return {"ok": True, "updates": buildbrowse.check_updates(self.get_imports())}
        except Exception as exc:
            traceback.print_exc()
            return {"ok": False, "error": f"{type(exc).__name__}: {exc}"}

    def update_build(self, hero_id, build_id):
        """Replace a saved build with the author's latest version, keeping where it came from (video etc.)."""
        old = next((x for x in self.get_imports() if (x["hero_id"], x["build_id"]) == (int(hero_id), int(build_id))), None)
        try:
            res = buildconv.import_build(int(build_id), int(hero_id))
        except Exception as exc:
            return {"ok": False, "error": f"Couldn't reach the build service ({type(exc).__name__})."}
        if not res.get("build"):
            return {"ok": False, "error": res.get("error") or "Build not found."}
        keep = {k: v for k, v in (old or {}).items() if k in ("video_url", "source", "author_id")}
        build = {**res["build"], **keep}
        self.save_import(build)
        return {"ok": True, "build": build}

    # ---------- video inbox: videos waiting for you to keep or discard their build ----------

    def inbox_list(self):
        return {"ok": True, "items": inbox.items()}

    def inbox_add(self, link):
        result = self._creator_call(inbox.add, str(link))
        if not result.get("ok") and "YouTube" in result.get("error", "") and "tiktok" in str(link).lower():
            result["error"] = result["error"].replace("YouTube", "TikTok")
        return result

    def inbox_set_build(self, key, build_id, hero_id=None):
        try:
            return inbox.set_build(str(key), int(build_id), None if hero_id is None else int(hero_id))
        except ValueError as exc:
            return {"ok": False, "error": str(exc)}
        except Exception as exc:
            traceback.print_exc()
            return {"ok": False, "error": f"Couldn't reach the build service ({type(exc).__name__})."}

    def inbox_keep(self, key, hero_id, build_id):
        """Save the chosen build to My builds and take the video out of the inbox."""
        entry = inbox.take(str(key))
        build = next((b for b in (entry or {}).get("builds", []) if (b["hero_id"], b["build_id"]) == (int(hero_id), int(build_id))), None)
        if not build:
            return {"ok": False, "error": "That build isn't in your inbox any more."}
        self.save_import(build)
        return {"ok": True, "build": build}

    def inbox_discard(self, key):
        inbox.take(str(key))
        return {"ok": True}

    def get_crosshairs(self):
        path = data.DATA / "game" / "crosshairs.json"
        return data.read("game", "crosshairs.json") if path.exists() else {"crosshairs": []}

    def get_heatmap(self):
        return data.read("game", "heatmap.json")

    def get_settings(self):
        with SETTINGS_LOCK:
            return self._read_settings()

    def _read_settings(self):
        if not SETTINGS.exists():
            return {}
        text = SETTINGS.read_text(encoding="utf-8")
        try:
            return json.loads(text)
        except json.JSONDecodeError:   # a damaged file: keep what can still be read rather than fail to start
            try:
                return json.JSONDecoder().raw_decode(text)[0]
            except json.JSONDecodeError:
                return {}

    def save_settings(self, settings):
        # The desktop window and phones can save at the same moment: one at a time, and replace the
        # file in one step so a half-written file is never read.
        with SETTINGS_LOCK:
            merged = {**self._read_settings(), **settings}
            tmp = SETTINGS.with_suffix(".tmp")
            tmp.write_text(json.dumps(merged, indent=2), encoding="utf-8")
            os.replace(tmp, SETTINGS)
            return merged

    def phone_key(self):
        """Private key in the phone link, made once and kept in settings."""
        key = self.get_settings().get("phone_key")
        if not key:
            key = secrets.token_urlsafe(9)
            self.save_settings({"phone_key": key})
        return key

    def open_data_folder(self):
        """Show your own files (settings, saved builds, history) in File Explorer."""
        if not self.desktop:
            return {"ok": False}
        data.USER.mkdir(parents=True, exist_ok=True)
        os.startfile(data.USER)
        return {"ok": True, "path": str(data.USER)}

    def set_phone_access(self, on):
        """Turn the phone server on or off; remembered for the next launch."""
        if not self.desktop:
            return {"ok": False, "error": "Phone access can only be changed on the PC."}
        if on and not start_phone_server():
            return {"ok": False, "error": f"Couldn't open port {PHONE_PORT}. Is another copy of the app open?"}
        if not on:
            stop_phone_server()
        self.save_settings({"phone_enabled": bool(on)})
        return {"ok": True, **self.phone_info()}

    def phone_info(self):
        """Links (and QR codes) to open the app on a phone: home Wi-Fi and, if installed, Tailscale."""
        if _phone_server is None:
            return {"enabled": False, "links": [], "port": PHONE_PORT}
        import qrcode
        import qrcode.image.svg
        key, addresses = self.phone_key(), webserver.local_addresses()
        links = []
        for kind, ips in (("home", addresses["home"]), ("tailscale", addresses["tailscale"])):
            for ip in ips[:1]:
                url = f"http://{ip}:{PHONE_PORT}/?key={key}"
                buf = io.BytesIO()
                qrcode.make(url, image_factory=qrcode.image.svg.SvgPathImage, box_size=8, border=2).save(buf)
                links.append({"kind": kind, "url": url, "qr": buf.getvalue().decode()})
        return {"enabled": True, "links": links, "port": PHONE_PORT}

    def item_advice(self, hero_id, enemy_ids, owned_ids=(), minute=None, build_ids=(), fed=None, live=None):
        try:
            return {"ok": True, **advisor.advise(hero_id, enemy_ids, owned_ids, minute, build_ids, fed, live)}
        except Exception as exc:
            traceback.print_exc()
            return {"ok": False, "error": f"Couldn't get item stats ({type(exc).__name__})."}

    def live_match(self, account_id=None):
        """The heroes in the match you're playing now, if the Deadlock API lists it."""
        account_id = str(account_id or self.get_settings().get("account_id") or "").strip()
        if not account_id:
            return {"ok": False, "need_account": True, "error": "Add your Steam friend code first."}
        try:
            match = live.find_match(account_id)
            self.save_settings({"account_id": account_id})
            return {"ok": True, "match": match, "game_running": live.game_running()}
        except ValueError:
            return {"ok": False, "need_account": True, "error": "That isn't a friend code (numbers only)."}
        except Exception as exc:
            traceback.print_exc()
            return {"ok": False, "error": f"Couldn't reach the Deadlock API ({type(exc).__name__})."}

    def live_status(self):
        """Your current match as read from the game's log: id, heroes (from the live broadcast), start, end."""
        account = lambda: self.get_settings().get("account_id") or live.steam_account()
        return {"ok": True, **live.watcher(account).status()}

    # ---------- natural voice for the reminders (Kokoro, runs on this PC) ----------
    def tts_status(self):
        return {"ok": True, **tts.status()}

    def tts_download(self):
        return {"ok": True, **tts.start_download()}

    def tts_say(self, text, voice=None, speed=1.0):
        try:
            return {"ok": True, "url": tts.say(str(text)[:300], voice or tts.DEFAULT_VOICE, speed)}
        except Exception as exc:
            traceback.print_exc()
            return {"ok": False, "url": None, "error": f"{type(exc).__name__}: {exc}"}

    # ---------- add-ons ----------
    def set_streamdeck(self, on):
        """Turn the Stream Deck add-on on or off: the plugin's control channel on 127.0.0.1:8770."""
        if not self.desktop:
            return {"ok": False, "error": "Turn the Stream Deck on from the PC."}
        ok = remote.start() if on else (remote.stop() or True)
        if not ok:
            return {"ok": False, "error": f"Port {remote.PORT} is in use by another program."}
        self.save_settings({"streamdeck_enabled": bool(on)})
        return {"ok": True, "on": remote.running()}

    def live_note(self, text):
        """The Match screen reports what it did with the live status (for logs/live.log)."""
        live.diag(f"screen: {str(text)[:200]}")

    # ---------- extra numbers from the Deadlock API (app/stats.py) ----------
    @staticmethod
    def _stats_call(fn, *args):
        try:
            return {"ok": True, **fn(*args)}
        except Exception as exc:
            traceback.print_exc()
            return {"ok": False, "error": f"Couldn't reach the Deadlock API ({type(exc).__name__})."}

    def _account(self, account_id=None):
        return str(account_id or self.get_settings().get("account_id") or (live.steam_account() if self.desktop else "") or "").strip()

    def player_profile(self, account_id=None):
        """Your rank, region, last 30 days, heroes, best teammates and rivals (Match History)."""
        account = self._account(account_id)
        if not account:
            return {"ok": False, "need_account": True, "error": "Add your Steam friend code first."}
        return self._stats_call(stats.profile, account)

    def friends_feed(self, account_ids):
        return self._stats_call(lambda ids: {"matches": stats.friends_feed(ids)}, list(account_ids or []))

    def lobby_scout(self, accounts):
        """Ranks and hero stats for the players in your match: {hero_id: account_id}."""
        return self._stats_call(stats.lobby, accounts or {}, self._account() or None)

    def hero_numbers(self, hero_id):
        return self._stats_call(stats.hero_stats, int(hero_id))

    def meta_stats(self):
        return self._stats_call(stats.meta)

    def leaderboard(self, region="NAmerica", hero_id=None):
        return self._stats_call(stats.leaderboard, str(region), int(hero_id) if hero_id else None)

    def recent_matches(self, account_id, count=5):
        try:
            result = matches.recent_matches(account_id, int(count))
            self.save_settings({"account_id": str(account_id).strip()})
            return {"ok": True, **result}
        except Exception as exc:  # shown in the UI instead of failing silently
            traceback.print_exc()
            return {"ok": False, "error": f"{type(exc).__name__}: {exc}"}


def main():
    # The window usually sits behind the game. Stop WebView2 from throttling timers in hidden or
    # covered windows, or timer alerts could fire up to a minute late.
    os.environ.setdefault("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", " ".join([
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
        "--disable-backgrounding-occluded-windows",
        "--autoplay-policy=no-user-gesture-required",
    ]))
    window = webview.create_window(
        "WTF Deadlock  ·  NEW USER TEST (blank profile)" if data.NEW_USER else "WTF Deadlock",
        # A plain file path makes pywebview serve the UI from its own local http server. YouTube's
        # player refuses to play on file:// pages (Error 153: no referrer), but works over http.
        url=str(UI) + "#app",   # "#app" tells the page it is in the app window, not a browser
        js_api=Api(),
        width=1280,
        height=820,
        min_size=(900, 600),
        background_color="#14110f",
    )
    remote.Handler.window = window
    if Api().get_settings().get("streamdeck_enabled"):   # the Stream Deck is an optional add-on
        remote.start(window)
    if Api().get_settings().get("phone_enabled"):   # phone access is off until turned on in "Open on phone"
        start_phone_server()
    webview.start()


if __name__ == "__main__":
    main()
