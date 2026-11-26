# How to set up

About 5 minutes. Steps 1 to 3 are all you need. The rest is optional.

## 1. Open the app
1. Download **`WTFDeadlock.exe`** from **Releases**.
2. Double-click it. There's nothing to install.
3. If Windows says **"Windows protected your PC"**, click **More info → Run anyway**. This only happens the first time.

## 2. Let the app see your matches
This lets the Match page fill itself in. You only do it once.

1. In Steam, right-click **Deadlock** → **Properties**.
2. In **Launch Options**, type `-condebug`.
3. Close the window and restart Deadlock if it's open.

## 3. Play a match
Keep the app open while you play. When a normal match loads, the **Match** page:
- fills in both teams
- starts the timer at 0:00, synced to the game clock
- shows the scoreboard, camp timers, and items that counter the enemy team

You don't need to type or click anything in-game. Street Brawl and other modes are skipped.

---

## Optional

**Match History.** Open **Match History** and press **Load matches**. If the box is empty, paste your Steam friend code. You can find it in Steam → **Friends** → **Add a Friend**.

**Builds.** On **Builds**, paste a build ID or a YouTube / TikTok link and press **Add**. Hover the **?** next to "Add a build" for help.

**On your phone.** Click **📱 Open on phone** in the app, turn on phone access, and scan the QR code. Your phone needs to be on the same Wi-Fi.
- Can't connect? Set your PC's network to **Private**, and allow the app through the firewall when Windows asks.

**Stream Deck.** Install `com.deadlocktrainer.remote.streamDeckPlugin`, then turn it on in the app under **Match → ⚙ → Add-ons**.

---

## Something not working?
| Problem | Fix |
|---|---|
| The Match page doesn't fill in | Check that `-condebug` is in the launch options, then restart Deadlock. |
| "You aren't in this match" | Load your Steam friend code once on **Match History**. |
| The phone won't connect | Set your PC's network to **Private** and allow the firewall prompt. |
