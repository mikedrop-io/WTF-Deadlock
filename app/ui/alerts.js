"use strict";
// Timer alerts: a warning shortly before each event and a call when it happens, with a chime and an
// on-screen banner. Spoken by a natural voice (Kokoro, made on this PC by app/tts.py once its model is
// downloaded) or a Windows voice (speechSynthesis). Uses globals from app.js.

const Alerts = (() => {
  const CATEGORIES = [
    ["jungle", "Jungle first spawns", true],
    ["camps", "Camp respawns (Cleared button)", true],
    ["midboss", "Mid Boss respawn (Killed button)", true],
    ["urn", "Soul Urn", true],
    ["rift", "Unstable Rift", true],
    ["powerups", "Power-up crates & bridge buffs", true],
    ["pickups", "Crates, snacks & breakables", false],
    ["other", "Breakable buff levels, Guardians, Patron", false],
  ];
  const DEFAULTS = {
    enabled: true, voice: true, chime: true, banner: true, showMap: true, muted: false,
    warn: 30, volume: 0.9, rate: 1.05, voiceName: "",
    cats: Object.fromEntries(CATEGORIES.map(([id, , on]) => [id, on])),
  };
  const WINDOW = 2.5;          // seconds after a moment during which it still fires (covers timer ticks)

  let cfg = structuredClone(DEFAULTS);
  const fired = new Map();     // "key|phase" -> target time
  let lastT = 0, audio = null;
  let natural = { installed: false, voices: [], download: {} };   // app/tts.py status
  let playing = null;          // the natural-voice clip playing now
  const NATURAL = "kokoro:";   // voiceName prefix for a natural voice

  // ---------- firing ----------
  function check(t) {
    if (t < lastT - 1) {       // timer moved backwards: allow moments ahead of us to fire again
      for (const [k, target] of fired) if (target > t) fired.delete(k);
    }
    lastT = t;
    if (!cfg.enabled) return;
    const due = { warn: [], now: [] };
    for (const c of alertCandidates()) {
      if (!cfg.cats[c.cat]) continue;
      const moments = [["now", c.at]];
      if (cfg.warn > 0 && c.at - cfg.warn > 0) moments.push(["warn", c.at - cfg.warn]);
      for (const [phase, target] of moments) {
        const k = `${c.key}|${phase}`;
        if (fired.has(k) || t < target) continue;
        fired.set(k, target);
        if (t - target <= WINDOW) due[phase].push(c);   // skipped if the timer jumped past it
      }
    }
    const warnText = warnLine(due.warn);
    if (warnText) announce("warn", warnText, due.warn);
    const nowText = nowLines(due.now);
    if (nowText) announce("now", nowText, due.now);
  }

  // "Small camps, power-up crates and bridge buffs in 30 seconds."
  function warnLine(items) {
    if (!items.length) return "";
    const approx = items.every(c => c.approx) ? "about " : "";
    return `${list(items.map(c => c.say))} in ${approx}${cfg.warn} seconds.`;
  }

  // "Small camps are up." / "Soul Urn is up." Events with their own wording are said separately.
  function nowLines(items) {
    const plain = items.filter(c => !c.now), custom = items.filter(c => c.now);
    const lines = [];
    if (plain.length) {
      const plural = plain.length > 1 || plain[0].plural;
      lines.push(`${list(plain.map(c => c.say))} ${plural ? "are" : "is"} up.`);
    }
    for (const c of custom) lines.push(`${c.now}.`);
    return lines.join(" ");
  }

  // Names after the first are lowercased mid-sentence unless they're proper names (Soul Urn, Mid Boss...).
  function list(items) {
    const u = [...new Set(items)].map((s, i) => i && /^(Small|Medium|Large|Power|Bridge|Crates|Healing|Level)/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);
    return u.length < 2 ? u[0] : `${u.slice(0, -1).join(", ")} and ${u.at(-1)}`;
  }

  function announce(phase, text, items = []) {
    if (cfg.banner) banner(phase, text);
    if (phase === "warn" && cfg.showMap && items.some(c => c.map?.length)) MapView.focusAlerts();
    if (cfg.muted) return;   // muted: banners and map circles only, no voice or chime
    const speakNow = () => { if (cfg.voice) speak(text); };
    if (cfg.chime) { chime(phase); setTimeout(speakNow, 450); } else speakNow();
  }

  function reset() { fired.clear(); lastT = 0; }

  // ---------- output ----------
  // A natural voice when one is picked and downloaded, else the Windows voice (also if it fails).
  async function speak(text) {
    if (cfg.voiceName.startsWith(NATURAL) && natural.installed) {
      const res = await api.tts_say(text, cfg.voiceName.slice(NATURAL.length), cfg.rate).catch(() => null);
      if (res?.url) {
        if (cfg.muted || !cfg.voice) return;
        const a = new Audio(res.url);
        a.volume = cfg.volume;
        if (playing) await new Promise(r => { playing.addEventListener("ended", r, { once: true }); setTimeout(r, 6000); });
        playing = a;
        a.addEventListener("ended", () => { if (playing === a) playing = null; });
        return a.play().catch(() => windowsSpeak(text));
      }
    }
    windowsSpeak(text);
  }

  function windowsSpeak(text) {
    if (!("speechSynthesis" in window)) return;
    const u = new SpeechSynthesisUtterance(text);
    const v = speechSynthesis.getVoices().find(v => v.name === cfg.voiceName);
    if (v) u.voice = v;
    u.volume = cfg.volume;
    u.rate = cfg.rate;
    speechSynthesis.speak(u);
  }

  function chime(phase) {
    try {
      audio ??= new AudioContext();
      if (audio.state === "suspended") audio.resume();
      const notes = phase === "now" ? [880, 1175] : [660];
      notes.forEach((freq, i) => {
        const o = audio.createOscillator(), g = audio.createGain(), at = audio.currentTime + i * 0.16;
        o.type = "sine";
        o.frequency.value = freq;
        g.gain.setValueAtTime(0, at);
        g.gain.linearRampToValueAtTime(0.25 * cfg.volume, at + 0.02);
        g.gain.exponentialRampToValueAtTime(0.001, at + 0.35);
        o.connect(g).connect(audio.destination);
        o.start(at);
        o.stop(at + 0.4);
      });
    } catch { /* audio unavailable: banner and voice still work */ }
  }

  function banner(phase, text) {
    const el = document.createElement("div");
    el.className = `toast ${phase}`;
    el.innerHTML = `<span class="toast-clock">${fmtTime(elapsed())}</span><span>${esc(text)}</span>`;
    $("#toasts").prepend(el);
    setTimeout(() => el.classList.add("leaving"), 7000);
    setTimeout(() => el.remove(), 7600);
    $("#clock").classList.remove("pulse");
    void $("#clock").offsetWidth;   // restart the clock pulse animation
    $("#clock").classList.add("pulse");
  }

  // ---------- settings panel ----------
  function save() { api.save_settings({ alerts: cfg }); }

  function fillVoices() {
    const voices = "speechSynthesis" in window ? speechSynthesis.getVoices() : [];
    const nat = natural.installed ? `<optgroup label="Natural voices">${natural.voices.map(([id, name]) =>
      `<option value="${NATURAL}${esc(id)}">${esc(name)}</option>`).join("")}</optgroup>` : "";
    $("#al-voice-name").innerHTML = nat + `<optgroup label="Windows voices"><option value="">System default</option>` +
      voices.map(v => `<option>${esc(v.name)}</option>`).join("") + `</optgroup>`;
    $("#al-voice-name").value = cfg.voiceName;
    fillNatural();
  }

  // Under the voice menu: offer the natural voices, show the download, or say they're ready.
  function fillNatural() {
    const p = $("#al-natural"), d = natural.download || {};
    if (!natural.engine) { p.textContent = ""; return; }
    if (natural.installed) {
      p.textContent = cfg.voiceName.startsWith(NATURAL) ? "Natural voice, made on this PC." : "Natural voices are ready: pick one above.";
    } else if (d.running) {
      p.textContent = `Downloading natural voices… ${Math.round(100 * d.done / d.total)}%`;
    } else {
      p.innerHTML = `<button class="link" id="al-natural-get">Get natural voices</button> (one-time ${Math.round(d.total / 1e6)} MB download; free, runs on this PC)` +
        (d.error ? ` <span class="warn-text">${esc(d.error)}</span>` : "");
      $("#al-natural-get").addEventListener("click", downloadNatural);
    }
  }

  async function downloadNatural() {
    natural = { ...natural, ...(await api.tts_download().catch(() => ({}))) };
    fillNatural();
    while (natural.download?.running) {
      await new Promise(r => setTimeout(r, 1000));
      natural = { ...natural, ...(await api.tts_status().catch(() => ({}))) };
      fillNatural();
    }
    if (natural.installed) {
      cfg.voiceName = NATURAL + natural.default_voice;   // switch to it right away
      save();
      fillVoices();
      speak("Natural voice ready.");
    }
  }

  function init() {
    const saved = DATA.settings.alerts || {};
    cfg = { ...structuredClone(DEFAULTS), ...saved, cats: { ...DEFAULTS.cats, ...(saved.cats || {}) } };

    $("#al-cats").innerHTML = CATEGORIES.map(([id, label]) =>
      `<label class="check"><input type="checkbox" data-cat="${id}" ${cfg.cats[id] ? "checked" : ""}> ${esc(label)}</label>`).join("");
    for (const [id, key] of [["#al-enabled", "enabled"], ["#al-voice", "voice"], ["#al-chime", "chime"], ["#al-banner", "banner"], ["#al-showmap", "showMap"]]) {
      $(id).checked = cfg[key];
      $(id).addEventListener("change", e => { cfg[key] = e.target.checked; save(); syncDisabled(); });
    }
    $("#al-warn").value = String(cfg.warn);
    $("#al-warn").addEventListener("change", e => { cfg.warn = +e.target.value; save(); });
    $("#al-volume").value = cfg.volume;
    $("#al-volume").addEventListener("change", e => { cfg.volume = +e.target.value; save(); });
    $("#al-rate").value = cfg.rate;
    $("#al-rate").addEventListener("change", e => { cfg.rate = +e.target.value; save(); });
    $("#al-voice-name").addEventListener("change", e => { cfg.voiceName = e.target.value; save(); fillNatural(); });
    $("#al-cats").addEventListener("change", e => { cfg.cats[e.target.dataset.cat] = e.target.checked; save(); });
    $("#al-test").addEventListener("click", () => {
      announce("warn", `Small camps in ${cfg.warn || 30} seconds.`, [{ cat: "jungle", icon: "small_camp" }]);
      setTimeout(() => announce("now", "Soul Urn is up.", [{ cat: "urn", icon: "soul_urn" }]), 4000);
    });
    fillVoices();
    if ("speechSynthesis" in window) speechSynthesis.addEventListener("voiceschanged", fillVoices);
    api.tts_status().then(res => { if (res?.ok) { natural = res; fillVoices(); } }).catch(() => {});
    $("#t-mute").addEventListener("click", () => toggle("muted"));
    syncDisabled();
  }

  function syncDisabled() {
    $("#alert-settings").classList.toggle("off", !cfg.enabled);
    const b = $("#t-mute");
    b.classList.toggle("on", !!cfg.muted);
    b.setAttribute("aria-pressed", String(!!cfg.muted));
    b.textContent = cfg.muted ? "🔇 Muted" : "🔊 Sound";
    b.title = cfg.muted ? "Reminders are silent (banners still show). Click to hear them again."
      : "Mute the spoken reminders and chimes. Banners still show.";
  }

  // Used by the map to circle what the alerts are warning about.
  const warnSeconds = () => (cfg.enabled ? cfg.warn || 30 : 0);
  const isOn = cat => cfg.enabled && !!cfg.cats[cat];

  // Used by the Stream Deck: flip a setting and keep the on-screen checkbox in sync.
  const CHECKBOX = { enabled: "#al-enabled", voice: "#al-voice", chime: "#al-chime", banner: "#al-banner", showMap: "#al-showmap" };
  function toggle(key) {
    cfg[key] = !cfg[key];
    if (CHECKBOX[key]) $(CHECKBOX[key]).checked = cfg[key];
    if (key === "voice" && !cfg.voice || key === "muted" && cfg.muted) {
      if ("speechSynthesis" in window) speechSynthesis.cancel();
      if (playing) { playing.pause(); playing = null; }
    }
    save();
    syncDisabled();
    return cfg[key];
  }
  const get = key => cfg[key];

  return { init, check, reset, warnSeconds, isOn, toggle, get };
})();
