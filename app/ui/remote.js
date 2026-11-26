"use strict";
// Stream Deck bridge: app/remote.py calls Remote.state() and Remote.run() through the window.
// Actions reuse the on-screen buttons so a key press does exactly what a click does.

const Remote = (() => {
  const TIERS = ["small_camp", "medium_camp", "large_camp", "sinners_sacrifice"];
  // Unstable Rift: the Stream Deck's own countdown, started when you see one (a new one every 7:00).
  let riftAt = null;
  const riftEvery = () => DATA.timeline.map_events.find(e => e.id === "unstable_rift")?.interval || 420;

  function run(action, arg) {
    if (!DATA) return { ok: false, error: "app still loading" };
    const click = sel => { const el = $(sel); if (!el) throw new Error(`no control ${sel}`); el.click(); };
    switch (action) {
      case "toggle": click("#t-start"); break;
      case "reset": click("#t-reset"); break;
      case "nudge": nudge(Number(arg) || 0); break;
      case "clear":
        if (!TIERS.includes(arg)) return { ok: false, error: `unknown camp ${arg}` };
        if (!timer.running && elapsed() === 0) return { ok: false, error: "timer not started" };
        click(`[data-clear="${arg}"]`);
        break;
      case "undo":
        if (arg !== "midboss" && !TIERS.includes(arg)) return { ok: false, error: `unknown timer ${arg}` };
        if ($(`[data-undo="${arg}"]`)?.hidden !== false) return { ok: false, error: "nothing to undo" };
        click(`[data-undo="${arg}"]`);
        break;
      case "midboss":
        if (!timer.running && elapsed() === 0) return { ok: false, error: "timer not started" };
        click("#midboss-kill");
        break;
      case "rift":
        if (!timer.running && elapsed() === 0) return { ok: false, error: "timer not started" };
        riftAt = elapsed() + riftEvery();
        break;
      case "rift_reset": riftAt = null; break;
      case "alerts": Alerts.toggle("enabled"); break;
      case "voice": Alerts.toggle("voice"); break;
      case "mute": Alerts.toggle("muted"); break;
      // The Stream Deck's Map and Timer keys both open the Match screen, which now holds both.
      case "view": click(`.nav[data-view="${arg === "map" || arg === "timer" ? "match" : arg}"]`); break;
      default: return { ok: false, error: `unknown action ${action}` };
    }
    return { ok: true, state: state() };
  }

  function state() {
    if (!DATA) return { ready: false };
    const t = elapsed();
    if (riftAt != null && t < riftAt - riftEvery() - 1) riftAt = null;   // the match timer was reset or rewound
    const midbossResp = DATA.timeline.objectives.find(o => o.id === "midboss").respawn_after_kill;
    const camps = {};
    for (const c of DATA.timeline.jungle) {
      const timers = (tracker[c.id] || []).map(x => x.readyAt - t);
      const pending = timers.filter(s => s > 0).sort((a, b) => a - b);
      camps[c.id] = {
        first_spawn_in: t < c.first_spawn ? c.first_spawn - t : null,
        first_spawn: c.first_spawn,
        respawn: c.respawn_after_clear,
        next_respawn_in: pending[0] ?? null,
        waiting: pending.length,
        just_up: timers.filter(s => s <= 0).length,
      };
    }
    const upcoming = alertCandidates()
      .filter(c => c.at > t && (!Alerts.get("enabled") || Alerts.isOn(c.cat)))  // follows the Announce settings
      .sort((a, b) => a.at - b.at);
    const next = upcoming[0];
    const sameTime = next ? upcoming.filter(c => c.at === next.at).map(c => c.say) : [];
    return {
      ready: true,
      clock: t,
      running: timer.running,
      started: timer.running || t > 0,
      warn: Alerts.warnSeconds() || 30,
      camps,
      midboss: {
        alive: midboss.respawnAt == null || t >= midboss.respawnAt,
        respawn_in: midboss.respawnAt != null && t < midboss.respawnAt ? midboss.respawnAt - t : null,
        kills: midboss.kills,
        respawn_total: midboss.kills ? midbossResp[Math.min(midboss.kills - 1, midbossResp.length - 1)] : null,
      },
      rift: {
        respawn_in: riftAt != null && t < riftAt ? riftAt - t : null,
        respawn_total: riftEvery(),
      },
      next: next ? { say: sameTime.join(" + "), in: next.at - t, approx: !!next.approx } : null,
      alerts: Alerts.get("enabled"),
      voice: Alerts.get("voice"),
      view: document.querySelector(".nav.active")?.dataset.view,
    };
  }

  return { run, state };
})();
