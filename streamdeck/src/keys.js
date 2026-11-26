// Draws each Stream Deck timer key as a 144x144 SVG from the app's live state.
// A key shows a picture of what it times. Ready: picture + name + READY in green.
// Counting: the picture dims, the time sits on top, and the whole key fills with orange from the bottom up,
// brighter in the last 30 seconds. The time stays white so it reads over the fill.

const fs = require("fs");
const path = require("path");

const C = { bg: "#050606", text: "#f7e9d5", muted: "#a39686", green: "#7bd389", orange: "#dd6638", dim: "#1a1a1a" };

// Pictures, copied next to the plugin by build.py (the same icons the app's map uses).
const IMG = path.join(__dirname, "..", "imgs", "keys");
const pic = name => {
  try { return "data:image/png;base64," + fs.readFileSync(path.join(IMG, name + ".png")).toString("base64"); }
  catch { return null; }
};

// The rift has no game icon in the app yet, so it's drawn here.
const RIFT_SVG = `
  <polygon points="72,16 112,39 112,85 72,108 32,85 32,39" fill="#221338" stroke="#a77bff" stroke-width="5"/>
  <path d="M72 32 C86 48 62 58 76 74 C82 84 68 90 72 94" stroke="#d9c2ff" stroke-width="9" fill="none" stroke-linecap="round"/>
  <circle cx="72" cy="62" r="14" fill="#a77bff" opacity=".75"/>`;

// kind -> what it is, its picture, and where its timer lives in the app's state
const TIMERS = {
  small: { name: "Small camp", img: "camp_small", camp: "small_camp" },
  medium: { name: "Medium camp", img: "camp_medium", camp: "medium_camp" },
  large: { name: "Large camp", img: "camp_large", camp: "large_camp" },
  midboss: { name: "Mid Boss", img: "rejuvenator" },
  rift: { name: "Unstable Rift", svg: RIFT_SVG },
};
const pics = {};
for (const [kind, t] of Object.entries(TIMERS)) if (t.img) pics[kind] = pic(t.img);

const fill = p => Math.min(1, Math.max(0, p));   // how much of the key the countdown has filled

const fmt = s => {
  s = Math.max(0, Math.ceil(s));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

function picture(kind, faded) {
  const t = TIMERS[kind];
  const op = faded ? ' opacity="0.28"' : "";
  if (t.svg) return `<g${op} transform="translate(72 52) scale(0.75) translate(-72 -62)">${t.svg}</g>`;
  return pics[kind] ? `<image href="${pics[kind]}" xlink:href="${pics[kind]}" x="34" y="10" width="76" height="76"${op}/>` : "";
}

function key(kind, { time = null, status = "READY", statusColor = C.green, warn = false, progress = null, bg = C.bg }) {
  const t = TIMERS[kind];
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="144" height="144" viewBox="0 0 144 144">
  <rect width="144" height="144" fill="${bg}"/>
  ${progress !== null ? `<rect x="0" y="${(144 * (1 - fill(progress))).toFixed(1)}" width="144" height="${(144 * fill(progress)).toFixed(1)}" fill="${C.orange}" opacity="${warn ? 0.55 : 0.35}"/>` : ""}
  ${picture(kind, time !== null)}
  ${time !== null ? `<text x="72" y="66" text-anchor="middle" font-family="Segoe UI, Arial" font-weight="800" font-size="40" fill="${C.text}" stroke="#000" stroke-width="5" stroke-opacity=".55" paint-order="stroke">${time}</text>` : ""}
  <text x="72" y="${time !== null ? 104 : 108}" text-anchor="middle" font-family="Segoe UI, Arial" font-weight="600" font-size="17" fill="#cfc4b6">${t.name}</text>
  ${status ? `<text x="72" y="131" text-anchor="middle" font-family="Segoe UI, Arial" font-weight="800" font-size="19" fill="${statusColor}">${status}</text>` : ""}
</svg>`;
}

// What a timer key shows. Returns { image, counting } so plugin.js knows what a press should do.
function render(kind, s) {
  if (!TIMERS[kind]) return null;
  if (!s || !s.ready) return key(kind, { status: "APP CLOSED", statusColor: C.muted, bg: C.dim });
  const warn = left => left <= (s.warn || 30);
  const counting = (left, total, status = "") => key(kind, { time: fmt(left), status, warn: warn(left), progress: total ? 1 - left / total : null });

  if (TIMERS[kind].camp) {
    const c = s.camps[TIMERS[kind].camp];
    if (c.first_spawn_in != null) return counting(c.first_spawn_in, c.first_spawn, "1ST SPAWN");
    if (c.next_respawn_in != null) return counting(c.next_respawn_in, c.respawn, c.waiting > 1 ? `+${c.waiting - 1} MORE` : "");
    return key(kind, {});
  }
  if (kind === "midboss") {
    const m = s.midboss;
    return m.alive ? key(kind, {}) : counting(m.respawn_in, m.respawn_total);
  }
  if (kind === "rift") {
    const r = s.rift || {};
    return r.respawn_in != null ? counting(r.respawn_in, r.respawn_total) : key(kind, {});
  }
}

// Is this key counting down right now? (A press then resets it instead of starting it.)
function isCounting(kind, s) {
  if (!s || !s.ready) return false;
  if (TIMERS[kind].camp) return s.camps[TIMERS[kind].camp].next_respawn_in != null;
  if (kind === "midboss") return !s.midboss.alive;
  if (kind === "rift") return s.rift?.respawn_in != null;
  return false;
}

const toDataUrl = svg => "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64");

module.exports = { render, isCounting, toDataUrl, TIMERS };
