"use strict";
// Build view (used on hero pages and the Builds screen) and the Builds screen itself:
// browse all recommended builds, filter them, and compare two side by side. Uses globals from app.js.

const BuildView = (() => {
  const SECTION_NAMES = {
    earlygame: "Early game", early: "Early game", lane: "Laning", laning: "Laning",
    midgame: "Mid game", mid: "Mid game", lategame: "Late game", late: "Late game",
  };
  const SLOTS = ["weapon", "vitality", "spirit"];

  // Item icon size: a few set steps, remembered on this PC.
  const TILE_SIZES = [1, 1.2, 1.4, 1.6, 1.8];
  let tileStep = 0;
  try { tileStep = Math.min(TILE_SIZES.length - 1, Math.max(0, +localStorage.getItem("tileSize") || 0)); } catch {}
  function setTileStep(n) {
    tileStep = Math.min(TILE_SIZES.length - 1, Math.max(0, n));
    document.documentElement.style.setProperty("--tile", TILE_SIZES[tileStep]);
    $$(".bv-size-range").forEach(r => { r.value = tileStep; });
    try { localStorage.setItem("tileSize", tileStep); } catch {}
  }
  document.documentElement.style.setProperty("--tile", TILE_SIZES[tileStep]);
  document.addEventListener("input", e => { if (e.target.matches(".bv-size-range")) setTileStep(+e.target.value); });

  const item = id => DATA.items[id] || {};
  const allItems = b => b.sections.flatMap(s => s.items);
  const uniqueIds = b => [...new Set(allItems(b).map(i => i.id))].filter(id => item(id).type === "upgrade");
  const soulCost = ids => ids.reduce((sum, id) => sum + (item(id).cost || 0), 0);
  const heroOf = b => DATA.heroes.find(h => h.id === b.hero_id);

  function sectionTitle(s, i) {
    if (!s.name) return `Group ${i + 1}`;
    return SECTION_NAMES[s.name.toLowerCase().replace(/\s+/g, "")] || s.name.replace(/^./, c => c.toUpperCase());
  }

  function slotMix(b) {
    const ids = uniqueIds(b), total = soulCost(ids) || 1;
    return Object.fromEntries(SLOTS.map(slot => [slot, soulCost(ids.filter(id => item(id).slot === slot)) / total]));
  }

  // "Gun", "Spirit" or "Hybrid" from where the souls go.
  function focus(b) {
    const m = slotMix(b);
    return m.weapon >= 0.5 ? "gun" : m.spirit >= 0.45 ? "spirit" : "hybrid";
  }

  function isOutdated(b) {
    const major = DATA.timeline.major_update;
    return major && b.last_updated && b.last_updated.slice(0, 10) < major.date;
  }

  function proBadge(b) {
    const p = b.pro;
    return `<span class="badge pro">PRO · #${p.rank} ${esc(p.region)} · ${p.matches} games · ${Math.round(p.win_rate * 100)}% WR</span>`;
  }

  function patchBadge(b) {
    if (b.kind === "pro") return `<span class="badge ok" title="Built from this player's recent matches">From recent matches · current patch</span>`;
    const date = b.last_updated ? new Date(b.last_updated).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "unknown";
    return isOutdated(b)
      ? `<span class="badge warn" title="Last edited before the ${esc(DATA.timeline.major_update.name)} update; items or abilities may have changed">Updated ${esc(date)} · before ${esc(DATA.timeline.major_update.name)}</span>`
      : `<span class="badge ok">Updated ${esc(date)} · current patch</span>`;
  }

  function mixBar(b) {
    const m = slotMix(b);
    return `<div class="mix" title="Where the souls go">${SLOTS.map(s => `<span class="${s}" style="width:${(m[s] * 100).toFixed(1)}%"></span>`).join("")}</div>
      <div class="mix-legend">${SLOTS.map(s => `<span class="${s}">${s} ${Math.round(m[s] * 100)}%</span>`).join("")}</div>`;
  }

  function tile(entry) {
    const it = item(entry.id);
    return `<button class="bv-item ${esc(it.slot || "")}" data-item="${entry.id}" data-note="${esc(entry.note || "")}" data-imbue="${esc(entry.imbue_target || "")}">
      ${it.image ? `<img src="${esc(it.image)}" alt="" loading="lazy">` : ""}
      <span class="nm">${esc(it.name || entry.name)}</span>
      ${entry.role ? `<span class="cost">~${fmtTime(entry.buy_time_s)}</span><span class="role-tag ${esc(entry.role)}">${esc(entry.role)}</span>`
        : it.cost ? `<span class="cost">${num(it.cost)}</span>` : ""}
      ${entry.note && !entry.role ? `<span class="has-note" title="Author's note">i</span>` : ""}
    </button>`;
  }

  function section(s, i) {
    const notes = s.items.filter(x => x.note && !x.role);
    const cost = soulCost([...new Set(s.items.map(x => x.id))]);
    return `<div class="bv-section">
      <div class="bv-sec-head">
        <span class="bv-num">${i + 1}</span>
        <h4>${esc(sectionTitle(s, i))}</h4>
        <span class="bv-sec-meta">${s.items.length} items${cost ? ` · ${num(cost)} souls` : ""}</span>
      </div>
      ${s.description ? `<div class="bv-sec-desc">${esc(s.description)}</div>` : ""}
      <div class="bv-items">${s.items.map(tile).join("")}</div>
      ${notes.length ? `<details class="bv-notes" ${notes.length <= 2 ? "open" : ""}>
        <summary>${notes.length} author note${notes.length > 1 ? "s" : ""}</summary>
        ${notes.map(x => `<div class="bv-note"><img src="${esc(item(x.id).image || "")}" alt=""><div><b>${esc(item(x.id).name || x.name)}</b> ${esc(x.note)}</div></div>`).join("")}
      </details>` : ""}
    </div>`;
  }

  // Abilities down the side, levels across; each cell says what that point does.
  function skillChart(b, hero) {
    const steps = b.ability_order || [];
    if (!steps.length) return "";
    const heroAbilities = hero ? hero.abilities.map(a => a.name) : [];
    const names = [...new Set([...heroAbilities.filter(n => steps.some(s => s.ability === n)), ...steps.map(s => s.ability)])];
    const icon = n => hero?.abilities.find(a => a.name === n)?.image;
    const maxed = [];
    steps.forEach(s => { if (s.kind === "upgrade" && s.tier === 3) maxed.push(s.ability); });
    return `<div class="bv-skills">
      <div class="bv-skill-grid" style="grid-template-columns: 150px repeat(${steps.length}, minmax(22px, 1fr))">
        <div></div>${steps.map((_, i) => `<div class="lvl">${i + 1}</div>`).join("")}
        ${names.map(n => `
          <div class="ab">${icon(n) ? `<img src="${esc(icon(n))}" alt="">` : ""}<span>${esc(n)}</span></div>
          ${steps.map(s => s.ability !== n ? `<div class="cell"></div>`
            : s.kind === "unlock" ? `<div class="cell unlock" title="Unlock ${esc(n)}">U</div>`
            : `<div class="cell t${s.tier}" title="${esc(n)} upgrade ${s.tier} (${[1, 2, 5][s.tier - 1]} AP)">${s.tier}</div>`).join("")}`).join("")}
      </div>
      ${maxed.length ? `<div class="bv-maxorder">Max order: ${maxed.map(n => `<b>${esc(n)}</b>`).join(" → ")}</div>` : ""}
      <div class="hint">U = unlock · 1 / 2 / 3 = upgrade tier (1, 2, 5 ability points)</div>
    </div>`;
  }

  function render(b, { showHero = false } = {}) {
    const hero = heroOf(b);
    const ids = uniqueIds(b);
    return `<div class="bv" data-build="${b.build_id}">
      <div class="bv-head">
        ${showHero && hero ? `<img class="bv-hero" src="img/heroes/${esc(hero.class_name)}_card.webp" alt="">` : ""}
        <div class="bv-title">
          ${showHero && hero ? `<div class="kicker">${esc(hero.name)}</div>` : ""}
          <h3>${esc(b.name || "Untitled build")}</h3>
          <div class="bv-by">by <b>${esc(b.author)}</b> ${b.kind === "pro" ? proBadge(b) : `· version ${b.version ?? "?"}`} ${patchBadge(b)}
            ${b.imported ? `<span class="badge info">Imported</span> <button class="link bv-remove" data-remove="${b.hero_id}:${b.build_id}">Remove</button>` : ""}
            ${b.video_url ? `<a class="bv-video" href="${esc(b.video_url)}">▶ Watch the video</a>` : ""}</div>
        </div>
        ${b.kind === "pro" ? `<div class="bv-legend"><span class="role-tag core">core</span> 60%+ of games<br><span class="role-tag flex">flex</span> 35–60%<br><span class="role-tag situational">situational</span> 20–35%</div>`
          : `<button class="bv-copy" data-copy="${b.build_id}" title="Copy the build ID to find this build in Deadlock">Copy build ID<br><b>${b.build_id}</b></button>`}
      </div>
      <div class="bv-summary">
        <div class="chip-stat"><b>${ids.length}</b><span>items</span></div>
        <div class="chip-stat"><b>${num(soulCost(ids))}</b><span>souls for everything</span></div>
        <div class="chip-stat"><b>${{ gun: "Gun", spirit: "Spirit", hybrid: "Hybrid" }[focus(b)]}</b><span>focus</span></div>
        <div class="bv-mix">${mixBar(b)}</div>
      </div>
      ${b.description ? `<details class="bv-desc"><summary>Author's description</summary><div>${esc(b.description)}</div></details>` : ""}
      <div class="bv-size" title="Make the item icons bigger or smaller">Item size
        <button class="bv-size-btn" data-size="-1" aria-label="Smaller">−</button>
        <input type="range" class="bv-size-range" min="0" max="${TILE_SIZES.length - 1}" step="1" value="${tileStep}" aria-label="Item size">
        <button class="bv-size-btn" data-size="1" aria-label="Bigger">+</button></div>
      <div class="bv-sections">${b.sections.map(section).join("")}</div>
      <div class="section-title">Skill order</div>
      ${skillChart(b, hero)}
    </div>`;
  }

  // ---------- item popover: hover to read, click on phone, right-click to pin copies side by side ----------
  function itemHtml(btn) {
    const it = item(+btn.dataset.item);
    return `
      <div class="ip-head">${it.image ? `<img src="${esc(it.image)}" alt="">` : ""}
        <div><b>${esc(it.name || "")}</b>
          <div class="ip-meta ${esc(it.slot || "")}">${esc(it.slot || "")}${it.tier ? ` · tier ${it.tier}` : ""}${it.cost ? ` · ${num(it.cost)} souls` : ""}</div></div></div>
      ${it.passive ? `<p><span class="ip-k">Passive</span>${esc(it.passive)}</p>` : ""}
      ${it.active ? `<p><span class="ip-k">Active</span>${esc(it.active)}</p>` : ""}
      ${it.win_rate ? `<p class="ip-wr">Win rate when bought: <b>${(it.win_rate * 100).toFixed(1)}%</b> (all heroes)</p>` : ""}
      ${btn.dataset.imbue ? `<p><span class="ip-k">Imbue on</span>${esc(btn.dataset.imbue)}</p>` : ""}
      ${btn.dataset.note ? `<p class="ip-note"><span class="ip-k">Author's note</span>${esc(btn.dataset.note)}</p>` : ""}`;
  }

  // Under the tile's whole group of items (or above it), lined up with the tile, so it never
  // covers the items you're looking through. Falls back to beside the tile if neither fits.
  function place(pop, btn) {
    const r = btn.getBoundingClientRect(), pw = pop.offsetWidth, ph = pop.offsetHeight;
    const g = (btn.closest(".bv-items") || btn).getBoundingClientRect();
    let x = Math.max(8, Math.min(r.left, innerWidth - pw - 8)), y;
    if (g.bottom + 6 + ph <= innerHeight - 8) y = g.bottom + 6;
    else if (g.top - 6 - ph >= 8) y = g.top - 6 - ph;
    else {
      x = r.right + 8 + pw <= innerWidth - 8 ? r.right + 8 : Math.max(8, r.left - pw - 8);
      y = Math.max(8, Math.min(r.top, innerHeight - ph - 8));
    }
    pop.style.left = x + "px"; pop.style.top = y + "px";
  }

  let shownFor = null;
  function showItem(btn) {
    const pop = $("#item-pop");
    pop.innerHTML = itemHtml(btn) + (matchMedia("(hover: hover)").matches ? `<div class="ip-hint" title="Right-click the item to pin this box and compare items"><svg class="ip-mouse" viewBox="0 0 24 32" aria-hidden="true"><rect x="2" y="2" width="20" height="28" rx="10" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v12M2 14h20" stroke="currentColor" stroke-width="2"/><path d="M13 3.2A9 9 0 0 1 21 12v1h-8z" fill="var(--accent)"/></svg>Pin</div>` : "");
    pop.hidden = false; shownFor = btn;
    place(pop, btn);
  }
  function hideItem() { $("#item-pop").hidden = true; shownFor = null; }

  const pins = () => $$(".item-pop.pinned");
  function unpin(pop) { pop.remove(); markPinned(); }
  function pinItem(btn) {
    const id = btn.dataset.item;
    const old = pins().find(p => p.dataset.item === id);
    if (old) { unpin(old); return; }
    const pop = document.createElement("div");
    pop.className = "item-pop pinned"; pop.dataset.item = id;
    pop.innerHTML = `<button class="ip-close" title="Unpin">×</button>${itemHtml(btn)}`;
    document.body.append(pop);
    // Lay new pins out left to right so they sit side by side for comparing.
    const n = pins().length - 1, w = pop.offsetWidth + 8;
    const perRow = Math.max(1, Math.floor((innerWidth - 16) / w));
    pop.style.left = (8 + (n % perRow) * w) + "px";
    pop.style.top = Math.max(8, Math.min(innerHeight - pop.offsetHeight - 8, 60 + Math.floor(n / perRow) * 40)) + "px";
    hideItem(); markPinned();
  }
  function markPinned() {
    const ids = new Set(pins().map(p => p.dataset.item));
    $$(".bv-item").forEach(b => b.classList.toggle("pinned", ids.has(b.dataset.item)));
  }

  // Drag a pinned popup anywhere.
  document.addEventListener("pointerdown", e => {
    const pop = e.target.closest(".item-pop.pinned");
    if (!pop || e.target.closest(".ip-close")) return;
    const dx = e.clientX - pop.offsetLeft, dy = e.clientY - pop.offsetTop;
    pop.classList.add("dragging"); document.body.append(pop);
    const move = ev => {
      pop.style.left = Math.max(0, Math.min(innerWidth - 40, ev.clientX - dx)) + "px";
      pop.style.top = Math.max(0, Math.min(innerHeight - 30, ev.clientY - dy)) + "px";
    };
    const up = () => { pop.classList.remove("dragging"); removeEventListener("pointermove", move); removeEventListener("pointerup", up); };
    addEventListener("pointermove", move); addEventListener("pointerup", up);
    e.preventDefault();
  });

  document.addEventListener("mouseover", e => {
    const btn = e.target.closest(".bv-item");
    if (btn && btn !== shownFor) showItem(btn);
    else if (!btn && shownFor) hideItem();
  });
  document.addEventListener("contextmenu", e => {
    const btn = e.target.closest(".bv-item");
    if (btn) { e.preventDefault(); pinItem(btn); }
  });

  function copy(text, btn) {
    const done = () => { btn.classList.add("copied"); setTimeout(() => btn.classList.remove("copied"), 1200); };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, () => fallback());
    else fallback();
    function fallback() {
      const ta = Object.assign(document.createElement("textarea"), { value: text });
      document.body.append(ta); ta.select(); document.execCommand("copy"); ta.remove(); done();
    }
  }

  document.addEventListener("click", e => {
    const sizeBtn = e.target.closest(".bv-size-btn");
    if (sizeBtn) { setTileStep(tileStep + +sizeBtn.dataset.size); return; }
    const close = e.target.closest(".ip-close");
    if (close) { unpin(close.parentElement); return; }
    const tileBtn = e.target.closest(".bv-item");
    if (tileBtn) { showItem(tileBtn); return; }
    const copyBtn = e.target.closest(".bv-copy");
    if (copyBtn) { copy(copyBtn.dataset.copy, copyBtn); return; }
    if (!e.target.closest("#item-pop")) hideItem();
  });
  // Esc closes the hover popup first, then all pinned ones.
  document.addEventListener("keydown", e => {
    if (e.key !== "Escape") return;
    if (!$("#item-pop").hidden) hideItem();
    else pins().forEach(unpin);
  });
  document.addEventListener("scroll", hideItem, true);

  return { render, uniqueIds, soulCost, slotMix, focus, isOutdated, heroOf, item, patchBadge, mixBar };
})();


const BuildsPage = (() => {
  let builds = [], selected = null, compare = [];
  let updates = {};   // "hero:build" -> {version, old_version} for saved builds the author has edited since

  function keyItems(b) {
    // The priciest items, in build order: a quick fingerprint of what the build is about.
    const ids = BuildView.uniqueIds(b);
    const top = ids.filter(id => (BuildView.item(id).tier || 0) >= 4).slice(0, 6);
    return top.length >= 3 ? top : ids.slice(-6);
  }

  function filtered() {
    const q = $("#bp-search").value.trim().toLowerCase();
    const hero = $("#bp-hero").value, focus = $("#bp-focus").value, sort = $("#bp-sort").value;
    const currentOnly = $("#bp-current").checked;
    return builds.filter(b => {
      const h = BuildView.heroOf(b);
      if (hero && String(b.hero_id) !== hero) return false;
      if (focus && BuildView.focus(b) !== focus) return false;
      if (currentOnly && BuildView.isOutdated(b)) return false;
      return !q || [b.name, b.author, h?.name].some(s => (s || "").toLowerCase().includes(q));
    }).sort((a, b) =>
      sort === "hero" ? BuildView.heroOf(a).name.localeCompare(BuildView.heroOf(b).name)
      : (b.last_updated || "").localeCompare(a.last_updated || ""));
  }

  function card(b) {
    const h = BuildView.heroOf(b);
    const key = `${b.hero_id}:${b.build_id}`;
    const date = b.kind === "pro" ? `${b.pro.matches} games` : b.last_updated ? new Date(b.last_updated).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
    return `<div class="bp-card ${selected === key ? "active" : ""} ${BuildView.isOutdated(b) ? "old" : ""}" data-key="${key}" style="--hero:${esc(h?.color || "#e8a23a")}">
      <img class="bp-hero" src="img/heroes/${esc(h?.class_name)}_card.webp" alt="">
      <div class="bp-main">
        <div class="bp-top"><b>${esc(h?.name || "")}</b>
          <span class="bp-date ${BuildView.isOutdated(b) ? "warn" : ""}">${esc(date)}</span></div>
        <div class="bp-name">${esc(b.name || "Untitled")}</div>
        <div class="bp-by">by ${esc(b.author)}${b.imported ? ` <span class="badge info">Imported</span>` : ""}${b.kind === "pro" ? ` <span class="badge pro">PRO #${b.pro.rank} ${esc(b.pro.region)}</span>` : ""}${updates[key] ? ` <span class="badge warn">Update ready</span>` : ""}</div>
        <div class="bp-keys">${keyItems(b).map(id => `<img src="${esc(BuildView.item(id).image || "")}" title="${esc(BuildView.item(id).name || "")}" alt="">`).join("")}</div>
        <div class="mix small">${["weapon", "vitality", "spirit"].map(s => `<span class="${s}" style="width:${(BuildView.slotMix(b)[s] * 100).toFixed(1)}%"></span>`).join("")}</div>
      </div>
      <label class="bp-cmp" title="Pick two builds to compare"><input type="checkbox" data-cmp="${key}" ${compare.includes(key) ? "checked" : ""}> Compare</label>
    </div>`;
  }

  function renderList() {
    const list = filtered();
    $("#bp-count").textContent = `${list.length} of ${builds.length} builds`;
    $("#bp-list").innerHTML = list.map(card).join("")
      || `<div class="empty">${builds.length ? "No builds match." : "No builds yet. Import one by its in-game build ID above."}</div>`;
    $("#bp-compare-bar").hidden = compare.length < 1;
    $("#bp-compare-bar").innerHTML = compare.length === 2
      ? `<span><b>2 builds picked.</b></span> <button class="primary" id="bp-do-compare">Compare A vs B</button> <button id="bp-clear-compare">Clear</button>`
      : `<span>Build A picked. Tick <b>Compare</b> on one more build to see what's different.</span> <button id="bp-clear-compare">Clear</button>`;
  }

  const find = key => builds.find(b => `${b.hero_id}:${b.build_id}` === key);

  function updateBar(key) {
    const u = updates[key];
    return u ? `<div class="bb-bar update"><span class="bb-ic">↻</span><div><b>The author updated this build</b>
      <div class="hint">You saved version ${u.old_version}. The latest is version ${u.version}.</div></div>
      <button class="primary" data-bb-update="${key}">Update</button></div>` : "";
  }

  function showBuild(key) {
    selected = key;
    $$("#bp-list .bp-card").forEach(c => c.classList.toggle("active", c.dataset.key === key));
    $("#bp-detail").innerHTML = updateBar(key) + BuildView.render(find(key), { showHero: true });
    $("#bp-detail").scrollTop = 0;
    // Phone layout puts the build under the list: bring it into view after a tap.
    if (matchMedia("(max-width: 760px)").matches && document.querySelector("#view-builds.active")) {
      $("#bp-detail").scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function showCompare() {
    const [a, b] = compare.map(find);
    const ia = new Set(BuildView.uniqueIds(a)), ib = new Set(BuildView.uniqueIds(b));
    const shared = [...ia].filter(id => ib.has(id)), onlyA = [...ia].filter(id => !ib.has(id)), onlyB = [...ib].filter(id => !ia.has(id));
    const icons = ids => ids.length ? ids.map(id => `<button class="bv-item ${esc(BuildView.item(id).slot || "")}" data-item="${id}">
      <img src="${esc(BuildView.item(id).image || "")}" alt=""><span class="nm">${esc(BuildView.item(id).name || "")}</span></button>`).join("") : `<span class="hint">none</span>`;
    const maxed = x => (x.ability_order || []).filter(s => s.tier === 3).map(s => s.ability);
    const ha = BuildView.heroOf(a), hb = BuildView.heroOf(b);
    const ma = BuildView.slotMix(a), mb = BuildView.slotMix(b);
    const costA = BuildView.soulCost([...ia]), costB = BuildView.soulCost([...ib]);
    const SLOT = { weapon: "gun (weapon)", vitality: "survival (vitality)", spirit: "spirit" };
    const FOCUS = { gun: "Gun", spirit: "Spirit", hybrid: "Hybrid" };
    const tag = k => `<span class="cmp-tag ${k}">${k.toUpperCase()}</span>`;

    // Plain-language takeaways first, so the result reads as an answer, not a data dump.
    const notes = [];
    notes.push(ha.id === hb.id ? `Both are <b>${esc(ha.name)}</b> builds.` : `These are builds for different heroes: <b>${esc(ha.name)}</b> (A) and <b>${esc(hb.name)}</b> (B), so few items will match.`);
    const items = n => `<b>${n}</b> item${n === 1 ? "" : "s"}`;
    notes.push(`They share ${items(shared.length)}. Build A has ${items(onlyA.length)} that B doesn't, and B has ${items(onlyB.length)} that A doesn't.`);
    const slot = Object.keys(SLOT).sort((s, t) => Math.abs(ma[t] - mb[t]) - Math.abs(ma[s] - mb[s]))[0];
    const diff = Math.round((ma[slot] - mb[slot]) * 100);
    notes.push(Math.abs(diff) >= 10
      ? `Build ${diff > 0 ? "A" : "B"} puts more souls into <b>${SLOT[slot]}</b> items (${Math.round(Math.max(ma[slot], mb[slot]) * 100)}% vs ${Math.round(Math.min(ma[slot], mb[slot]) * 100)}%).`
      : `They spend souls in a similar way (gun, survival and spirit within 10% of each other).`);
    if (Math.abs(costA - costB) >= 3000)
      notes.push(`Build ${costA > costB ? "A" : "B"} is <b>${num(Math.abs(costA - costB))}</b> souls more expensive in total, so it takes longer to finish.`);
    const xa = maxed(a), xb = maxed(b);
    if (xa.length && xb.length) notes.push(xa[0] === xb[0]
      ? `Both max <b>${esc(xa[0])}</b> first.`
      : `They level abilities differently: A maxes <b>${esc(xa[0])}</b> first, B maxes <b>${esc(xb[0])}</b> first.`);

    const head = (x, k, h) => `<div class="cmp-col ${k}">
      <div class="cmp-head">${tag(k)}<img src="img/heroes/${esc(h.class_name)}_card.webp" alt="">
        <div><div class="kicker">${esc(h.name)}</div><b>${esc(x.name || "")}</b><div class="bv-by">by ${esc(x.author)}</div></div></div>
      ${BuildView.patchBadge(x)}</div>`;
    const row = (label, va, vb) => `<tr><th>${label}</th><td>${va}</td><td>${vb}</td></tr>`;
    const group = (title, note, ids) => `<div class="cmp-group"><h4>${title} <small>${ids.length}</small></h4>
      <p class="hint">${note}</p><div class="bv-items">${icons(ids)}</div></div>`;

    $("#bp-detail").innerHTML = `<div class="cmp">
      <div class="cmp-top"><h3>Build A vs Build B</h3><button id="bp-close-compare">Close comparison</button></div>
      <div class="cmp-cols">${head(a, "a", ha)}${head(b, "b", hb)}</div>
      <div class="cmp-notes"><h4>What's different</h4><ul>${notes.map(n => `<li>${n}</li>`).join("")}</ul></div>
      <table class="cmp-table">
        <thead><tr><th></th><th>${tag("a")}</th><th>${tag("b")}</th></tr></thead>
        <tbody>
          ${row("Items", ia.size, ib.size)}
          ${row("Total cost", `${num(costA)} souls`, `${num(costB)} souls`)}
          ${row("Focus", FOCUS[BuildView.focus(a)], FOCUS[BuildView.focus(b)])}
          ${row("Where souls go", BuildView.mixBar(a), BuildView.mixBar(b))}
          ${row("Abilities maxed, in order", esc(xa.join(" → ") || "—"), esc(xb.join(" → ") || "—"))}
        </tbody>
      </table>
      ${group(`${tag("a")} Only in Build A`, "Items you'd buy following A that B skips.", onlyA)}
      ${group(`${tag("b")} Only in Build B`, "Items you'd buy following B that A skips.", onlyB)}
      ${group("In both builds", "Items both builds agree on: safe picks either way.", shared)}
    </div>`;
  }

  // Hero filter lists only heroes that have builds.
  function fillHeroes() {
    const heroes = [...new Map(builds.map(b => [b.hero_id, BuildView.heroOf(b)])).values()].sort((a, b) => a.name.localeCompare(b.name));
    $("#bp-hero").innerHTML = `<option value="">All heroes</option>` + heroes.map(h => `<option value="${h.id}">${esc(h.name)}</option>`).join("");
  }

  // A build you imported that also ships with the app shows once.
  function allBuilds() {
    const shipped = DATA.heroes.flatMap(h => h.builds), keys = new Set(shipped.map(b => `${b.hero_id}:${b.build_id}`));
    return [...(DATA.imports || []).filter(b => !keys.has(`${b.hero_id}:${b.build_id}`)), ...shipped];
  }

  // Back on the My builds tab: show the build that was open there.
  function showCurrent() {
    if (selected && find(selected)) { showBuild(selected); return; }
    const first = filtered()[0];
    if (first) showBuild(`${first.hero_id}:${first.build_id}`); else $("#bp-detail").innerHTML = "";
  }

  function init() {
    builds = allBuilds();
    fillHeroes();
    for (const id of ["#bp-search", "#bp-hero", "#bp-focus", "#bp-sort", "#bp-current"]) $(id).addEventListener("input", renderList);
    $("#bp-list").addEventListener("click", e => {
      if (e.target.closest(".bp-cmp")) return;
      const c = e.target.closest(".bp-card");
      if (c) showBuild(c.dataset.key);
    });
    $("#bp-list").addEventListener("change", e => {
      const key = e.target.dataset.cmp;
      if (!key) return;
      compare = e.target.checked ? [...compare.filter(k => k !== key), key].slice(-2) : compare.filter(k => k !== key);
      renderList();
      if (compare.length === 2) showCompare();
    });
    document.addEventListener("click", e => {
      if (e.target.id === "bp-do-compare") showCompare();
      if (e.target.id === "bp-clear-compare") { compare = []; renderList(); if (selected) showBuild(selected); }
      if (e.target.id === "bp-close-compare") { selected ? showBuild(selected) : ($("#bp-detail").innerHTML = ""); }
    });
    $("#bp-import-form").addEventListener("submit", e => { e.preventDefault(); importBuild(); });
    $("#bp-import-picks").addEventListener("click", e => {
      const pick = e.target.closest("[data-hero]");
      if (pick) importBuild(pick.dataset.hero);
    });
    document.addEventListener("click", async e => {
      const rm = e.target.closest(".bv-remove");
      if (!rm) return;
      const [heroId, buildId] = rm.dataset.remove.split(":");
      await api.remove_import(+heroId, +buildId);
      builds = builds.filter(b => !(b.imported && `${b.hero_id}:${b.build_id}` === rm.dataset.remove));
      selected = null;
      renderList();
      const first = filtered()[0];
      if (first) showBuild(`${first.hero_id}:${first.build_id}`); else $("#bp-detail").innerHTML = "";
    });
    renderList();
    initInbox();
    initBrowse();
    const first = filtered()[0];
    if (first) showBuild(`${first.hero_id}:${first.build_id}`);
  }

  // ---------- Browse all: every published build in the game, live ----------
  const bb = { sort: "patch", list: [], next: 0, more: false, author: null, selected: null, loaded: false, ask: 0 };
  const keyOf = b => `${b.hero_id}:${b.build_id}`;
  const savedKeys = () => new Set(builds.filter(b => b.imported).map(keyOf));
  const shortDate = iso => iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
  const FOCUS = { gun: "Gun", spirit: "Spirit", hybrid: "Hybrid" };

  function setTab(tab) {
    $$(".bp-tabs [data-bp-tab]").forEach(t => t.classList.toggle("on", t.dataset.bpTab === tab));
    $("#bp-mine").hidden = tab !== "mine";
    $("#bp-browse").hidden = tab !== "browse";
    if (tab === "mine") { showCurrent(); return; }
    if (!bb.loaded) loadBrowse();
    else if (bb.selected) showBrowse(bb.selected);
  }

  function browseCard(b) {
    const h = BuildView.heroOf(b), key = keyOf(b), saved = savedKeys().has(key);
    const date = shortDate(b.last_updated), old = BuildView.isOutdated(b);
    return `<div class="bp-card bb-card ${bb.selected === key ? "active" : ""} ${old ? "old" : ""}" data-key="${key}" style="--hero:${esc(h?.color || "#e8a23a")}">
      <img class="bp-hero" src="img/heroes/${esc(h?.class_name)}_card.webp" alt="">
      <div class="bp-main">
        <div class="bp-top"><b>${esc(h?.name || "")}</b><span class="bp-date ${old ? "warn" : ""}">${esc(date)}</span></div>
        <div class="bp-name">${esc(b.name || "Untitled")}</div>
        <div class="bp-by">by ${esc(b.author)}</div>
        <div class="bb-chips">${b.favorites != null ? `<span class="bb-fav">★ ${num(b.favorites)}</span>` : ""}
          <span class="bb-focus ${BuildView.focus(b)}">${FOCUS[BuildView.focus(b)]}</span>
          ${saved ? `<span class="bb-saved">In My builds</span>` : ""}</div>
        <div class="bp-keys">${keyItems(b).map(id => `<img src="${esc(BuildView.item(id).image || "")}" title="${esc(BuildView.item(id).name || "")}" alt="">`).join("")}</div>
      </div>
    </div>`;
  }

  function renderBrowse() {
    const hero = $("#bb-hero").selectedOptions[0]?.textContent || "";
    const n = bb.list.length;
    $("#bb-count").innerHTML = n
      ? `Showing <b>${n}</b> ${$("#bb-hero").value ? esc(hero) + " " : ""}build${n === 1 ? "" : "s"}${bb.author ? ` by ${esc(bb.author.name)}` : ""}${bb.more ? ` <span>· scroll down to load more</span>` : ""}` : "";
    $("#bb-author").hidden = !bb.author;
    $("#bb-author").innerHTML = bb.author ? `Builds by <b>${esc(bb.author.name)}</b> <button class="link" id="bb-author-clear">Show everyone's</button>` : "";
    $("#bb-list").innerHTML = bb.list.map(browseCard).join("")
      + (bb.more ? `<div class="bb-more" id="bb-more"></div>` : "")
      || `<div class="empty">No builds found. Try another hero, sort or search.</div>`;
  }

  async function loadBrowse(append = false) {
    const ask = ++bb.ask;
    if (!append) { bb.list = []; bb.next = 0; $("#bb-list").innerHTML = `<div class="st-loading">Loading builds…</div>`; $("#bb-count").textContent = ""; }
    else { bb.loadingMore = true; $("#bb-more")?.replaceWith(Object.assign(document.createElement("div"), { className: "st-loading", textContent: "Loading more…" })); }
    const res = await api.browse_builds($("#bb-hero").value ? +$("#bb-hero").value : null, bb.sort, $("#bb-search").value.trim(),
      $("#bb-english").checked ? "English" : "", bb.next, bb.author?.id || null);
    bb.loadingMore = false;
    if (ask !== bb.ask) return;   // a newer search started meanwhile
    bb.loaded = true;
    if (!res.ok) { $("#bb-list").innerHTML = `<div class="empty">${esc(res.error)}</div>`; return; }
    const seen = new Set(bb.list.map(keyOf));
    bb.list = [...bb.list, ...res.builds.filter(b => !seen.has(keyOf(b)))];
    bb.more = res.more; bb.next = res.next;
    renderBrowse();
    if (!append && bb.list.length && !$("#bp-browse").hidden) showBrowse(keyOf(bb.list[0]));
  }

  function browseBar(b) {
    const key = keyOf(b), saved = savedKeys().has(key);
    return `<div class="bb-bar">
      ${saved ? `<span class="bb-saved big">✓ In My builds</span>` : `<button class="primary" data-bb-save="${key}">Save to My builds</button>`}
      <span class="hint">${b.favorites != null ? `★ ${num(b.favorites)} favorites · ` : ""}from the game's build browser</span>
      ${b.author_id && !bb.author ? `<button class="link" data-bb-author="${b.author_id}" data-name="${esc(b.author)}">More by ${esc(b.author)}</button>` : ""}
    </div>`;
  }

  function showBrowse(key) {
    const b = bb.list.find(x => keyOf(x) === key);
    if (!b) return;
    bb.selected = key;
    $$("#bb-list .bp-card").forEach(c => c.classList.toggle("active", c.dataset.key === key));
    $("#bp-detail").innerHTML = browseBar(b) + BuildView.render(b, { showHero: true });
    $("#bp-detail").scrollTop = 0;
    if (matchMedia("(max-width: 760px)").matches) $("#bp-detail").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // Put a build into My builds (and the list the Match page picks from).
  function addSaved(b) {
    const key = keyOf(b);
    b = { ...b, imported: true };
    DATA.imports = [b, ...(DATA.imports || []).filter(x => keyOf(x) !== key)];
    builds = [b, ...builds.filter(x => keyOf(x) !== key)];
    fillHeroes();
    renderList();
    return b;
  }

  async function saveBrowse(key) {
    const b = bb.list.find(x => keyOf(x) === key);
    const res = await api.save_import({ ...b, source: "Build browser" });
    if (!res.ok) return;
    addSaved(b);
    renderBrowse();
    showBrowse(key);
  }

  async function applyUpdate(key) {
    const [heroId, buildId] = key.split(":");
    const btn = $(`[data-bb-update="${key}"]`);
    if (btn) { btn.disabled = true; btn.textContent = "Updating…"; }
    const res = await api.update_build(+heroId, +buildId);
    if (!res.ok) { if (btn) { btn.disabled = false; btn.textContent = res.error; } return; }
    delete updates[key];
    addSaved(res.build);
    showBuild(key);
  }

  async function checkUpdates() {
    const res = await api.build_updates();
    if (!res.ok) return;
    updates = Object.fromEntries(res.updates.map(u => [`${u.hero_id}:${u.build_id}`, u]));
    if (!res.updates.length) return;
    renderList();
    if (selected && updates[selected] && !$("#bp-mine").hidden && document.querySelector("#view-builds.active")) showBuild(selected);
  }

  function initBrowse() {
    $("#bb-hero").innerHTML = `<option value="">All heroes</option>` + [...DATA.heroes].sort((a, b) => a.name.localeCompare(b.name))
      .map(h => `<option value="${h.id}">${esc(h.name)}</option>`).join("");
    $(".bp-tabs").addEventListener("click", e => { const t = e.target.closest("[data-bp-tab]"); if (t) setTab(t.dataset.bpTab); });
    $("#bb-sort").addEventListener("change", e => { bb.sort = e.target.value; loadBrowse(); });
    $("#bb-hero").addEventListener("change", () => loadBrowse());
    $("#bb-english").addEventListener("change", () => loadBrowse());
    // More builds load on their own near the bottom of the list.
    $("#bb-list").addEventListener("scroll", e => {
      const l = e.target;
      if (bb.more && !bb.loadingMore && l.scrollTop + l.clientHeight > l.scrollHeight - 300) loadBrowse(true);
    });
    let typing;
    $("#bb-search").addEventListener("input", () => { clearTimeout(typing); typing = setTimeout(() => loadBrowse(), 450); });
    $("#bb-list").addEventListener("click", e => {
      const c = e.target.closest(".bp-card");
      if (c) showBrowse(c.dataset.key);
    });
    $("#bb-author").addEventListener("click", e => { if (e.target.id === "bb-author-clear") { bb.author = null; loadBrowse(); } });
    $("#bp-detail").addEventListener("click", e => {
      const save = e.target.closest("[data-bb-save]");
      if (save) { save.disabled = true; saveBrowse(save.dataset.bbSave); return; }
      const upd = e.target.closest("[data-bb-update]");
      if (upd) { applyUpdate(upd.dataset.bbUpdate); return; }
      const by = e.target.closest("[data-bb-author]");
      if (by) { bb.author = { id: +by.dataset.bbAuthor, name: by.dataset.name }; loadBrowse(); }
    });
    checkUpdates();
  }

  // ---------- video inbox: videos you added, waiting for Keep or Discard ----------
  let inbox = [];
  const isVideoLink = s => /(youtube\.com|youtu\.be|tiktok\.com)/i.test(s);
  const PLATFORM = { youtube: "YouTube", tiktok: "TikTok" };

  function inboxCard(v) {
    const builds = v.builds || [];
    const added = v.added ? new Date(v.added).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
    const buildRow = b => {
      const h = BuildView.heroOf(b);
      return `<div class="ib-build" style="--hero:${esc(h?.color || "#e8a23a")}">
        <img src="img/heroes/${esc(h?.class_name)}_card.webp" alt="">
        <div class="ib-bmain"><b>${esc(h?.name || b.hero || "")}</b> <span class="hint">ID ${b.build_id}</span>
          <div class="ib-bname">${esc(b.name || "Untitled build")}</div>
          <div class="bp-keys">${keyItems(b).map(id => `<img src="${esc(BuildView.item(id).image || "")}" title="${esc(BuildView.item(id).name || "")}" alt="">`).join("")}</div></div>
        <div class="ib-actions"><button data-ib-view="${b.hero_id}:${b.build_id}">View</button>
          <button class="primary" data-ib-keep="${b.hero_id}:${b.build_id}">Keep</button></div>
      </div>`;
    };
    return `<div class="ib-card" data-key="${esc(v.key)}">
      <div class="ib-top">
        <button class="ib-thumb ${esc(v.platform)}" data-ib-play title="Watch">
          ${v.thumbnail ? `<img src="${esc(v.thumbnail)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ""}<span>▶</span></button>
        <div class="ib-info"><div class="ib-title">${esc(v.title)}</div>
          <div class="hint">${esc(v.author)}${v.author ? " · " : ""}${PLATFORM[v.platform] || ""} · added ${esc(added)}</div></div>
        <button class="link ib-discard" data-ib-discard title="Remove this video">Discard</button>
      </div>
      ${builds.length ? builds.map(buildRow).join("") : `<div class="ib-none">No build ID in the video's description. If the video shows one, type it here:</div>`}
      <form class="ib-set"><input inputmode="numeric" placeholder="${builds.length ? "Wrong build? Type the right ID" : "Build ID"}" autocomplete="off"><button type="submit">Add ID</button></form>
      <div class="ib-status status"></div><div class="picks ib-picks"></div>
    </div>`;
  }

  function renderInbox() {
    const box = $("#bp-inbox");
    box.hidden = !inbox.length;
    box.innerHTML = inbox.length ? `<div class="ib-head">Videos to review <span class="ib-count">${inbox.length}</span></div>
      <div class="ib-list">${inbox.map(inboxCard).join("")}</div>` : "";
  }

  const inboxEntry = el => inbox.find(v => v.key === el.closest(".ib-card")?.dataset.key);
  const inboxBuild = (v, key) => (v?.builds || []).find(b => `${b.hero_id}:${b.build_id}` === key);

  async function addVideo(link) {
    const status = $("#bp-import-status");
    status.className = "status";
    status.textContent = "Reading the video…";
    const res = await api.inbox_add(link);
    if (!res.ok) { status.className = "status error"; status.textContent = res.error; return; }
    const v = res.entry;
    inbox = [v, ...inbox.filter(x => x.key !== v.key)];
    renderInbox();
    $("#bp-import-id").value = "";
    const t = v.title.length > 50 ? v.title.slice(0, 48).trim() + "…" : v.title;
    status.textContent = v.builds.length
      ? `Found ${v.builds.length === 1 ? "a build" : v.builds.length + " builds"} in “${t}”. It's waiting under Videos to review.`
      : `Added “${t}”, but its description has no build ID. You can type one on its card.`;
    if (v.builds.length) previewInbox(v, v.builds[0]);
  }

  function previewInbox(v, b) {
    selected = null;
    $$(".bp-card").forEach(c => c.classList.remove("active"));
    // Shown as a preview: not saved yet, so no Remove button.
    $("#bp-detail").innerHTML = `<div class="ib-preview">Preview from <b>${esc(v.title)}</b>. Press <b>Keep</b> on its card to add it to your builds.</div>`
      + BuildView.render({ ...b, imported: false }, { showHero: true });
    $("#bp-detail").scrollTop = 0;
  }

  async function setInboxBuild(form, heroId = null) {
    const card = form.closest(".ib-card"), v = inboxEntry(form), status = card.querySelector(".ib-status");
    const id = (form.querySelector("input").value.match(/\d{3,}/) || [])[0];
    card.querySelector(".ib-picks").innerHTML = "";
    if (!id) { status.className = "ib-status status error"; status.textContent = "Type the build ID (numbers only)."; return; }
    status.className = "ib-status status";
    status.textContent = `Looking up build ${id}…`;
    const res = await api.inbox_set_build(v.key, +id, heroId == null ? null : +heroId);
    if (!res.ok) { status.className = "ib-status status error"; status.textContent = res.error; return; }
    if (res.choices) {
      status.textContent = `Build ${id} exists for ${res.choices.length} heroes. Which one?`;
      card.querySelector(".ib-picks").innerHTML = res.choices.map(c =>
        `<button type="button" data-ib-hero="${c.hero_id}" data-ib-id="${id}">${esc(c.hero || "Hero " + c.hero_id)}${c.name ? ` · ${esc(c.name)}` : ""}</button>`).join("");
      return;
    }
    inbox = inbox.map(x => x.key === res.entry.key ? res.entry : x);
    renderInbox();
    previewInbox(res.entry, res.entry.builds[0]);
  }

  function initInbox() {
    const box = $("#bp-inbox");
    box.addEventListener("click", async e => {
      const v = inboxEntry(e.target);
      if (!v) return;
      if (e.target.closest("[data-ib-play]")) { openLink(v.url, v.title); return; }
      const view = e.target.closest("[data-ib-view]");
      if (view) { previewInbox(v, inboxBuild(v, view.dataset.ibView)); return; }
      const pick = e.target.closest("[data-ib-hero]");
      if (pick) {
        const form = pick.closest(".ib-card").querySelector(".ib-set");
        form.querySelector("input").value = pick.dataset.ibId;
        setInboxBuild(form, pick.dataset.ibHero);
        return;
      }
      if (e.target.closest("[data-ib-discard]")) {
        await api.inbox_discard(v.key);
        inbox = inbox.filter(x => x.key !== v.key);
        renderInbox();
        return;
      }
      const keep = e.target.closest("[data-ib-keep]");
      if (keep) {
        const [heroId, buildId] = keep.dataset.ibKeep.split(":");
        const res = await api.inbox_keep(v.key, +heroId, +buildId);
        if (!res.ok) { $("#bp-import-status").className = "status error"; $("#bp-import-status").textContent = res.error; return; }
        inbox = inbox.filter(x => x.key !== v.key);
        renderInbox();
        const b = res.build, key = `${b.hero_id}:${b.build_id}`;
        DATA.imports = [b, ...(DATA.imports || []).filter(x => `${x.hero_id}:${x.build_id}` !== key)];
        builds = [b, ...builds.filter(x => `${x.hero_id}:${x.build_id}` !== key)];
        $("#bp-import-status").className = "status";
        $("#bp-import-status").textContent = `Kept ${b.hero}: ${b.name || "build " + b.build_id}. It's in your builds now.`;
        fillHeroes();
        for (const f of ["#bp-search", "#bp-hero", "#bp-focus"]) $(f).value = "";
        $("#bp-current").checked = false;
        renderList();
        showBuild(key);
      }
    });
    box.addEventListener("submit", e => {
      if (!e.target.matches(".ib-set")) return;
      e.preventDefault();
      setInboxBuild(e.target);
    });
    api.inbox_list().then(res => { inbox = res.items || []; renderInbox(); });
  }

  // Build codes can be pasted with other text around them; keep the number.
  async function importBuild(heroId = null) {
    if (heroId == null && isVideoLink($("#bp-import-id").value)) return addVideo($("#bp-import-id").value.trim());
    const id = ($("#bp-import-id").value.match(/\d{3,}/) || [])[0];
    const status = $("#bp-import-status");
    $("#bp-import-picks").innerHTML = "";
    if (!id) { status.className = "status error"; status.textContent = "Paste a build ID (numbers), or a YouTube or TikTok link."; return; }
    status.className = "status";
    status.textContent = `Looking up build ${id}…`;
    const res = await api.import_build(+id, heroId == null ? null : +heroId);
    if (!res.ok) { status.className = "status error"; status.textContent = res.error; return; }
    if (res.choices) {
      status.textContent = `Build ${id} exists for ${res.choices.length} heroes. Which one?`;
      $("#bp-import-picks").innerHTML = res.choices.map(c =>
        `<button data-hero="${c.hero_id}">${esc(c.hero || "Hero " + c.hero_id)}${c.name ? ` · ${esc(c.name)}` : ""}</button>`).join("");
      return;
    }
    const b = res.build, key = `${b.hero_id}:${b.build_id}`;
    builds = [b, ...builds.filter(x => !(x.imported && `${x.hero_id}:${x.build_id}` === key))];
    status.textContent = `Imported ${b.hero}: ${b.name || "build " + b.build_id}.`;
    fillHeroes();
    for (const f of ["#bp-search", "#bp-hero", "#bp-focus"]) $(f).value = "";
    $("#bp-current").checked = false;
    $("#bp-sort").value = "updated";
    renderList();
    showBuild(key);
  }

  // Open a hero's builds from elsewhere (e.g. the hero page).
  function openHero(heroId) {
    $(".nav[data-view=builds]").click();
    setTab("mine");
    $("#bp-hero").value = String(heroId);
    renderList();
    const first = filtered()[0];
    if (first) showBuild(`${first.hero_id}:${first.build_id}`);
  }

  // Import a build code from elsewhere (e.g. a hero guide's builds) and show it here.
  function importId(id, heroId = null) {
    $(".nav[data-view=builds]").click();
    setTab("mine");
    $("#bp-import-id").value = String(id);
    return importBuild(heroId);
  }

  return { init, openHero, showCurrent, importId };
})();
