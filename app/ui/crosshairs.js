"use strict";

// Crosshairs screen: the deadlockit.com community database (scripts/fetch_crosshairs.py), with a preview
// of each crosshair and its in-game import code. Loaded the first time the screen is opened.
const Crosshairs = (() => {
  const PAGE = 48;
  let all = null, shown = PAGE, cat = "all", shape = "", favs = new Set();

  // Backgrounds are painted into the canvas itself (a CSS background behind the canvas
  // didn't show in the desktop app).
  const BACKGROUNDS = {
    street: [[0, "#6f7d86"], [0.45, "#8c8a7d"], [0.46, "#4e4438"], [1, "#6b5a46"]],
    sky: [[0, "#8fb6d8"], [1, "#d7e6ef"]],
    dark: [[0, "#121212"], [1, "#121212"]],
    light: [[0, "#e9e6df"], [1, "#e9e6df"]],
  };
  const pipLook = v => v.width > 0 && v.height > 0 && v.pipOpacity > 0;
  const pipGap = v => (v.staticGap ? 11 : 17) + v.gap * (v.staticGap || v.gap < 0 ? 1 : 2);

  // Simple shape groups for the Shape filter, worked out from each crosshair's settings.
  const SHAPES = { dot: "Dot", plus: "Cross", gap: "Cross with gap", dotcross: "Dot + cross", squares: "Squares" };
  // A symbol that looks like each shape, shown in the dropdown (a <select> can't hold pictures).
  const SHAPE_ICONS = { dot: "●", plus: "✚", gap: "✛", dotcross: "⌖", squares: "⁘" };
  function shapeOf(v) {
    const dot = v.dotSize > 0 && v.dotOpacity > 0, pips = pipLook(v);
    if (dot && pips) return "dotcross";
    if (dot) return "dot";
    if (!pips) return "";
    if (v.height <= v.width * 1.5) return "squares";
    return pipGap(v) - v.height / 2 <= v.width / 2 + 0.5 ? "plus" : "gap";
  }

  // Draw a crosshair at its in-game pixel size, centered on the canvas.
  // Pips sit `gap` from the center (with the game's base offsets) and are `height` long, `width` thick.
  function draw(canvas, v, zoom = 1, bg = "") {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || 200, h = canvas.clientHeight || 120;
    canvas.width = w * dpr; canvas.height = h * dpr;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (BACKGROUNDS[bg]) {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      BACKGROUNDS[bg].forEach(([at, color]) => g.addColorStop(at, color));
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    }
    ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, 0, 0);
    const x = w / 2 / zoom, y = h / 2 / zoom;
    const fill = a => `rgba(${v.red}, ${v.green}, ${v.blue}, ${a})`;
    const border = a => `rgba(${v.redBorder}, ${v.greenBorder}, ${v.blueBorder}, ${a})`;

    if (v.dotSize > 0 && v.dotOpacity > 0) {
      ctx.fillStyle = fill(v.dotOpacity);
      ctx.beginPath(); ctx.arc(x, y, v.dotSize / 2, 0, 2 * Math.PI); ctx.fill();
    }
    if (v.dotBorder > 0 && v.dotBorderOpacity > 0 && v.dotOpacity > 0) {
      ctx.strokeStyle = border(v.dotBorderOpacity);
      ctx.lineWidth = v.dotBorder;
      ctx.beginPath(); ctx.arc(x, y, v.dotSize / 2 + v.dotBorderGap / 2 + v.dotBorder / 2, 0, 2 * Math.PI); ctx.stroke();
    }
    if (!pipLook(v)) return;
    const gap = pipGap(v), len = v.height;
    const pips = [[0, 1], [0, -1], [1, 0], [-1, 0]];
    for (const [dx, dy] of pips) {
      const cx = x + dx * gap, cy = y + dy * gap;
      const rw = dx ? len : v.width, rh = dx ? v.width : len;
      if (v.lineBorder > 0 && v.lineBorderOpacity > 0) {
        // A frame `lineBorder` thick, `lineBorderGap` away from the pip (drawn as 4 strips so the
        // gap stays see-through).
        const g = v.lineBorderGap, t = v.lineBorder;
        const L = cx - rw / 2 - g - t, T = cy - rh / 2 - g - t, W = rw + 2 * (g + t), H = rh + 2 * (g + t);
        ctx.fillStyle = border(v.lineBorderOpacity);
        ctx.fillRect(L, T, W, t); ctx.fillRect(L, T + H - t, W, t);
        ctx.fillRect(L, T + t, t, H - 2 * t); ctx.fillRect(L + W - t, T + t, t, H - 2 * t);
        if (g <= 0) ctx.fillRect(L + t, T + t, W - 2 * t, H - 2 * t);
      }
      ctx.fillStyle = fill(v.pipOpacity);
      ctx.fillRect(cx - rw / 2, cy - rh / 2, rw, rh);
    }
  }

  function matches() {
    const q = $("#xh-search").value.trim().toLowerCase();
    return all.filter(c => (cat === "all" || (cat === "favs" ? favs.has(c.url) : c.category === cat))
      && (!shape || c.shape === shape)
      && (!q || c.name.toLowerCase().includes(q)));
  }

  function render() {
    const list = matches();
    const grid = $("#xh-grid");
    grid.innerHTML = list.slice(0, shown).map((c, i) => `
      <div class="xh-card">
        <canvas class="xh-canvas" data-i="${i}"></canvas>
        <div class="xh-info">
          <b title="${esc(c.name)}">${esc(c.name)}</b>
          <span class="xh-cat ${esc(c.category)}">${esc(c.category)}</span>${c.hero ? `<span class="xh-hero">${esc(c.hero)}</span>` : ""}
        </div>
        <div class="xh-actions">
          <button class="primary xh-copy" data-code="${esc(c.code)}">Copy code</button>
          <button class="xh-fav ${favs.has(c.url) ? "on" : ""}" data-url="${esc(c.url)}" title="Save">${favs.has(c.url) ? "★" : "☆"}</button>
          <a href="${esc(c.url)}" title="Open on deadlockit.com">↗</a>
        </div>
      </div>`).join("") || `<div class="empty">${cat === "favs" ? "No saved crosshairs yet. Tap ☆ on one to save it." : "No crosshairs match."}</div>`;
    const visible = list.slice(0, shown);
    const zoom = $("#xh-zoom").checked ? 2 : 1;
    const bg = $("#xh-bg").value;
    grid.querySelectorAll(".xh-canvas").forEach(cv => draw(cv, visible[+cv.dataset.i].values, zoom, bg));
    $("#xh-more").hidden = list.length <= shown;
    $("#xh-status").textContent = `${num(list.length)} crosshairs${list.length > shown ? `, showing ${num(shown)}` : ""}.`;
  }

  function copy(text, btn) {
    const done = () => { btn.textContent = "Copied!"; setTimeout(() => { btn.textContent = "Copy code"; }, 1500); };
    const fallback = () => {
      const ta = Object.assign(document.createElement("textarea"), { value: text });
      document.body.append(ta); ta.select(); document.execCommand("copy"); ta.remove(); done();
    };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, fallback);
    else fallback();
  }

  async function load() {
    $("#xh-status").textContent = "Loading crosshairs…";
    const res = await api.get_crosshairs();
    all = res.crosshairs || [];
    // Streamer picks first, then the newest submissions (the site lists newest first).
    all.sort((a, b) => (b.category === "streamer") - (a.category === "streamer"));
    if (!all.length) { $("#xh-status").textContent = "No crosshair data yet. Run scripts/fetch_crosshairs.py."; return; }
    all.forEach(c => {
      c.shape = shapeOf(c.values || {});
      // Some names carry leftover web code from the site (e.g. "<img src=..."); drop it.
      c.name = (c.name || "").replace(/<[^>]*(>|$)/g, "").trim() || "Untitled";
    });
    const count = k => all.filter(c => c.shape === k).length;
    $("#xh-shape").innerHTML = `<option value="">Any shape</option>`
      + Object.entries(SHAPES).map(([k, name]) => `<option value="${k}">${name} ${SHAPE_ICONS[k]} (${num(count(k))})</option>`).join("");
    $("#xh-shape").value = shape;
    render();
  }

  function init() {
    favs = new Set(DATA.settings.crosshair_favs || []);
    const bg = DATA.settings.crosshair_bg || "street";
    $("#xh-bg").value = bg;
    $("#xh-grid").dataset.bg = bg;
    document.querySelector('.nav[data-view="crosshairs"]').addEventListener("click", () => { if (!all) load(); });
    $("#xh-search").addEventListener("input", () => { if (all) { shown = PAGE; render(); } });
    $$(".xh-cats button").forEach(b => b.addEventListener("click", () => {
      cat = b.dataset.cat; shown = PAGE;
      $$(".xh-cats button").forEach(x => x.classList.toggle("active", x === b));
      if (all) render();
    }));
    $("#xh-bg").addEventListener("change", e => {
      $("#xh-grid").dataset.bg = e.target.value;
      api.save_settings({ crosshair_bg: e.target.value });
      if (all) render();
    });
    $("#xh-shape").addEventListener("change", e => { shape = e.target.value; shown = PAGE; if (all) render(); });
    $("#xh-zoom").checked = !!DATA.settings.crosshair_zoom;
    $("#xh-zoom").addEventListener("change", e => {
      api.save_settings({ crosshair_zoom: e.target.checked });
      if (all) render();
    });
    $("#xh-more").addEventListener("click", () => { shown += PAGE; render(); });
    $("#xh-grid").addEventListener("click", e => {
      const c = e.target.closest(".xh-copy");
      if (c) return copy(c.dataset.code, c);
      const f = e.target.closest(".xh-fav");
      if (f) {
        favs.has(f.dataset.url) ? favs.delete(f.dataset.url) : favs.add(f.dataset.url);
        api.save_settings({ crosshair_favs: [...favs] });
        render();
      }
    });
  }

  return { init, draw };
})();
