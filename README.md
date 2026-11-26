# WTF Deadlock

**New to Deadlock or to MOBAs? Start here.**

A free desktop app for Valve's Deadlock with no ads.

 Keep it open while you play: it fills in your match by itself, tells you when camps come back, and shows what to buy against the enemy team.

## Get it

1. Download **`WTFDeadlock.exe`** from [**Releases**](../../releases). There's nothing to install. It runs on Windows 10 or 11.
2. In Steam, right-click **Deadlock** → **Properties** → **Launch Options**, and type `-condebug`. This lets the app see when your match starts.
3. Play a match with the app open.

If Windows says **"Windows protected your PC"**, click **More info → Run anyway**. You'll only see this the first time. For step-by-step help, see the [setup guide](docs/setup.md).

---

## Match: your live match, filled in for you

![The Match page filling itself in when a match starts](docs/media/match.gif)

You don't type anything during a match. Here's what happens:

1. **The match starts.** The app reads the game's log, finds both teams, and fills in all 12 heroes. The timer syncs to the in-game clock.
2. **The scoreboard updates every 30 seconds.** It shows each player's souls (the game's money), kills, deaths, assists and items, like holding Tab in-game.
3. **Camp timers.** Camps are the neutral monsters in the jungle that give souls. Press **Small**, **Medium** or **Large** when you clear one, and it counts down until it's back. The Mid Boss timer works the same way.
4. **Next 5 minutes** lists what's spawning soon, so you know where to be.
5. **Map** shows where every camp, buff and objective is.
6. **Counter Items** suggests what to buy against each enemy hero, based on millions of real matches.

## Builds: what to buy, step by step

![Browsing builds and opening one](docs/media/builds.gif)

A build is a shopping list for one hero. **Browse all** lists every build players have published in the game, most popular first. Save the ones you like and compare two side by side. You can also add a build from its ID or a YouTube/TikTok link. Saved builds tell you when their author updates them.

## Heroes: learn any hero

![Opening a hero page](docs/media/heroes.gif)

Every hero, sorted by role and difficulty. Each hero page explains how to play them, what each ability does and its upgrades, combos to try, and a short list of guide videos.

## Home: what's new

![The Home page](docs/media/home.gif)

Patch notes, who's streaming Deadlock right now, and new videos, sorted into guides, patch news and highlights.

## Crosshairs

![Browsing crosshairs](docs/media/crosshairs.gif)

About 2,700 crosshairs with previews. Click **Copy code**, then paste it in-game under **Settings → Crosshair → Import**.

## Also inside

- **Match History:** your recent matches and where your souls came from. Paste your Steam friend code once.
- **Meta:** hero tiers from the last two weeks of matches, what an average game looks like, and the leaderboard.
- **On your phone:** click **📱 Open on phone** and scan the QR code to use the app on a second screen.
- **Stream Deck (optional):** timer keys for camps, the Mid Boss and the Unstable Rift. Install `streamdeck/dist/com.deadlocktrainer.remote.streamDeckPlugin`, then turn it on under **Match → ⚙ → Add-ons**.

## Is it safe?

Yes. The app only reads the log file the game writes, plus public match data from the community [Deadlock API](https://deadlock-api.com/). It never touches the game's memory or files, and it never presses keys in the game.

Your settings, saved builds and history stay on your PC in `%APPDATA%\WTF Deadlock`, so updating the app keeps everything.

---

## For developers

Players can skip this. It's only for people who want to change the app's code.

- **Run from source:** install Python 3.12+, then double-click `run.bat`.
- **Test in a browser:** `python -m app.devserver` opens http://127.0.0.1:8765.
- **Build the .exe:** `pip install -r requirements-dev.txt`, then `python scripts/build_exe.py`.
- **After a game patch:** `python scripts/fetch_game_data.py`.

## License

The code is under the [MIT License](LICENSE). Deadlock, its heroes and its art belong to Valve. This app isn't made by or affiliated with Valve.
