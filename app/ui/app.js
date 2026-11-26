"use strict";

// ---------- bridge to Python ----------
// Desktop: pywebview exposes window.pywebview.api. Browser (app/devserver.py): same calls over HTTP.
const api = new Proxy({}, {
  get: (_, name) => (...args) =>
    window.pywebview
      ? window.pywebview.api[name](...args)
      : fetch(`/api/${name}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(args) }).then(r => r.json()),
});

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtTime = s => { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const num = n => (n ?? 0).toLocaleString();
const tierClass = t => t ? "tier-" + t.replace("+", "p") : "";

let DATA = null;
// The app window loads the UI from pywebview's local http server with "#app" on the address
// (YouTube won't play on file:// pages). Without it the page is in a browser: dev UI or phone.
const IN_APP = location.hash === "#app" || location.protocol === "file:";
const IN_BROWSER = !IN_APP;

// ---------- startup ----------
let started = false;
async function start() {
  if (started) return;
  started = true;
  DATA = await api.bootstrap();
  initNav();
  initPhone();
  Home.init();
  initHeroes();
  BuildsPage.init();
  ItemsPage.init();
  Crosshairs.init();
  initTimer();
  MapView.init();
  initMatches();
  initAddons();
  Stats.init();
  Welcome.init();
}

// ---------- add-ons: extras that only matter if you have the hardware ----------
function initAddons() {
  const box = $("#addon-streamdeck"), msg = $("#addon-streamdeck-msg");
  if (IN_BROWSER) { $("#addons").hidden = true; return; }
  box.checked = !!DATA.settings.streamdeck_enabled;
  box.addEventListener("change", async () => {
    const res = await api.set_streamdeck(box.checked);
    if (!res.ok) { box.checked = false; msg.textContent = res.error; return; }
    DATA.settings.streamdeck_enabled = res.on;
    msg.textContent = res.on ? "On. Your Stream Deck keys control this app while it's open." : "Off. The Stream Deck plugin shows \"app closed\".";
  });
}
// Wait until every script (alerts.js, home.js, map.js) has run before starting.
function boot() {
  if (IN_BROWSER) start();  // browser via app/devserver.py or the phone server
  else if (window.pywebview?.api?.bootstrap) start();
  else window.addEventListener("pywebviewready", start);
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
else boot();

// ---------- links open inside the app ----------
// YouTube videos play in the app's own player; any other page opens in a WTF Deadlock window
// (in a browser tab when testing through app/devserver.py).
function youtubeId(url) {
  const m = String(url).match(/^https:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/)|youtu\.be\/)([\w-]{11})/);
  return m && m[1];
}

function tiktokId(url) {
  const m = String(url).match(/^https:\/\/(?:www\.)?tiktok\.com\/(?:@[\w.-]+\/video|v|embed(?:\/v2)?)\/(\d{8,25})/);
  return m && m[1];
}

function openLink(url, title = "") {
  if (!/^https?:\/\//i.test(url)) return;
  const id = youtubeId(url), tt = !id && tiktokId(url);
  if (id || tt) {
    $("#video-title").textContent = title;
    $("#video-frame").src = id ? `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`
      : `https://www.tiktok.com/player/v1/${tt}?autoplay=1&description=1&rel=0`;
    $(".video-box").classList.toggle("vertical", !!tt);   // TikToks are tall
    $("#video-modal").hidden = false;
  } else if (IN_BROWSER) window.open(url, "_blank", "noopener");
  else api.open_url(url, title);
}

// F5 or Ctrl+R reloads the screens, to pick up UI changes without restarting the app.
document.addEventListener("keydown", e => {
  if (e.key === "F5" || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r")) { e.preventDefault(); location.reload(); }
});

function closeVideo() {
  $("#video-modal").hidden = true;
  $("#video-frame").src = "about:blank";   // stops the sound
}

document.addEventListener("click", e => {
  const a = e.target.closest('a[href^="http"]');
  if (!a) return;
  e.preventDefault();
  openLink(a.href, a.querySelector(".vt, h2, .ttl")?.textContent || a.textContent.trim());
});
document.addEventListener("DOMContentLoaded", () => {
  $("#video-close").addEventListener("click", closeVideo);
  $("#video-modal").addEventListener("click", e => { if (e.target.id === "video-modal") closeVideo(); });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("#video-modal").hidden) closeVideo(); });
});

// Phone access: QR codes for the app's phone server (only meaningful in the desktop window).
function initPhone() {
  const btn = $("#phone-open");
  if (IN_BROWSER) { btn.hidden = $("#data-open").hidden = true; return; }   // already on a phone/browser
  $("#data-open").addEventListener("click", () => api.open_data_folder());
  // Phone access is off until the user turns it on here (that's when Windows asks about the firewall).
  const show = info => {
    $("#phone-off").hidden = info.enabled;
    $("#phone-on").hidden = $(".phone-help").hidden = $("#phone-disable").hidden = !info.enabled;
    $("#phone-links").innerHTML = info.links.length ? info.links.map(l => `
      <div class="phone-link">
        <div class="qr">${l.qr}</div>
        <b>${l.kind === "home" ? "Home Wi-Fi" : "Tailscale (works anywhere)"}</b>
        <code>${esc(l.url.split("?")[0])}</code>
      </div>`).join("") : `<div class="hint">No network found on this PC.</div>`;
  };
  const toggle = async on => {
    $("#phone-msg").textContent = on ? "Turning on…" : "";
    const res = await api.set_phone_access(on);
    $("#phone-msg").textContent = res.ok ? "" : res.error;
    if (res.ok) show(res);
  };
  btn.addEventListener("click", async () => {
    $("#phone-modal").hidden = false;
    $("#phone-msg").textContent = "";
    show(await api.phone_info());
  });
  $("#phone-enable").addEventListener("click", () => toggle(true));
  $("#phone-disable").addEventListener("click", () => toggle(false));
  const close = () => $("#phone-modal").hidden = true;
  $("#phone-close").addEventListener("click", close);
  $("#phone-modal").addEventListener("click", e => { if (e.target.id === "phone-modal") close(); });
}

function initNav() {
  $$(".nav").forEach(btn => btn.addEventListener("click", e => {
    $$(".nav").forEach(b => b.classList.toggle("active", b === btn));
    $$(".view").forEach(v => v.classList.toggle("active", v.id === "view-" + btn.dataset.view));
    // A click in the sidebar always lands on the page's start (e.g. all heroes, not the last hero).
    // Clicks made by the app itself (open a hero from Home, etc.) skip this.
    if (e.isTrusted) toPageStart(btn.dataset.view);
  }));
  // Open a page directly with #name in the address (e.g. #match), handy for a phone bookmark.
  $(`.nav[data-view="${location.hash.slice(1)}"]`)?.click();
}

function toPageStart(view) {
  if (view === "heroes") {
    if (compareMode) setCompareMode(false);
    $("#hero-page").hidden = true;
    $("#hero-compare").hidden = true;
    $("#hero-gallery").hidden = false;
  }
  const page = $("#view-" + view);
  if (page) page.scrollTop = 0;
}

// ---------- tooltip ----------
const tip = $("#tooltip");
document.addEventListener("mouseover", e => {
  const el = e.target.closest("[data-tip]");
  if (!el) { tip.hidden = true; return; }
  tip.innerHTML = el.dataset.tip;
  tip.hidden = false;
});
document.addEventListener("mousemove", e => {
  if (tip.hidden) return;
  const x = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8);
  const y = Math.min(e.clientY + 14, innerHeight - tip.offsetHeight - 8);
  tip.style.left = x + "px"; tip.style.top = y + "px";
});

// ---------- heroes ----------
let currentHero = null;

const heroArt = (h, kind) => `img/heroes/${h.class_name}_${kind}.${kind === "name" ? "svg" : "webp"}`;

// Hero types and difficulty come from the game's own hero data (hero_type, complexity 1-4).
const HERO_TYPES = {
  brawler: { name: "Brawler", color: "#d8573c", text: "Up close and hard to kill. Starts fights and soaks damage for the team." },
  mystic: { name: "Mystic", color: "#b57be8", text: "Wins with abilities: area damage, crowd control, healing and support." },
  marksman: { name: "Marksman", color: "#e39a3b", text: "Gun damage from range. Needs good aim and grows strong with farm." },
  assassin: { name: "Assassin", color: "#4bb3a8", text: "Fast and slippery. Picks off lone or out-of-position enemies." },
};
const DIFFICULTY = { 1: "Easy", 2: "Medium", 3: "Hard", 4: "Expert" };
const DIFFICULTY_TEXT = {
  1: "Simple kit: a good place to start.", 2: "A few tricks to learn.",
  3: "Rewards practice and game knowledge.", 4: "Very hard: learn the basics on other heroes first.",
};
const heroType = h => HERO_TYPES[h.hero_type] || { name: "Other", color: "#9f978a", text: "" };
const typeBadge = h => `<span class="type-badge" style="--type:${heroType(h).color}" title="${esc(heroType(h).text)}">${heroType(h).name}</span>`;
const diffBadge = h => h.complexity ? `<span class="diff-badge diff-${h.complexity}" title="${esc(DIFFICULTY_TEXT[h.complexity] || "")}">
  ${[1, 2, 3, 4].map(n => `<i class="${n <= h.complexity ? "on" : ""}"></i>`).join("")}${DIFFICULTY[h.complexity] || ""}</span>` : "";

let heroTypeFilter = "";
let compareMode = false, comparePicked = [];

function initHeroes() {
  $("#hero-search").addEventListener("input", renderHeroGrid);
  $("#hero-sort").addEventListener("change", renderHeroGrid);
  $("#hero-group").addEventListener("change", renderHeroGrid);
  $("#hero-back").addEventListener("click", showGallery);
  $("#hc-back").addEventListener("click", showGallery);
  $("#hero-compare-toggle").addEventListener("click", () => setCompareMode(!compareMode));
  $("#hc-cancel").addEventListener("click", () => setCompareMode(false));
  $("#hc-go").addEventListener("click", showCompare);
  $("#hero-types").addEventListener("click", e => {
    const b = e.target.closest("[data-type]");
    if (!b) return;
    heroTypeFilter = heroTypeFilter === b.dataset.type ? "" : b.dataset.type;
    renderHeroGrid();
  });
  const pick = e => {
    const tile = e.target.closest("[data-id]");
    if (!tile) return;
    const id = +tile.dataset.id;
    if (!compareMode) return showHero(id);
    comparePicked = comparePicked.includes(id) ? comparePicked.filter(x => x !== id)
      : comparePicked.length < 3 ? [...comparePicked, id] : comparePicked;
    renderHeroGrid();
  };
  $("#hero-grid").addEventListener("click", pick);
  $("#hero-first").addEventListener("click", pick);
  renderHeroGrid();
}

function setCompareMode(on, first) {
  compareMode = on;
  comparePicked = on && first ? [first] : [];
  $("#hero-compare-toggle").classList.toggle("active", on);
  $("#hc-tray").hidden = !on;
  renderHeroGrid();
}

function heroTile(h, i) {
  const wr = h.match_stats.win_rate != null ? (h.match_stats.win_rate * 100).toFixed(1) + "%" : "";
  const picked = comparePicked.includes(h.id);
  return `<button class="hero-tile${picked ? " picked" : ""}" data-id="${h.id}" style="--hero:${esc(h.color || "#e8a23a")};--type:${heroType(h).color};--i:${i}" aria-label="${esc(h.name)}">
    <img class="tile-bg" src="${heroArt(h, "bg")}" alt="" loading="lazy">
    <img class="tile-art" src="${heroArt(h, "card")}" alt="" loading="lazy">
    <img class="tile-name" src="${heroArt(h, "name")}" alt="${esc(h.name)}" loading="lazy">
    <span class="tile-badges">${typeBadge(h)}${diffBadge(h)}</span>
    ${wr ? `<span class="tile-wr">${wr} WR</span>` : ""}
    ${picked ? `<span class="tile-pick">${comparePicked.indexOf(h.id) + 1}</span>` : ""}
    <span class="tile-tags">${h.tags.map(esc).join(" · ")}</span>
  </button>`;
}

function renderHeroGrid() {
  const q = $("#hero-search").value.trim().toLowerCase();
  const sort = $("#hero-sort").value, group = $("#hero-group").value;
  const matches = h => !q || h.name.toLowerCase().includes(q) || h.tags.some(t => t.toLowerCase().includes(q))
    || heroType(h).name.toLowerCase().includes(q) || (DIFFICULTY[h.complexity] || "").toLowerCase() === q;
  const list = DATA.heroes
    .filter(h => matches(h) && (!heroTypeFilter || h.hero_type === heroTypeFilter))
    .sort((a, b) =>
      sort === "winrate" ? (b.match_stats.win_rate ?? 0) - (a.match_stats.win_rate ?? 0)
      : sort === "easy" ? (a.complexity || 9) - (b.complexity || 9) || a.name.localeCompare(b.name)
      : a.name.localeCompare(b.name));
  $("#hero-count").textContent = `${list.length} heroes`;

  // Type filter chips with a one-line explanation each.
  $("#hero-types").innerHTML = Object.entries(HERO_TYPES).map(([k, t]) => {
    const n = DATA.heroes.filter(h => h.hero_type === k).length;
    return `<button class="type-chip${heroTypeFilter === k ? " active" : ""}" data-type="${k}" style="--type:${t.color}" title="${esc(t.text)}">
      <b>${t.name}</b> <small>${n}</small><span>${esc(t.text)}</span></button>`;
  }).join("");

  // New players: the easiest heroes, best win rate first. Hidden while searching or filtering.
  const first = DATA.heroes.filter(h => h.complexity === 1 && !h.new_or_in_development)
    .sort((a, b) => (b.match_stats.win_rate ?? 0) - (a.match_stats.win_rate ?? 0)).slice(0, 6);
  $("#hero-first").hidden = !!(q || heroTypeFilter) || !first.length;
  $("#hero-first").innerHTML = `<div class="hf-head"><b>New to Deadlock? Start with one of these</b>
      <span class="hint">Easy heroes with simple kits that win a lot of games.</span></div>
    <div class="hf-row">${first.map(h => `<button class="hf-card${comparePicked.includes(h.id) ? " picked" : ""}" data-id="${h.id}" style="--hero:${esc(h.color || "#e8a23a")}">
      <img src="${heroArt(h, "card")}" alt="" loading="lazy">
      <span class="hf-text"><b>${esc(h.name)}</b>${typeBadge(h)}<small>${esc(h.role || "")}</small></span>
    </button>`).join("")}</div>`;

  // Groups: by type (with the explanation) or by difficulty, or one plain grid.
  let groups;
  if (group === "type") {
    groups = Object.entries(HERO_TYPES).map(([k, t]) => ({ title: t.name, text: t.text, color: t.color, heroes: list.filter(h => h.hero_type === k) }));
    const other = list.filter(h => !HERO_TYPES[h.hero_type]);
    if (other.length) groups.push({ title: "Other", text: "", color: "#9f978a", heroes: other });
  } else if (group === "difficulty") {
    groups = [1, 2, 3, 4].map(n => ({ title: DIFFICULTY[n], text: DIFFICULTY_TEXT[n], color: "", heroes: list.filter(h => h.complexity === n) }));
  } else {
    groups = [{ title: "", heroes: list }];
  }
  let i = 0;
  $("#hero-grid").innerHTML = groups.filter(g => g.heroes.length).map(g => `
    ${g.title ? `<div class="hero-group-head" style="--type:${g.color || "var(--accent)"}"><b>${esc(g.title)}</b>
      <span>${esc(g.text)}</span><small>${g.heroes.length}</small></div>` : ""}
    <div class="hero-tiles">${g.heroes.map(h => heroTile(h, i++)).join("")}</div>`).join("")
    || `<div class="empty">No heroes match “${esc(q)}”.</div>`;

  if (compareMode) {
    $("#hc-picked").innerHTML = comparePicked.map(id => {
      const h = DATA.heroes.find(x => x.id === id);
      return `<img src="${heroArt(h, "card")}" alt="${esc(h.name)}" title="${esc(h.name)}">`;
    }).join("");
    $("#hc-hint").textContent = comparePicked.length < 2 ? `Pick ${2 - comparePicked.length} more hero${comparePicked.length ? "" : "es"} (up to 3)`
      : comparePicked.map(id => DATA.heroes.find(x => x.id === id).name).join(" vs ");
    $("#hc-go").disabled = comparePicked.length < 2;
  }
}

// Side by side: stats (best value highlighted), type, difficulty, role and each ability.
function showCompare() {
  const hs = comparePicked.map(id => DATA.heroes.find(x => x.id === id));
  const dps = h => h.weapon.bullet_damage && h.weapon.cycle_time ? h.weapon.bullet_damage * (h.weapon.bullets_per_shot || 1) / h.weapon.cycle_time : null;
  const wr = h => h.match_stats.win_rate != null ? h.match_stats.win_rate * 100 : null;
  const rows = [
    ["Win rate", wr, v => v.toFixed(1) + "%"],
    ["Health", h => h.stats.max_health],
    ["Regen /s", h => h.stats.health_regen],
    ["Move speed", h => h.stats.move_speed, v => v + " m/s"],
    ["Sprint speed", h => h.stats.sprint_speed, v => v + " m/s"],
    ["Stamina", h => h.stats.stamina],
    ["Weapon DPS", dps, v => v.toFixed(0)],
    ["Damage per shot", h => h.weapon.bullet_damage ? h.weapon.bullet_damage * (h.weapon.bullets_per_shot || 1) : null, v => +v.toFixed(1)],
    ["Clip", h => h.weapon.clip_size],
    ["Reload", h => h.weapon.reload_duration, v => +v.toFixed(2) + "s", true],
    ["Light melee", h => h.stats.light_melee],
    ["Heavy melee", h => h.stats.heavy_melee],
  ];
  const cell = (h, get, fmt, best) => {
    const v = get(h);
    return `<td class="${v != null && v === best ? "best" : ""}">${v == null ? "–" : esc(fmt ? fmt(v) : v)}</td>`;
  };
  const statRows = rows.map(([label, get, fmt, lower]) => {
    const vals = hs.map(get).filter(v => typeof v === "number");
    const best = vals.length > 1 && new Set(vals).size > 1 ? (lower ? Math.min(...vals) : Math.max(...vals)) : undefined;
    return `<tr><th>${label}</th>${hs.map(h => cell(h, get, fmt, best)).join("")}</tr>`;
  }).join("");
  const abilityRows = [1, 2, 3, 4].map(slot => `<tr class="hc-ab"><th>${slot === 4 ? "Ultimate" : "Ability " + slot}</th>${hs.map(h => {
    const a = h.abilities.find(x => x.slot === slot);
    return a ? `<td><div class="hc-ab-head"><img src="${esc(a.image)}" alt=""><b>${esc(a.name)}</b></div>
      <p>${esc(a.summary || "")}</p></td>` : "<td>–</td>";
  }).join("")}</tr>`).join("");

  $("#hc-table").innerHTML = `<h2 class="home-title">Compare heroes</h2>
    <p class="hint">Highlighted: the best of these heroes for that stat. Hover a type or difficulty for what it means.</p>
    <div class="hc-wrap"><table class="hc-table">
    <thead><tr><th></th>${hs.map(h => `<th class="hc-hero" style="--hero:${esc(h.color || "#e8a23a")}">
      <button class="hc-open" data-id="${h.id}" title="Open ${esc(h.name)}'s page">
        <img class="hc-bg" src="${heroArt(h, "bg")}" alt=""><img class="hc-art" src="${heroArt(h, "card")}" alt="">
        <img class="hc-name" src="${heroArt(h, "name")}" alt="${esc(h.name)}"></button></th>`).join("")}</tr></thead>
    <tbody>
      <tr><th>Type</th>${hs.map(h => `<td>${typeBadge(h)}<small class="hc-note">${esc(heroType(h).text)}</small></td>`).join("")}</tr>
      <tr><th>Difficulty</th>${hs.map(h => `<td>${diffBadge(h) || "–"}<small class="hc-note">${esc(DIFFICULTY_TEXT[h.complexity] || "")}</small></td>`).join("")}</tr>
      <tr><th>Role</th>${hs.map(h => `<td>${esc(h.role || "–")}</td>`).join("")}</tr>
      <tr><th>Tags</th>${hs.map(h => `<td>${h.tags.map(esc).join(" · ")}</td>`).join("")}</tr>
      ${statRows}
      ${abilityRows}
    </tbody></table></div>`;
  $$("#hc-table .hc-open").forEach(b => b.addEventListener("click", () => { setCompareMode(false); showHero(+b.dataset.id); }));
  $("#hero-gallery").hidden = true;
  $("#hero-page").hidden = true;
  $("#hero-compare").hidden = false;
  $("#view-heroes").scrollTop = 0;
}

function showGallery() {
  $("#hero-page").hidden = true;
  $("#hero-compare").hidden = true;
  $("#hero-gallery").hidden = false;
  const tile = currentHero && $(`.hero-tile[data-id="${currentHero}"]`);
  if (tile) tile.scrollIntoView({ block: "center" });
}

function showHero(id) {
  currentHero = id;
  $("#hero-gallery").hidden = true;
  $("#hero-compare").hidden = true;
  $("#hero-page").hidden = false;
  const h = DATA.heroes.find(x => x.id === id);
  const w = h.weapon, s = h.stats;
  const dps = w.bullet_damage && w.cycle_time ? (w.bullet_damage * (w.bullets_per_shot || 1) / w.cycle_time).toFixed(0) : "–";
  const wr = h.match_stats.win_rate != null ? (h.match_stats.win_rate * 100).toFixed(1) + "%" : "–";
  const stat = (v, label) => `<div class="stat"><b>${esc(v ?? "–")}</b><span>${label}</span></div>`;

  $("#hero-detail").innerHTML = `
    <div class="hero-head" style="--hero:${esc(h.color || "#e8a23a")}">
      <img class="head-bg" src="${heroArt(h, "bg")}" alt="">
      <img class="portrait" src="${heroArt(h, "card")}" alt="">
      <div class="head-text">
        <img class="head-name" src="${heroArt(h, "name")}" alt="${esc(h.name)}">
        <div class="tags">${typeBadge(h)}${diffBadge(h)}${h.tags.map(t => `<span class="tag">${esc(t)}</span>`).join("")}</div>
        <div class="role"><b>${esc(h.role || "")}</b>${h.playstyle ? " — " + esc(h.playstyle) : ""}</div>
        <button class="hc-toggle" id="hero-compare-with">Compare with other heroes</button>
      </div>
    </div>
    <div class="stat-row">
      ${stat(wr, "Win rate (all ranks)")}
      ${stat(num(h.match_stats.matches), "Matches")}
      ${stat(s.max_health, "Health")}
      ${stat(s.health_regen, "Regen /s")}
      ${stat(s.move_speed, "Move speed m/s")}
      ${stat(s.stamina, "Stamina")}
      ${stat(dps, "Weapon DPS")}
      ${stat(w.clip_size, "Clip")}
      ${stat(w.reload_duration ? +w.reload_duration.toFixed(2) + "s" : null, "Reload")}
    </div>
    ${heroGuide(h)}
    <div class="section-title">Abilities</div>
    <div class="abilities">${h.abilities.map(abilityCard).join("")}</div>
    <div class="section-title">Combos</div>
    ${heroCombos(h)}
    <div class="section-title">Stats <small class="hint">last two weeks, all players</small></div>
    <div id="hero-numbers"></div>
    <div class="section-title">Recommended builds
      ${h.builds.length ? `<button class="link" id="hero-all-builds">Open in Builds page →</button>` : ""}</div>
    ${h.builds.length ? `<div class="build-tabs">${h.builds.map((b, i) =>
      `<button data-i="${i}" class="${i === 0 ? "active" : ""}">${b.kind === "pro" ? `Pro · ${esc(b.author)}` : esc(b.author)}</button>`).join("")}</div>
      <div id="build-body"></div>`
      : `<div class="empty">No recommended builds for ${esc(h.name)} yet.</div>`}
  `;
  $$(".build-tabs button").forEach(btn => btn.addEventListener("click", () => {
    $$(".build-tabs button").forEach(b => b.classList.toggle("active", b === btn));
    $("#build-body").innerHTML = BuildView.render(h.builds[+btn.dataset.i]);
  }));
  $$(".hg-import").forEach(btn => btn.addEventListener("click", () => BuildsPage.importId(btn.dataset.id, h.id)));
  $("#hero-compare-with").addEventListener("click", () => { setCompareMode(true, h.id); showGallery(); $("#view-heroes").scrollTop = 0; });
  if (h.builds.length) {
    $("#build-body").innerHTML = BuildView.render(h.builds[0]);
    $("#hero-all-builds").addEventListener("click", () => BuildsPage.openHero(h.id));
  }
  Stats.heroSection(h);
  $("#view-heroes").scrollTop = 0;
}

// Standard combos (data/curated/combos.json): each step's icon with the key you press for it,
// your own key when you rebound it in the game.
const COMBO_STEPS = {
  item1: "Item 1", item2: "Item 2", item3: "Item 3", item4: "Item 4", shoot: "Shoot", alt_fire: "Alt fire",
  reload: "Reload", melee: "Melee", heavy_melee: "Heavy melee", parry: "Parry", dash: "Dash", jump: "Jump",
  crouch: "Crouch", slide: "Slide", mantle: "Mantle",
};
function comboSteps(h, steps) {
  const keys = DATA.keys || {};
  const step = s => {
    const ab = /^[1-4]$/.test(s) ? h.abilities.find(a => a.slot === +s) : null;
    const name = ab ? ab.name : COMBO_STEPS[s] || s;
    return `<div class="cb-step" title="${esc(name)}">
      ${ab ? `<span class="cb-icon"><img src="${esc(ab.image)}" alt=""></span>` : `<span class="cb-icon cb-word">${esc(name)}</span>`}
      <kbd class="cb-key">${esc(keys[s] || s)}</kbd></div>`;
  };
  return `<div class="cb-steps">${steps.map(step).join(`<span class="cb-arrow">›</span>`)}</div>`;
}
function heroCombos(h) {
  // The guide's main combo first, then the standard combos for this hero.
  const guide = (DATA.guides || []).find(x => x.hero === h.name)?.combo;
  const list = [...(guide ? [guide] : []), ...(DATA.combos || []).filter(c => c.hero === h.name)];
  if (!list.length) return `<div class="empty">No combos for ${esc(h.name)} yet.</div>`;
  return `<div class="combos">${list.map(c => `<div class="combo panel">
    <div class="cb-head"><h4>${esc(c.name || "Combo")}</h4></div>
    ${comboSteps(h, c.steps)}
    ${c.note ? `<p class="cb-note">${esc(c.note)}</p>` : ""}
  </div>`).join("")}</div>`;
}

// How to play, from recent guide videos (data/curated/hero_guides.json): a summary, the builds those
// videos use (import with a click) and small source links. The guide's main combo shows under Combos.
// The tips by game phase (g.sections) are kept in the file but not shown for now: they're opinions,
// and stay hidden until they can be checked and kept up to date.
const fmtDay = d => new Date(d + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
function heroGuide(h) {
  const g = (DATA.guides || []).find(x => x.hero === h.name);
  if (!g) return "";
  const major = DATA.timeline?.major_update;
  const old = d => major && d < major.date;
  const stale = major && g.patch !== major.name;
  return `<div class="section-title">How to play</div>
  <div class="panel hero-guide">
    <p class="hg-summary">${esc(g.summary)}</p>
    <div class="hint">Written ${fmtDay(g.written)} for ${esc(g.patch)}${stale ? ` <span class="badge warn">Before ${esc(major.name)}: may be out of date</span>` : ""}</div>
    ${g.builds?.length ? `<div class="hg-label">Builds from these videos</div>
      <div class="hg-builds">${g.builds.map(b => `<div class="hg-build">
        <div><b>${esc(b.name)}</b><span class="hint">by ${esc(b.author)} · ID ${b.build_id} · updated ${fmtDay(b.updated)}${old(b.updated) ? ` <span class="badge warn">before ${esc(major.name)}</span>` : ""}</span></div>
        <button class="hg-import" data-id="${b.build_id}">Import</button></div>`).join("")}</div>` : ""}
    <div class="hg-sources">Sources: ${g.videos.map(v => `<a href="https://www.youtube.com/watch?v=${esc(v.id)}" title="${esc(v.title)} (${fmtDay(v.date)})">${esc(v.channel)}</a>${v.older ? ` <span title="Posted ${fmtDay(v.date)}, more than 3 months before this guide">(older)</span>` : ""}`).join(" · ")}</div>
  </div>`;
}

// Laid out like the in-game ability tooltip: header stats, text with the game's highlights,
// stat boxes (purple = spirit damage, with its spirit scaling), smaller stats, then the 1/2/5 AP upgrades.
const hl = t => esc(t || "").replace(/\[\[(.+?)\]\]/g, "<b>$1</b>");
const abStat = (x, cls) => `<div class="${cls}${x.kind === "tech_damage" || x.spirit ? " spirit" : ""}">
  ${x.spirit ? `<span class="ab-scale" title="Grows by ${x.spirit} for each point of Spirit Power">★×${x.spirit}</span>` : ""}
  <span class="ab-val">${x.icon ? `<img src="${esc(x.icon)}" alt="">` : ""}${esc(x.value)}</span><span class="ab-lbl">${esc(x.label)}</span></div>`;

function abilityCard(a) {
  const card = a.card || { header: [], sections: [{ text: a.description, boxes: [], basic: [] }] };
  return `<div class="ability">
    <div class="ab-head">
      <img class="ab-icon" src="${esc(a.image)}" alt="">
      <div class="ab-title"><h4>${esc(a.name)}</h4><span>${a.is_ultimate ? "Ultimate" : `Ability ${a.slot}`}</span></div>
      <div class="ab-pills">${card.header.map(x =>
        `<span class="ab-pill" title="${esc(x.label)}">${x.icon ? `<img src="${esc(x.icon)}" alt="">` : `<small>${esc(x.label)}</small>`}${esc(x.value)}</span>`).join("")}</div>
    </div>
    ${card.sections.map(sec => `<div class="ab-sec${sec.needs_upgrade ? " ab-needs" : ""}">
      ${sec.needs_upgrade ? `<div class="ab-needs-tag">With an upgrade</div>` : ""}
      ${sec.text ? `<p>${hl(sec.text)}</p>` : ""}
      ${sec.boxes.length ? `<div class="ab-boxes">${sec.boxes.map(x => abStat(x, "ab-box")).join("")}</div>` : ""}
      ${sec.basic.length ? `<div class="ab-basic">${sec.basic.map(x => abStat(x, "ab-line")).join("")}</div>` : ""}
    </div>`).join("")}
    <div class="ab-ups">${a.upgrades.map((u, i) => `<div class="ab-up">
      <div class="ab-up-cost" title="${a.upgrade_costs_ap[i]} ability point${a.upgrade_costs_ap[i] > 1 ? "s" : ""}">◆ ${a.upgrade_costs_ap[i]}</div>
      <div class="ab-up-text">${hl(u || "–")}</div></div>`).join("")}</div>
  </div>`;
}

// ---------- timer ----------
const timer = { running: false, startedAt: 0, offset: 0 };
const elapsed = () => (timer.offset + (timer.running ? Date.now() - timer.startedAt : 0)) / 1000;
const tracker = {};  // camp id -> list of {id, readyAt}
let trackerSeq = 0;
let midboss = { kills: 0, respawnAt: null };
// The in-game clock already shows about 0:10 when players spawn, so a fresh Start begins there.
const SPAWN_CLOCK = 10;

function initTimer() {
  $("#t-start").addEventListener("click", () => {
    if (timer.running) { timer.offset += Date.now() - timer.startedAt; timer.running = false; tick(); }
    else if (elapsed() === 0) setClock(SPAWN_CLOCK);   // fresh start: the game clock already reads ~0:10 at spawn
    else { timer.startedAt = Date.now(); timer.running = true; tick(); }
  });
  $("#t-reset").addEventListener("click", () => {
    Object.assign(timer, { running: false, startedAt: 0, offset: 0 });
    Object.keys(tracker).forEach(k => tracker[k] = []);
    midboss = { kills: 0, respawnAt: null };
    Alerts.reset();
    tick();
  });
  $("#t-minus").addEventListener("click", () => nudge(-5));
  $("#t-plus").addEventListener("click", () => nudge(5));
  $("#t-set").addEventListener("submit", e => {
    e.preventDefault();
    const raw = $("#t-set-input").value.trim();
    const t = parseClock(raw);
    const msg = $("#t-set-msg");
    if (t == null) {
      msg.className = "set-msg error";
      msg.textContent = raw ? `Couldn't read "${raw}". Type the game clock, like 0:10 or 1:05.` : "Type the game clock first, like 0:10.";
      return;
    }
    setClock(t);
    msg.className = "set-msg ok";
    msg.textContent = `Timer set to ${fmtTime(t)} and running.`;
    $("#t-set-input").value = "";
    $("#clock").classList.remove("pulse"); void $("#clock").offsetWidth; $("#clock").classList.add("pulse");
  });
  buildCampTracker();
  Alerts.init();
  setInterval(tick, 250);
  tick();
}

// Read what someone types for the game clock: "0:10", ":10", "1:05", "1.05", "1 5", "10" (seconds),
// "105" (1:05), "10s". Returns seconds, or null if it isn't a time.
function parseClock(text) {
  const s = text.toLowerCase().replace(/s$/, "").trim();
  let m = s.match(/^(\d{0,2})\s*[:.\s]\s*(\d{1,2})$/);
  if (m) return +m[2] < 60 ? (+m[1] || 0) * 60 + +m[2] : null;
  m = s.match(/^\d{1,4}$/);
  if (!m) return null;
  if (s.length <= 2) return +s;                                  // "10" -> 0:10
  const mins = +s.slice(0, -2), secs = +s.slice(-2);             // "105" -> 1:05
  return secs < 60 ? mins * 60 + secs : null;
}

// Jump the clock to a game time and make sure it's running.
function setClock(seconds) {
  timer.offset = seconds * 1000;
  timer.startedAt = Date.now();
  timer.running = true;
  tick();
}

function nudge(seconds) {
  timer.offset = Math.max(0, timer.offset + seconds * 1000);
  if (timer.running && elapsed() < 0) timer.startedAt = Date.now();
  tick();
}

// How each timer is announced and where it is on the map.
//   say: spoken subject ("Small camps in 30 seconds"), plural: "are up" vs "is up",
//   now: custom line instead of "<say> is/are up", map: Map screen layers to circle during the warning.
const JUNGLE_ALERTS = {
  small_camp: { say: "Small camps", plural: true, map: ["camp-small"] },
  medium_camp: { say: "Medium camps", plural: true, map: ["camp-medium"] },
  large_camp: { say: "Large camps", plural: true, map: ["camp-large"] },
  sinners_sacrifice: { say: "Sinner's Sacrifice", plural: false, map: ["camp-sinners_sacrifice"] },
};
const EVENT_ALERTS = {
  soul_urn: { cat: "urn", say: "Soul Urn", plural: false, map: ["soul_urn_spawns"] },
  unstable_rift: { cat: "rift", say: "Unstable Rift", plural: false, map: ["unstable_rifts"] },
  powerup_crates: { cat: "powerups", say: "Power-up crates", plural: true },
  bridge_buffs: { cat: "powerups", say: "Bridge buffs", plural: true, map: ["bridge_buffs"] },
};
const PICKUP_ALERTS = {
  crates: { say: "Crates and golden statues", map: ["crates", "golden_statues"] },
  healing_snacks: { say: "Healing snacks", map: ["healing_snacks"] },
  bell_tower_plaza_crates: { say: "Bell Tower crates", map: ["bells"] },
  base_orb_spawner: { say: "Base orb spawner", plural: false },
};
const CAMP_TIER_NAME = { small_camp: "Small camp", medium_camp: "Medium camp", large_camp: "Large camp", sinners_sacrifice: "Sinner's Sacrifice" };

let _events = null;
function scheduledEvents() {
  if (_events) return _events;
  const tl = DATA.timeline, ev = [];
  // show: how the Match screen's timeline draws it (short label, EVENT_ICON key, first spawn or not).
  const add = (at, name, cat, a, approx = false, show = {}) =>
    ev.push({ key: `${name}@${at}`, at, name, cat, approx, say: a.say, plural: a.plural ?? true, now: a.now || null, map: a.map || [],
      short: show.short || a.say, icon: show.icon || cat, first: !!show.first });
  for (const c of tl.jungle) add(c.first_spawn, `${c.name}s first spawn (${c.count})`, "jungle", JUNGLE_ALERTS[c.id] || { say: c.name },
    false, { icon: c.id, first: true });
  for (const p of tl.pickups) if (p.first_spawn) add(p.first_spawn, `${p.name} spawn`, "pickups", PICKUP_ALERTS[p.id] || { say: p.name },
    false, { icon: p.id, first: true });
  for (const e of tl.map_events) {
    if (e.active === false) continue;
    const a = EVENT_ALERTS[e.id] || { cat: "other", say: e.name };
    if (e.interval && e.first_spawn != null) for (let t = e.first_spawn; t <= 3600; t += e.interval)
      add(t, e.name, a.cat, a, false, { icon: e.id, first: t === e.first_spawn && e.id === "soul_urn" });
    if (e.first_spawn_window) {
      const [lo, hi] = e.first_spawn_window;
      add(lo, `${e.name} window opens (until ${fmtTime(hi)})`, a.cat,
        { ...a, say: `${a.say} window`, now: `${a.say} window is open` }, true, { short: "Rift window opens", icon: e.id, first: true });
      for (let t = (lo + hi) / 2 + e.interval; t <= 3600; t += e.interval)
        add(t, `${e.name} (about)`, a.cat, { ...a, now: `${a.say} could open any moment` }, true, { short: "Rift (about)", icon: e.id });
    }
  }
  tl.breakable_stat_buffs.levels_unlock_at.slice(1).forEach((t, i) =>
    add(t, `Breakables drop level ${i + 2} stat buffs`, "other",
      { say: `Level ${i + 2} breakable buffs`, now: `Breakables now drop level ${i + 2} buffs` },
      false, { short: `Breakables lvl ${i + 2}`, icon: "breakables" }));
  add(720, "Guardians lose their early damage resistance", "other",
    { say: "Guardians at full damage", now: "Guardians now take full damage", map: ["guardian"] },
    false, { short: "Guardians full dmg", icon: "guardian" });
  add(1200, "Patron starts gaining health", "other", { say: "Patron health growth", now: "Patrons are gaining health", map: ["patron"] },
    false, { short: "Patron gains HP", icon: "patron" });
  return _events = ev.sort((a, b) => a.at - b.at);
}

// Everything the alert engine should watch right now: scheduled events plus manual respawn timers.
// Respawns from the Cleared button don't know which camp was cleared, so they have no map circle.
function alertCandidates() {
  const out = [...scheduledEvents()];
  for (const c of DATA.timeline.jungle) {
    for (const x of tracker[c.id] || []) {
      out.push({ key: `camp-${x.id}`, at: x.readyAt, cat: "camps", say: CAMP_TIER_NAME[c.id] || c.name, plural: false, map: [] });
    }
  }
  if (midboss.respawnAt != null) {
    out.push({ key: `midboss-${midboss.kills}`, at: midboss.respawnAt, cat: "midboss", say: "Mid Boss", plural: false, map: ["midboss"] });
  }
  return out;
}

// ---------- Next up, the 5-minute timeline and camp tiles (the Match screen's side rail) ----------
// Small shapes on a 24x24 grid, one color per kind of event. Camps show 1-3 pips by size.
const ICON_COLOR = { camp: "#e8a23a", urn: "#4fb3a9", power: "#b57be8", boss: "#e2645a", other: "#8d8478" };
const pips = n => Array.from({ length: n }, (_, i) => `<circle cx="${12 + (i - (n - 1) / 2) * 6}" cy="12" r="2.4" fill="#1a1208"/>`).join("");
const EVENT_ICON = {
  small_camp: () => `<circle cx="12" cy="12" r="10" fill="${ICON_COLOR.camp}"/>${pips(1)}`,
  medium_camp: () => `<circle cx="12" cy="12" r="10" fill="${ICON_COLOR.camp}"/>${pips(2)}`,
  large_camp: () => `<circle cx="12" cy="12" r="10" fill="${ICON_COLOR.camp}"/>${pips(3)}`,
  sinners_sacrifice: () => `<path d="M12 2 22 12 12 22 2 12Z" fill="${ICON_COLOR.camp}"/><circle cx="12" cy="12" r="3" fill="#1a1208"/>`,
  soul_urn: () => `<path d="M8 3h8l-1 3c4 2 5 6 4 10-1 3-4 5-7 5s-6-2-7-5c-1-4 0-8 4-10Z" fill="${ICON_COLOR.urn}"/>`,
  powerup_crates: () => `<path d="M13 2 4 14h7l-1 8 9-12h-7Z" fill="${ICON_COLOR.power}"/>`,
  bridge_buffs: () => `<path d="M2 18V12c3-6 17-6 20 0v6h-4v-4c-2-3-10-3-12 0v4Z" fill="${ICON_COLOR.power}"/>`,
  unstable_rift: () => `<circle cx="12" cy="12" r="8.5" fill="none" stroke="${ICON_COLOR.urn}" stroke-width="3" stroke-dasharray="9 4"/>`,
  midboss: () => `<path d="M3 18 5 7l4 4 3-6 3 6 4-4 2 11Z" fill="${ICON_COLOR.boss}"/>`,
  breakables: () => `<path d="M12 2 21 7v10l-9 5-9-5V7Z" fill="${ICON_COLOR.other}"/>`,
  guardian: () => `<path d="M12 2 20 5v6c0 6-4 10-8 11-4-1-8-5-8-11V5Z" fill="${ICON_COLOR.other}"/>`,
  patron: () => `<path d="M12 2 20 5v6c0 6-4 10-8 11-4-1-8-5-8-11V5Z" fill="${ICON_COLOR.boss}"/>`,
  pickups: () => `<rect x="4" y="6" width="16" height="13" rx="2" fill="${ICON_COLOR.other}"/><path d="M4 10h16" stroke="#1a1208" stroke-width="2"/>`,
};
// The game's own icons (minimap camps and shop from the Deadlock API, the rest from the game files via
// the Deadlock Wiki), in img/map/. Crates and statues have no in-game icon, so they keep a drawn one.
const EVENT_IMG = {
  small_camp: ["camp_small", ICON_COLOR.camp], medium_camp: ["camp_medium", ICON_COLOR.camp], large_camp: ["camp_large", ICON_COLOR.camp],
  sinners_sacrifice: ["sinners", ICON_COLOR.camp], soul_urn: ["soul_urn", ICON_COLOR.urn], powerup_crates: ["powerup", ICON_COLOR.power],
  bridge_buffs: ["powerup", ICON_COLOR.power], midboss: ["rejuvenator", ICON_COLOR.boss], healing_snacks: ["healing", "#e2645a"],
};
const eventIcon = (key, size = 22) => EVENT_IMG[key]
  ? `<span class="ev-ic ev-img" style="width:${size}px;height:${size}px;background:${EVENT_IMG[key][1]}" aria-hidden="true"><img src="img/map/${EVENT_IMG[key][0]}.png" alt=""></span>`
  : `<svg class="ev-ic" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true">${(EVENT_ICON[key] || EVENT_ICON.pickups)()}</svg>`;

const TIMELINE_S = 300;     // the timeline shows the next 5 minutes
const GROUP_S = 20;         // events this close together share one row
const CAMP_SHORT = { small_camp: "Small", medium_camp: "Medium", large_camp: "Large", sinners_sacrifice: "Sinner's" };

// Scheduled events plus the respawns you started on the camp tiles, soonest first, grouped.
function timelineGroups(t) {
  const items = scheduledEvents().filter(e => e.at > t - 15 && e.at <= t + TIMELINE_S);
  for (const c of DATA.timeline.jungle) for (const x of tracker[c.id] || [])
    if (x.readyAt > t - 15 && x.readyAt <= t + TIMELINE_S) items.push({ at: x.readyAt, short: `${CAMP_SHORT[c.id]} camp`, icon: c.id });
  if (midboss.respawnAt != null && midboss.respawnAt > t - 15) items.push({ at: midboss.respawnAt, short: "Mid Boss", icon: "midboss" });
  items.sort((a, b) => a.at - b.at);
  const groups = [];
  for (const e of items) {
    const g = groups.at(-1);
    if (g && e.at - g.at <= GROUP_S) g.items.push(e); else groups.push({ at: e.at, items: [e] });
  }
  return groups;
}

// "soon" inside the alert warning window (30s by default), "now" once it's up.
const whenState = left => left <= 0 ? "now" : left <= (Alerts.warnSeconds() || 30) ? "soon" : "";

let railKey = "";
function renderUpcoming(t) {
  const key = `${Math.floor(t)}|${JSON.stringify(tracker)}|${midboss.respawnAt}`;
  if (key === railKey) return;
  railKey = key;
  const groups = timelineGroups(t);

  // Next up: the next thing still to come, big.
  const next = groups.find(g => g.at > t);
  $("#next-up").className = `panel next-up ${next ? whenState(next.at - t) : ""}`;
  $("#next-up").innerHTML = next ? `
    <div class="nu-icons">${next.items.slice(0, 2).map(e => eventIcon(e.icon, 36)).join("")}</div>
    <div><div class="nu-time">${next.items[0].approx ? "~" : ""}${fmtTime(next.at - t)}</div>
      <div class="nu-name">${esc(next.items.map(e => e.short).join(" + "))}</div>
      <div class="nu-sub">${next.items.every(e => e.first) ? "First spawn · " : ""}at ${fmtTime(next.at)}</div></div>`
    : `<div class="nu-name">Nothing in the next 5 minutes.</div>`;

  // The timeline: one row per group, soonest first, kept short so the Match screen fits without scrolling.
  let html = "";
  for (const g of groups) {
    const left = g.at - t;
    const rows = g.items.map(e => `<div class="vt-item">${eventIcon(e.icon, 20)}<span>${esc(e.short)}</span>${e.first ? `<span class="vt-first">1st</span>` : ""}</div>`).join("");
    html += `<div class="vt-row ${whenState(left)}" title="Game time ${fmtTime(g.at)}">
      <span class="vt-when">${left <= 0 ? "UP" : (g.items[0].approx ? "~" : "") + fmtTime(left)}</span><span class="vt-dot"></span><div>${rows}</div></div>`;
  }
  $("#upcoming").innerHTML = html || `<p class="hint">Nothing scheduled in the next 5 minutes.</p>`;
}

// A ring around a countdown: it fills as the wait runs out, amber when close, green when up.
// Built once and updated in place, so a tap never lands on a button that was just redrawn.
function ringSvg(size) {
  const r = size / 2 - 4, c = size / 2;
  return `<svg class="ring" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">
    <circle class="ring-bg" cx="${c}" cy="${c}" r="${r}"/>
    <circle class="ring-fg" cx="${c}" cy="${c}" r="${r}" transform="rotate(-90 ${c} ${c})" stroke-dasharray="0 999"/></svg>
    <span class="ring-label"></span>`;
}
function setRing(tile, left, total, label) {
  const fg = $(".ring-fg", tile), circ = 2 * Math.PI * +fg.getAttribute("r");
  const frac = left <= 0 ? 1 : Math.max(0, Math.min(1, 1 - left / total));
  fg.setAttribute("stroke-dasharray", `${(circ * frac).toFixed(1)} ${circ.toFixed(1)}`);
  tile.dataset.state = left <= 0 ? "up" : whenState(left) || "wait";
  $(".ring-label", tile).textContent = label ?? (left <= 0 ? "UP" : fmtTime(left));
}

function buildCampTracker() {
  const camps = DATA.timeline.jungle.map(c => ({ ...c, respawn: c.respawn_after_clear }));
  camps.forEach(c => tracker[c.id] = []);
  const tile = (attr, icon, name, tip) => `
    <button class="camp-tile" ${attr} title="${esc(tip)}">
      <span class="ct-ring">${ringSvg(56)}</span>
      <span class="ct-name">${eventIcon(icon, 13)}${esc(name)}</span>
      <span class="ct-more"></span>
    </button>`;
  $("#camp-tracker").innerHTML = camps.map(c => `<div class="camp-cell" data-id="${c.id}">
      ${tile(`data-clear="${c.id}"`, c.id, CAMP_SHORT[c.id] || c.name,
        `${c.name}: ${c.count} on the map, ${c.souls} souls, back ${fmtTime(c.respawn)} after a clear. Tap when you clear one.`)}
      <button class="ct-undo" data-undo="${c.id}" title="Undo the last clear" aria-label="Undo the last clear" hidden>×</button></div>`).join("") + `
    <div class="camp-cell" data-id="midboss">
      ${tile(`id="midboss-kill"`, "midboss", "Mid Boss", "Mid Boss: back 7:00, then 6:00, then 5:00 after each kill. Tap when it dies.")}
      <button class="ct-undo" data-undo="midboss" title="Undo the last kill" aria-label="Undo the last kill" hidden>×</button></div>`;
  $$("[data-clear]").forEach(btn => btn.addEventListener("click", () => {
    const c = camps.find(x => x.id === btn.dataset.clear);
    tracker[c.id].push({ id: ++trackerSeq, readyAt: elapsed() + c.respawn });
    tick();
  }));
  $("#midboss-kill").addEventListener("click", () => {
    const resp = DATA.timeline.objectives.find(o => o.id === "midboss").respawn_after_kill;
    midboss.respawnAt = elapsed() + resp[Math.min(midboss.kills, resp.length - 1)];
    midboss.kills++;
    tick();
  });
  $("#camp-tracker").addEventListener("click", e => {
    const x = e.target.closest("[data-undo]");
    if (!x) return;
    if (x.dataset.undo === "midboss") { midboss.kills = Math.max(0, midboss.kills - 1); midboss.respawnAt = null; }
    else tracker[x.dataset.undo].pop();
    tick();
  });
}

function renderTracker(t) {
  for (const c of DATA.timeline.jungle) {
    const cell = $(`.camp-cell[data-id="${c.id}"]`), tile = $(".camp-tile", cell);
    // Drop timers that have been ready for over a minute.
    tracker[c.id] = tracker[c.id].filter(x => t - x.readyAt < 60);
    const pending = tracker[c.id].map(x => x.readyAt - t).filter(s => s > 0).sort((a, b) => a - b);
    if (t < c.first_spawn) setRing(tile, c.first_spawn - t, c.first_spawn);
    else if (pending.length) setRing(tile, pending[0], c.respawn_after_clear);
    else setRing(tile, 0, 1);
    $(".ct-more", tile).textContent = t < c.first_spawn ? "1st spawn" : pending.length > 1 ? `+${pending.length - 1} more` : "";
    $(".ct-undo", cell).hidden = !tracker[c.id].length;
  }
  const cell = $('.camp-cell[data-id="midboss"]'), tile = $(".camp-tile", cell);
  const resp = DATA.timeline.objectives.find(o => o.id === "midboss").respawn_after_kill;
  if (midboss.respawnAt == null || t >= midboss.respawnAt) setRing(tile, 0, 1, "ALIVE");
  else setRing(tile, midboss.respawnAt - t, resp[Math.min(midboss.kills - 1, resp.length - 1)]);
  $(".ct-more", tile).textContent = midboss.kills ? `killed ${midboss.kills}×` : "";
  $(".ct-undo", cell).hidden = !midboss.kills;
}

// The sidebar slides away once a match is on the clock (hover the left edge to bring it back) and
// returns when the timer is reset. Only the change flips it, so it never fights a manual reveal.
let sideHidden = null;

function tick() {
  if (!DATA) return;
  const t = elapsed();
  const inMatch = timer.running || t > 0;
  if (inMatch !== sideHidden) { sideHidden = inMatch; document.body.classList.toggle("side-hidden", inMatch); }
  $("#clock").textContent = fmtTime(t);
  $("#clock-state").textContent = timer.running ? "Running" : t > 0 ? "Paused" : "Stopped";
  $("#t-start").textContent = timer.running ? "Pause" : t > 0 ? "Resume" : `Start at ${fmtTime(SPAWN_CLOCK)}`;
  $("#t-set-btn").textContent = timer.running ? "Set time" : "Set & start";
  renderUpcoming(t);
  renderTracker(t);
  if (timer.running) Alerts.check(t);
  MapView.updateAlerts(t);
}

// ---------- matches ----------
const BUCKETS = [["lane", "Lane"], ["jungle", "Jungle"], ["kills", "Hero kills"], ["objectives", "Objectives"], ["breakables", "Breakables"]];

// Match history fills in by itself: on startup when your friend code is known, and again after each
// match (the Deadlock API lists a match a few minutes after it ends, so it checks a few times).
let matchesLoading = false;
async function loadMatches(quiet = false) {
  const id = $("#account-id").value.trim();
  const status = $("#match-status");
  if (!/^\d+$/.test(id)) {
    if (!quiet) { status.className = "status error"; status.textContent = "Enter a number: your Steam friend code or 7656… ID."; }
    return null;
  }
  if (matchesLoading) return null;
  matchesLoading = true;
  status.className = "status";
  status.textContent = "Loading matches… (new matches take a few seconds each)";
  const res = await api.recent_matches(id, +$("#match-count").value).finally(() => { matchesLoading = false; });
  if (!res.ok) { status.className = "status error"; status.textContent = "Couldn't load matches: " + res.error; return null; }
  DATA.settings.account_id = id;   // saved by recent_matches
  status.textContent = `${num(res.total_matches)} matches on record. Showing the latest ${res.matches.length}; new matches show up by themselves a few minutes after they end.`;
  $("#match-list").innerHTML = res.matches.map(matchCard).join("");
  Stats.profile();
  return res;
}

// Minutes to wait before each check: 3, 6, 10 and 15 minutes after the match.
const MATCH_RETRY_GAPS = [3, 3, 4, 5];
function matchesAfterGame(matchId) {
  let i = 0;
  const check = async () => {
    const res = await loadMatches(true).catch(() => null);
    if (res?.matches?.some(m => String(m.match_id) === String(matchId))) return;
    if (i < MATCH_RETRY_GAPS.length) setTimeout(check, MATCH_RETRY_GAPS[i++] * 60000);
  };
  setTimeout(check, MATCH_RETRY_GAPS[i++] * 60000);
}

function initMatches() {
  const account = DATA.settings.account_id || DATA.steam_account;
  if (account) $("#account-id").value = account;
  $("#match-form").addEventListener("submit", e => { e.preventDefault(); loadMatches(); });
  $("#match-count").addEventListener("change", () => loadMatches(true));
  if (account) loadMatches(true);
}

function matchCard(m) {
  const hero = DATA.heroes.find(h => h.id === m.hero_id);
  const date = m.start_time ? new Date(m.start_time * 1000).toLocaleString() : "";
  return `<div class="panel match">
    <div class="match-head">
      ${hero ? `<img src="${esc(hero.images.icon_hero_card_webp)}" alt="">` : ""}
      <div><b>${esc(m.hero)}</b><div class="sub">${esc(date)} · match ${m.match_id}</div></div>
      <span class="res ${m.won ? "win" : "loss"}">${m.won ? "WIN" : "LOSS"}</span>
      <span>${m.kills} / ${m.deaths} / ${m.assists}</span>
      <span>${num(m.net_worth)} souls</span>
      <span class="sub">${fmtTime(m.duration_s)}</span>
    </div>
    ${m.awards?.length ? `<div class="awards">${[...m.awards].sort((a, b) => b.level - a.level).slice(0, 5).map(a => `<span class="award lvl-${a.level}" title="${esc(a.name)}: ${num(a.value)}">🏅 ${esc(a.name)}</span>`).join("")}</div>` : ""}
    <div class="checkpoints">${m.checkpoints.map(checkpoint).join("")}</div>
    <div class="legend-note">Bar = your souls from each source. White line = lobby average.</div>
  </div>`;
}

function checkpoint(c) {
  const max = Math.max(1, ...BUCKETS.flatMap(([k]) => [c.mine[k], c.lobby[k]]));
  const nwDiff = c.mine.net_worth - c.lobby.net_worth;
  return `<div class="checkpoint">
    <h4>${esc(c.label)} · net worth ${num(c.mine.net_worth)}
      <span class="diff ${nwDiff >= 0 ? "up" : "down"}">(${nwDiff >= 0 ? "+" : ""}${num(nwDiff)})</span></h4>
    ${BUCKETS.map(([k, label]) => {
      const d = c.mine[k] - c.lobby[k];
      return `<div class="bar-row"><span>${label}</span>
        <div class="bar"><div class="fill" style="width:${(c.mine[k] / max * 100).toFixed(1)}%"></div>
          <div class="avg" style="left:${(c.lobby[k] / max * 100).toFixed(1)}%"></div></div>
        <span class="diff ${d >= 0 ? "up" : "down"}">${d >= 0 ? "+" : ""}${num(d)}</span></div>`;
    }).join("")}
  </div>`;
}
