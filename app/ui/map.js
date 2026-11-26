"use strict";
// Interactive map: zoom/pan, grouped layers, street/underground levels, a match-time scrubber that can
// follow the Match Timer, lane ziplines, camp names and a kill heatmap. Uses globals from app.js.

const MapView = (() => {
  const SIZE = 1000;                       // SVG units; map data is 0-1 fractions
  const PAD = 40, MIN = -PAD, FULL = SIZE + 2 * PAD;   // room around the map for the round frame
  const TEAM = ["#ffa62b", "#4a9bff"];     // Hidden King (amber), Archmother (sapphire)
  const TEAM_NAME = ["Hidden King", "Archmother"];
  const MATCH_END = 45 * 60;

  // id, group, label, how to draw it, and when it first spawns (seconds) if it's timed
  const LAYERS = [
    { id: "patron", group: "Objectives", label: "Patrons", shape: "diamond", letter: "P", size: 1.5, on: true },
    { id: "walker", group: "Objectives", label: "Walkers", shape: "diamond", letter: "W", size: 1.25, on: true },
    { id: "guardian", group: "Objectives", label: "Guardians", shape: "diamond", letter: "G", size: 1.1, on: true },
    { id: "base_guardian", group: "Objectives", label: "Base Guardians", shape: "diamond", letter: "B", size: 0.9, on: true },
    { id: "base_sentry", group: "Objectives", label: "Base sentries", shape: "dot", size: 0.6, on: false },
    { id: "midboss", group: "Objectives", label: "Mid Boss", shape: "hex", color: "#3ee07a", letter: "M", icon: "rejuvenator", size: 1.6, on: true, spawn: 0 },
    { id: "camp-small", group: "Jungle", label: "Small camps", shape: "circle", color: "#8ef05a", letter: "S", icon: "camp_small", on: true, spawn: 120 },
    { id: "camp-medium", group: "Jungle", label: "Medium camps", shape: "circle", color: "#ffd23f", letter: "M", icon: "camp_medium", on: true, spawn: 300 },
    { id: "camp-large", group: "Jungle", label: "Large camps", shape: "circle", color: "#ff6a3d", letter: "L", icon: "camp_large", size: 1.15, on: true, spawn: 480 },
    { id: "camp-sinners_sacrifice", group: "Jungle", label: "Sinner's Sacrifice", shape: "square", color: "#e45cff", letter: "$", icon: "sinners", on: true, spawn: 480 },
    { id: "bells", group: "Jungle", label: "Bell Tower bells", shape: "circle", color: "#e8e0c0", letter: "b", size: 0.8, on: false },
    { id: "shops", group: "Shops & events", label: "Shops", shape: "square", color: "#2fc4ff", letter: "$", icon: "shop", on: true },
    { id: "soul_urn_spawns", group: "Shops & events", label: "Soul Urn spawns", shape: "circle", color: "#3ff0d8", letter: "U", icon: "soul_urn", on: true, spawn: 600 },
    { id: "soul_urn_pads", group: "Shops & events", label: "Soul Urn drop-offs", shape: "square", color: "#3ff0d8", letter: "D", on: true, spawn: 600 },
    { id: "bridge_buffs", group: "Shops & events", label: "Bridge buffs", shape: "circle", color: "#fff06a", letter: "+", icon: "powerup", on: true, spawn: 300 },
    { id: "unstable_rifts", group: "Shops & events", label: "Unstable Rifts", shape: "hex", color: "#a77bff", letter: "R", on: true, spawn: 840 },
    { id: "ziplines", group: "Movement", label: "Ziplines (lanes)", shape: "line", color: "#c9c2b5", on: true },
    { id: "teleporters", group: "Movement", label: "Teleporters", shape: "circle", color: "#ff9fd0", letter: "T", on: false },
    { id: "bounce_pads", group: "Movement", label: "Bounce pads", shape: "dot", color: "#b0b0ff", on: false },
    { id: "steam_vents", group: "Movement", label: "Steam vents", shape: "dot", color: "#cfd8dc", on: false },
    { id: "climb_ropes", group: "Movement", label: "Climb ropes", shape: "dot", color: "#a1887f", on: false },
    { id: "healing_snacks", group: "Loot", label: "Healing snacks", shape: "dot", color: "#ff5a5a", icon: "healing", on: false, spawn: 180 },
    { id: "golden_statues", group: "Loot", label: "Golden statues", shape: "dot", color: "#ffd54a", on: false, spawn: 180 },
    { id: "tough_crates", group: "Loot", label: "Tough crates", shape: "dot", color: "#c58b4a", on: false, spawn: 180 },
    { id: "crates", group: "Loot", label: "Crates", shape: "dot", color: "#8d6e4f", size: 0.7, on: false, spawn: 180 },
  ];
  const BY_ID = Object.fromEntries(LAYERS.map(l => [l.id, l]));
  const OBJECTIVE_INFO = {
    patron: "Patron · 12,000 HP, grows +250/min from 20:00",
    walker: "Walker · 6,000 HP · 3,675 souls",
    guardian: "Guardian · 5,500 HP · 1,375 souls · full damage from 12:00",
    base_guardian: "Base Guardian · 4,000 HP · 1,000 souls",
    base_sentry: "Base sentry",
    midboss: "Mid Boss · 13,000 HP · respawns 7:00 → 6:00 → 5:00",
  };
  const PHASES = [["0-10", 0, 600], ["10-20", 600, 1200], ["20-30", 1200, 1800], ["30+", 1800, Infinity]];

  const state = { view: { x: MIN, y: MIN, w: FULL }, level: "all", time: null, follow: false, playing: null,
                  names: false, heat: false, heatData: null, heatPhase: null, on: new Set(LAYERS.filter(l => l.on).map(l => l.id)) };
  let svg, points = [];

  const pretty = s => s.replace(/_/g, " ").replace(/\b(camp|vault)\b/g, "").replace(/\s+\d+$/, m => " " + m.trim())
    .replace(/\s+/g, " ").trim().replace(/^./, c => c.toUpperCase());

  function collectPoints() {
    const m = DATA.map, out = [];
    const isUnder = z => z != null && z < m.underground_below_z;
    for (const o of m.objectives) {
      out.push({ layer: o.kind, x: o.x, y: o.y, team: o.team, under: false,
        tip: `<b>${esc(OBJECTIVE_INFO[o.kind] || o.kind)}</b>${o.team != null ? `<br>${TEAM_NAME[o.team]}` : ""}` });
    }
    const campInfo = Object.fromEntries(DATA.timeline.jungle.map(c => [c.id.replace("_camp", ""), c]));
    for (const c of m.neutral_camps) {
      const info = campInfo[c.tier] || {};
      out.push({ layer: "camp-" + c.tier, x: c.x, y: c.y, under: isUnder(c.z), name: pretty(c.name),
        tip: `<b>${esc(BY_ID["camp-" + c.tier].label.replace(/s$/, ""))}</b> · ${esc(pretty(c.name))}` +
             (info.souls ? `<br>${info.souls} souls · first ${fmtTime(info.first_spawn)} · respawn ${fmtTime(info.respawn_after_clear)} after clear` : "") });
    }
    for (const [kind, rows] of Object.entries(m.entities)) {
      const layer = BY_ID[kind];
      if (!layer) continue;
      for (const r of rows) {
        out.push({ layer: kind, x: r.x, y: r.y, team: r.team, under: isUnder(r.z),
          tip: `<b>${esc(layer.label.replace(/s$/, ""))}</b>${r.team != null && kind === "shops" ? ` · ${TEAM_NAME[r.team]} side` : ""}` });
      }
    }
    return out;
  }

  // ---------- drawing ----------
  function shapeSvg(l, team) {
    const fill = l.color || (team != null ? TEAM[team] : "#ddd");
    const s = 10.5 * (l.size || 1);
    // The game's own icon as a dark silhouette on the layer's coloured disc: same colour code as
    // before, with the in-game shape on top.
    if (l.icon) {
      const r = s * (l.shape === "dot" ? 0.85 : 1.05);
      return `<circle r="${r}" fill="${fill}"/>` +
        `<image class="ic" href="img/map/${l.icon}.png" x="${-r * 0.72}" y="${-r * 0.72}" width="${r * 1.44}" height="${r * 1.44}"/>`;
    }
    const letter = l.letter ? `<text y="${s * 0.36}" font-size="${s * 1.05}">${esc(l.letter)}</text>` : "";
    switch (l.shape) {
      case "diamond": return `<rect x="${-s}" y="${-s}" width="${s * 2}" height="${s * 2}" transform="rotate(45)" fill="${fill}"/>${letter}`;
      case "square": return `<rect x="${-s}" y="${-s}" width="${s * 2}" height="${s * 2}" rx="${s * 0.35}" fill="${fill}"/>${letter}`;
      case "hex": {
        const pts = [...Array(6)].map((_, i) => `${(s * 1.15 * Math.cos(Math.PI / 3 * i + Math.PI / 6)).toFixed(1)},${(s * 1.15 * Math.sin(Math.PI / 3 * i + Math.PI / 6)).toFixed(1)}`).join(" ");
        return `<polygon points="${pts}" fill="${fill}"/>${letter}`;
      }
      case "dot": return `<circle r="${s * 0.5}" fill="${fill}"/>`;
      default: return `<circle r="${s}" fill="${fill}"/>${letter}`;
    }
  }

  function render() {
    const img = DATA.map.images;
    const zip = DATA.map.ziplines.map(z =>
      `<polyline class="zipline" points="${z.points.map(([x, y]) => `${(x * SIZE).toFixed(1)},${(y * SIZE).toFixed(1)}`).join(" ")}" stroke="${z.color}"/>`).join("");
    // In-game minimap look: a grey disc in a ring, streets painted near-black on top, so the buildings
    // (holes in the street image) show the disc's grey. Team glows sit in the corners.
    const c = SIZE / 2, r = SIZE / 2 + PAD - 12;
    svg.innerHTML = `
      <defs>
        <radialGradient id="mm-disc"><stop offset="0" stop-color="#46464a"/><stop offset=".75" stop-color="#3a3a3d"/><stop offset="1" stop-color="#262628"/></radialGradient>
        <radialGradient id="mm-amber"><stop offset="0" stop-color="${TEAM[0]}" stop-opacity=".3"/><stop offset="1" stop-color="${TEAM[0]}" stop-opacity="0"/></radialGradient>
        <radialGradient id="mm-blue"><stop offset="0" stop-color="${TEAM[1]}" stop-opacity=".26"/><stop offset="1" stop-color="${TEAM[1]}" stop-opacity="0"/></radialGradient>
        <filter id="mm-streets" x="-2%" y="-2%" width="104%" height="104%" color-interpolation-filters="sRGB">
          <feColorMatrix in="SourceAlpha" type="matrix" values="0 0 0 0 .33  0 0 0 0 .33  0 0 0 0 .34  0 0 0 1 0" result="rimSrc"/>
          <feMorphology in="rimSrc" operator="dilate" radius="1.6" result="rim"/>
          <feColorMatrix in="SourceAlpha" type="matrix" values="0 0 0 0 .05  0 0 0 0 .052  0 0 0 0 .058  0 0 0 1 0" result="fill"/>
          <feMerge><feMergeNode in="rim"/><feMergeNode in="fill"/></feMerge>
        </filter>
        <filter id="mm-shadow" x="-10%" y="-10%" width="120%" height="120%"><feDropShadow dx="0" dy="6" stdDeviation="10" flood-color="#000" flood-opacity=".7"/></filter>
      </defs>
      <circle cx="${MIN}" cy="${SIZE + PAD}" r="${PAD * 8}" fill="url(#mm-amber)"/>
      <circle cx="${SIZE + PAD}" cy="${MIN}" r="${PAD * 8}" fill="url(#mm-blue)"/>
      <circle class="mm-ring" cx="${c}" cy="${c}" r="${r + 9}" filter="url(#mm-shadow)"/>
      <circle cx="${c}" cy="${c}" r="${r}" fill="url(#mm-disc)"/>
      <image class="base street" href="img/map_base.png" width="${SIZE}" height="${SIZE}" filter="url(#mm-streets)"/>
      <image class="tunnels" href="img/tunnels_mid.png" width="${SIZE}" height="${SIZE}"/>
      <image class="tunnels" href="img/tunnels_rat.png" width="${SIZE}" height="${SIZE}"/>
      <image class="heat" width="${SIZE}" height="${SIZE}" preserveAspectRatio="none"/>
      <g class="layer-ziplines" data-layer="ziplines">${zip}</g>
      <g class="alert-rings"></g>
      <g class="points">${points.map((p, i) => `
        <g class="pt" data-i="${i}" data-layer="${p.layer}" data-x="${p.x * SIZE}" data-y="${p.y * SIZE}" data-tip="${esc(p.tip)}">
          <g class="glyph">${shapeSvg(BY_ID[p.layer], p.team)}</g>
          ${p.name ? `<text class="name" x="14" y="5">${esc(p.name)}</text>` : ""}
        </g>`).join("")}
      </g>`;
    applyView();
    applyFilters();
  }

  function applyView() {
    const v = state.view;
    svg.setAttribute("viewBox", `${v.x} ${v.y} ${v.w} ${v.w}`);
    const k = Math.max(0.35, v.w / FULL);  // keep markers a readable size while zoomed in
    for (const g of svg.querySelectorAll(".pt, .ring")) g.setAttribute("transform", `translate(${g.dataset.x} ${g.dataset.y}) scale(${k})`);
    svg.style.setProperty("--zip-w", (2.2 * v.w / FULL).toFixed(2));
  }

  function applyFilters() {
    const t = currentTime();
    svg.classList.toggle("level-street", state.level === "street");
    svg.classList.toggle("level-under", state.level === "under");
    svg.classList.toggle("show-names", state.names);
    svg.querySelector(".layer-ziplines").style.display = state.on.has("ziplines") && state.level !== "under" ? "" : "none";
    for (const g of svg.querySelectorAll(".pt")) {
      const p = points[+g.dataset.i], l = BY_ID[p.layer];
      const levelOk = state.level === "all" || (state.level === "under") === p.under;
      g.style.display = (state.on.has(p.layer) || alertLayers.has(p.layer)) && levelOk ? "" : "none";
      g.classList.toggle("pending", t != null && l.spawn != null && t < l.spawn);
    }
    renderHeat(t);
    updateLegendTimes(t);
  }

  // ---------- time ----------
  function currentTime() {
    // Following a timer that hasn't started shows everything, rather than fading it all as "not up yet".
    if (state.follow) return elapsed() > 0 ? elapsed() : null;
    return state.time;
  }

  function setTime(t) {
    state.time = t;
    $("#map-time").value = t ?? 0;
    $("#map-time-label").textContent = t == null ? "Any time" : fmtTime(t);
    applyFilters();
  }

  function updateLegendTimes(t) {
    for (const el of document.querySelectorAll("#map-layers [data-spawn]")) {
      const spawn = +el.dataset.spawn;
      el.textContent = t == null ? `from ${fmtTime(spawn)}` : t >= spawn ? "up" : `in ${fmtTime(spawn - t)}`;
      el.classList.toggle("up", t != null && t >= spawn);
    }
  }

  // ---------- heatmap ----------
  async function renderHeat(t) {
    const img = svg.querySelector(".heat");
    if (!state.heat) { img.style.display = "none"; return; }
    if (!state.heatData) {
      img.style.display = "none";
      state.heatData = "loading";
      state.heatData = await api.get_heatmap();
    }
    if (state.heatData === "loading") return;
    const phase = t == null ? "all" : PHASES.find(([, lo, hi]) => t >= lo && t < hi)[0];
    $("#heat-phase").textContent = phase === "all" ? "all match times" : `minutes ${phase}`;
    img.style.display = "";
    if (state.heatPhase === phase) return;
    state.heatPhase = phase;
    const cells = state.heatData.phases[phase], cell = state.heatData.cell;
    const N = 512, canvas = document.createElement("canvas");
    canvas.width = canvas.height = N;
    const ctx = canvas.getContext("2d");
    // Rank cells by deaths and only paint the busiest third, so hotspots stand out.
    const sorted = cells.map(c => c[2]).sort((a, b) => a - b);
    const floor = sorted[Math.floor(sorted.length * 0.66)], top = sorted[Math.floor(sorted.length * 0.995)];
    const px = Math.max(1, cell * N);
    for (const [x, y, n] of cells) {
      if (n < floor) continue;
      const v = Math.min(1, Math.log(n / floor) / Math.log(top / floor));
      ctx.fillStyle = `hsla(${Math.round(55 - v * 55)}, 100%, ${50 + v * 10}%, ${(0.12 + v * 0.7).toFixed(2)})`;
      ctx.fillRect(x * N - px / 2, y * N - px / 2, px, px);
    }
    img.setAttribute("href", canvas.toDataURL());
  }

  // ---------- zoom & pan ----------
  function zoom(factor, cx = state.view.x + state.view.w / 2, cy = state.view.y + state.view.w / 2) {
    const v = state.view, w = Math.min(FULL, Math.max(120, v.w * factor));
    v.x = Math.min(MIN + FULL - w, Math.max(MIN, cx - (cx - v.x) * (w / v.w)));
    v.y = Math.min(MIN + FULL - w, Math.max(MIN, cy - (cy - v.y) * (w / v.w)));
    v.w = w;
    applyView();
  }

  function toSvg(e) {
    const r = svg.getBoundingClientRect(), v = state.view;
    return [v.x + (e.clientX - r.left) / r.width * v.w, v.y + (e.clientY - r.top) / r.height * v.w];
  }

  function bindZoomPan() {
    // Plain scrolling moves the page; Ctrl + scroll (or a trackpad pinch, which sends Ctrl) zooms the map.
    let hintTimer = null;
    svg.addEventListener("wheel", e => {
      if (!e.ctrlKey && !e.metaKey) {
        const hint = $("#map-zoom-hint");
        hint.hidden = false;
        clearTimeout(hintTimer);
        hintTimer = setTimeout(() => hint.hidden = true, 1200);
        return;
      }
      e.preventDefault();
      zoom(e.deltaY > 0 ? 1.2 : 1 / 1.2, ...toSvg(e));
    }, { passive: false });
    let drag = null;
    svg.addEventListener("pointerdown", e => { drag = { x: e.clientX, y: e.clientY, vx: state.view.x, vy: state.view.y }; svg.setPointerCapture(e.pointerId); });
    svg.addEventListener("pointermove", e => {
      if (!drag) return;
      const r = svg.getBoundingClientRect(), v = state.view, s = v.w / r.width;
      v.x = Math.min(MIN + FULL - v.w, Math.max(MIN, drag.vx - (e.clientX - drag.x) * s));
      v.y = Math.min(MIN + FULL - v.w, Math.max(MIN, drag.vy - (e.clientY - drag.y) * s));
      applyView();
    });
    svg.addEventListener("pointerup", () => drag = null);
    $("#map-zoom-in").addEventListener("click", () => zoom(1 / 1.4));
    $("#map-zoom-out").addEventListener("click", () => zoom(1.4));
    $("#map-zoom-reset").addEventListener("click", () => { state.view = { x: MIN, y: MIN, w: FULL }; applyView(); });
  }

  // ---------- controls ----------
  function buildLegend() {
    const counts = {};
    points.forEach(p => counts[p.layer] = (counts[p.layer] || 0) + 1);
    counts.ziplines = DATA.map.ziplines.length;
    const groups = [...new Set(LAYERS.map(l => l.group))];
    $("#map-layers").innerHTML = groups.map(g => `
      <div class="layer-group"><div class="layer-group-head"><span>${esc(g)}</span>
        <button class="link" data-group="${esc(g)}">toggle all</button></div>
      ${LAYERS.filter(l => l.group === g && counts[l.id]).map(l => `
        <label class="layer"><input type="checkbox" data-layer="${l.id}" ${state.on.has(l.id) ? "checked" : ""}>
          <svg class="swatch" viewBox="-12 -12 24 24">${l.shape === "line" ? `<line x1="-10" y1="0" x2="10" y2="0" stroke="${l.color}" stroke-width="4"/>` : shapeSvg(l, 0)}</svg>
          <span class="lname">${esc(l.label)}</span>
          ${l.spawn != null ? `<span class="spawn" data-spawn="${l.spawn}"></span>` : ""}
          <span class="count">${counts[l.id]}</span></label>`).join("")}
      </div>`).join("");
    $("#map-layers").addEventListener("change", e => {
      const id = e.target.dataset.layer;
      e.target.checked ? state.on.add(id) : state.on.delete(id);
      applyFilters();
    });
    $("#map-layers").addEventListener("click", e => {
      const g = e.target.closest("[data-group]")?.dataset.group;
      if (!g) return;
      const ids = LAYERS.filter(l => l.group === g).map(l => l.id);
      const allOn = ids.every(id => state.on.has(id));
      ids.forEach(id => allOn ? state.on.delete(id) : state.on.add(id));
      $$("#map-layers input").forEach(cb => cb.checked = state.on.has(cb.dataset.layer));
      applyFilters();
    });
  }

  function bindControls() {
    $$("#map-levels button").forEach(b => b.addEventListener("click", () => {
      state.level = b.dataset.level;
      $$("#map-levels button").forEach(x => x.classList.toggle("active", x === b));
      applyFilters();
    }));
    $("#map-names").addEventListener("change", e => { state.names = e.target.checked; applyFilters(); });
    $("#map-heat").addEventListener("change", e => { state.heat = e.target.checked; $("#heat-note").hidden = !state.heat; applyFilters(); });
    $("#map-time").max = MATCH_END;
    $("#map-time").addEventListener("input", e => { stopPlay(); state.follow = false; $("#map-follow").checked = false; setTime(+e.target.value); });
    $("#map-time-clear").addEventListener("click", () => { stopPlay(); state.follow = false; $("#map-follow").checked = false; setTime(null); });
    $("#map-play").addEventListener("click", () => {
      if (state.playing) return stopPlay();
      state.follow = false; $("#map-follow").checked = false;
      if (state.time == null || state.time >= MATCH_END) setTime(0);
      $("#map-play").textContent = "❚❚";
      state.playing = setInterval(() => {   // one match minute every half second
        const next = (state.time ?? 0) + 60;
        if (next > MATCH_END) return stopPlay();
        setTime(next);
      }, 500);
    });
    $("#map-follow").addEventListener("change", e => {
      stopPlay();
      state.follow = e.target.checked;
      if (!state.follow) setTime(state.time);
    });
    // While following the Match Timer, refresh once a second.
    setInterval(() => {
      if (!state.follow) return;
      const t = elapsed();
      $("#map-time").value = t;
      $("#map-time-label").textContent = t > 0 ? `${fmtTime(t)} (timer)` : "Any time (timer stopped)";
      applyFilters();
    }, 1000);
  }

  function stopPlay() {
    if (state.playing) clearInterval(state.playing);
    state.playing = null;
    $("#map-play").textContent = "▶";
  }

  // ---------- alert circles ----------
  // While an alert is in its warning window, show a quiet ring at its locations. When it spawns, pulse
  // three times and fade out over UP_SECONDS so the map goes back to normal.
  const UP_SECONDS = 10;
  let alertKey = "", alertLayers = new Set();

  function activeAlerts(t) {
    const warn = Alerts.warnSeconds();
    if (!warn || t <= 0) return [];
    return alertCandidates().filter(c => c.map?.length && Alerts.isOn(c.cat) && t >= c.at - warn && t < c.at + UP_SECONDS)
      .map(c => ({ ...c, state: t < c.at ? "warn" : "up" }));
  }

  function updateAlerts(t) {
    if (!svg) return;
    const active = activeAlerts(t);
    const key = active.map(a => `${a.key}:${a.state}`).join("|");
    if (key !== alertKey) {
      alertKey = key;
      alertLayers = new Set(active.flatMap(a => a.map));
      const byLayer = Object.fromEntries(active.flatMap(a => a.map.map(l => [l, a])));
      // A negative delay picks up the spawn animation where it is, if something else redraws the rings.
      svg.querySelector(".alert-rings").innerHTML = points
        .filter(p => byLayer[p.layer])
        .map(p => {
          const a = byLayer[p.layer];
          const up = a.state === "up";
          const delay = up ? ` style="animation-delay:${-(t - a.at).toFixed(1)}s"` : "";
          return `<g class="ring ${a.state}"${delay} data-x="${p.x * SIZE}" data-y="${p.y * SIZE}">
            <circle r="20"/>${up ? `<circle class="pulse" r="20"${delay}/>` : ""}</g>`;
        }).join("");
      applyView();
      applyFilters();
      $("#map-alerts").innerHTML = active.map(a => `<div class="map-alert ${a.state}"><b>${esc(a.say)}</b><span></span></div>`).join("");
    }
    // Only the countdowns change between rebuilds, so the slide-in animation plays once.
    $$("#map-alerts .map-alert span").forEach((el, i) => {
      const a = active[i];
      el.textContent = a.state === "warn" ? fmtTime(a.at - t) : "UP";
    });
  }

  // Bring the Match screen (which holds the map) forward when a warning with map locations fires.
  function focusAlerts() {
    const btn = document.querySelector('.nav[data-view="match"]');
    if (btn && !btn.classList.contains("active")) btn.click();
  }

  function init() {
    svg = $("#map-svg");
    points = collectPoints();
    render();
    buildLegend();
    bindZoomPan();
    bindControls();
    state.follow = $("#map-follow").checked;   // on the Match screen the map follows the timer by default
    setTime(null);
  }

  return { init, updateAlerts, focusAlerts };
})();
