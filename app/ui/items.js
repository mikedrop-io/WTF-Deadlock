"use strict";

// Items screen: pick the heroes in your match, mark what you've bought, and get counter-item advice
// for your hero (app/advisor.py). The setup is saved in settings, so the PC and phone share it.
const ItemsPage = (() => {
  const SIZE = { me: 1, allies: 5, enemies: 6 };
  const HINT = {
    me: "Tap the hero you're playing.",
    allies: "Tap your teammates (optional, up to 5).",
    enemies: "Tap the enemy heroes (up to 6). Advice updates as you go.",
  };
  // build: key of the build you're following; fed: {enemy id: souls, 0 if not entered};
  // pasted: a build looked up by ID on this screen and not saved to your builds yet
  let st = { me: [], allies: [], enemies: [], owned: [], phase: "timer", build: "", fed: {}, pasted: null };
  let active = "me", pickerOpen = true, request = 0, lastBracket = null, lastTiers = null, lastRes = null;

  const heroes = () => [...DATA.heroes].sort((a, b) => a.name.localeCompare(b.name));
  const heroById = id => DATA.heroes.find(h => h.id === id);

  function save() {
    api.save_settings({ advisor: st });
  }

  // ---------- teams ----------
  function groupOf(id) {
    return Object.keys(SIZE).find(g => st[g].includes(id));
  }

  // Where the next tapped hero goes: you first, then keep filling the row you're on, then the other team.
  function nextOpenGroup() {
    if (!st.me.length) return "me";
    if (active !== "me" && st[active].length < SIZE[active]) return active;
    return ["allies", "enemies"].find(g => st[g].length < SIZE[g]) || null;
  }

  function tapHero(id) {
    const g = groupOf(id);
    if (g) { st[g] = st[g].filter(x => x !== id); delete st.fed[id]; if (g === "me") active = "me"; }
    else if (active === "me") { if (st.me[0] !== id) st.build = ""; st.me = [id]; autoBuild(); }
    else if (st[active].length < SIZE[active]) st[active].push(id);
    else return;
    if (!g && st[active].length >= SIZE[active]) active = nextOpenGroup() || active;
    save();
    if (!nextOpenGroup()) closeSetup(); else renderTeams();
    refresh();
  }

  function renderTeams() {
    const chip = (id, me = false) => {
      const h = heroById(id);
      return h ? `<button class="ia-hero ${me ? "ia-me" : ""}" data-id="${id}" title="Remove ${esc(h.name)}">
        <img src="${heroArt(h, "card")}" alt=""><span>${me ? "You · " : ""}${esc(h.name)}</span></button>` : "";
    };
    // Your hero leads your team's row, bigger than the rest.
    for (const row of $$("#view-match .ia-team")) {
      const g = row.dataset.group;
      const chips = st[g].map(id => chip(id));
      for (let i = st[g].length; i < SIZE[g]; i++) chips.push(`<span class="ia-empty"></span>`);
      if (g === "allies") chips.unshift(st.me.length ? chip(st.me[0], true)
        : `<button class="ia-empty ia-me ${pickerOpen && active === "me" ? "active" : ""}" data-group="me">You</button>`);
      row.classList.toggle("active", pickerOpen && (g === active || (g === "allies" && active === "me")));
      row.querySelector(".ia-slots").innerHTML = chips.join("");
    }
    $("#ia-picker").hidden = !pickerOpen;
    $("#ia-edit").hidden = pickerOpen;
    $("#ia-pick-hint").textContent = HINT[active];
    $("#ia-grid").innerHTML = heroes().map(h => {
      const g = groupOf(h.id);
      return `<button class="ia-pick ${g ? "in-" + g : ""}" data-id="${h.id}" aria-pressed="${!!g}">
        <img src="${heroArt(h, "card")}" alt="" loading="lazy"><span>${esc(h.name)}</span></button>`;
    }).join("");
    renderBuildPicker();
    renderFed();
    renderBoard();
    renderLineup();
  }

  // The Hero selection button says what it's doing; the line beside the tabs says how fresh the
  // scoreboard is.
  function renderLineup() {
    const waiting = !st.me.length || !st.enemies.length;
    $("#mt-setup").classList.toggle("needs", !liveLogFound && waiting);
    $("#mt-setup-summary").textContent = !waiting ? `${st.allies.length + 1} v ${st.enemies.length}`
      : liveLogFound ? "Waiting for your match…" : "Add heroes";
    const ago = boardAt ? Math.max(0, Math.round(Date.now() / 1000 - boardAt)) : null;
    $("#sb-status").innerHTML = Object.keys(board).length
      ? `<span class="sb-live">● Live</span> updated ${ago < 5 ? "just now" : `${ago}s ago`} · about 30 s behind the game`
      : waiting ? "" : "Stats fill in once the match starts";
  }

  // Fold the setup away once it's done, so the timer and map get the room during the match.
  function closeSetup(always = false) {
    pickerOpen = false;
    if (always || (st.me.length && st.enemies.length)) $("#mt-setup").open = false;
    renderTeams();
  }

  // ---------- find my match: fill every hero from the Deadlock API's live match list ----------
  const AUTO_FIND_S = 60;      // while the game is open and no enemies are picked, look again this often
  let lastFound = null, finding = false;

  function detectMsg(text, ok = false) {
    $("#ia-detect-msg").textContent = text;
    $("#ia-detect-msg").classList.toggle("ok", ok);
  }

  async function findMatch(auto = false) {
    if (finding) return;
    const input = $("#ia-account");
    const typed = input.hidden ? "" : input.value.trim();
    if (auto && !DATA.settings.account_id) return;
    finding = true;
    if (!auto) detectMsg("Looking for your match…");
    const res = await api.live_match(typed || null).finally(() => { finding = false; });
    if (!res.ok) {
      if (res.need_account) { input.hidden = false; input.focus(); }
      if (!auto) detectMsg(res.error);
      return;
    }
    DATA.settings.account_id = typed || DATA.settings.account_id;
    input.hidden = true;
    const m = res.match;
    if (!m) {
      if (!auto) detectMsg(res.game_running === false ? "Deadlock isn't open. Start a match, then try again."
        : liveLogFound ? "Your match isn't in the game log yet. Heroes fill in by themselves once it loads."
        : "Your match isn't listed. Add -condebug to Deadlock's launch options in Steam and heroes fill in by themselves.");
      return;
    }
    if (auto && m.match_id === lastFound) return;
    lastFound = m.match_id;
    fillHeroes(m);
    detectMsg(`Found your match (${st.allies.length + 1} v ${st.enemies.length}). Heroes filled in.`, true);
  }

  // Who's playing each hero in this match (rank, games on the hero, your record with them).
  let scout = {}, scoutKey = "";
  async function loadScout(accounts) {
    const key = JSON.stringify(accounts || {});
    if (!accounts || key === scoutKey || !Object.keys(accounts).length) return;
    scoutKey = key;
    scout = await Stats.lobby(accounts);
    renderBoard();
  }

  function fillHeroes(m) {
    loadScout(m.accounts);
    if (m.me && st.me[0] !== m.me) st.build = "";
    st.me = m.me ? [m.me] : st.me;
    autoBuild();
    st.allies = m.allies.slice(0, SIZE.allies);
    st.enemies = m.enemies.slice(0, SIZE.enemies);
    st.fed = {};
    save();
    closeSetup();
    refresh();
  }

  // ---------- automatic: the game's log names your match; the live broadcast gives every hero ----------
  // Heroes fill in (usually before the match starts), the Match Timer starts at the real 0:00, and
  // everything resets when the match ends. Needs -condebug in Deadlock's launch options.
  const LIVE_POLL_S = 3;
  let liveLogFound = false, liveFilled = null, liveSynced = null, liveSeen = null, liveEnded = null, liveOther = null;
  // The Tab scoreboard from the broadcast, every 30 seconds: {hero_id: {name, level, souls, kills, deaths,
  // assists, health_max, alive, respawn_in, items, abilities}}. Only what the game's own scoreboard shows.
  let board = {}, boardAt = null;
  const shopOnly = ids => (ids || []).filter(id => DATA.items[id]?.type === "upgrade");
  const itemsOf = heroId => shopOnly(board[heroId]?.items);
  const itemIcons = ids => ids.map(id => {
    const it = DATA.items[id] || {};
    return `<img class="${esc(it.slot || "")}" src="${esc(it.image || "")}" alt="" title="${esc(it.name || "")}">`;
  }).join("");
  const soulsK = n => n >= 1000 ? `${Math.round(n / 100) / 10}k` : String(n || 0);
  // An enemy this far above the match's average souls gets a hint on their Fed? button.
  const AHEAD = 1.25;
  // What the advice reads from the scoreboard, for every player (match averages need everyone).
  const liveForAdvice = () => Object.fromEntries(Object.entries(board).map(([id, r]) =>
    [id, { souls: r.souls || 0, damage: r.damage || 0, healing: r.healing || 0, items: shopOnly(r.items) }]));
  let lastLiveSig = "";
  const liveSig = () => st.enemies.map(id => { const r = board[id]; return r ? `${shopOnly(r.items).join(".")}:${Math.round((r.souls || 0) / 500)}` : ""; }).join("|");
  const avgSouls = () => { const v = Object.values(board).map(r => r.souls || 0); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0; };
  const isAhead = id => board[id] && avgSouls() > 0 && board[id].souls >= avgSouls() * AHEAD;

  // A new snapshot: your items replace "Your items" (no more pressing Bought), Fed? souls follow the
  // scoreboard, and the scoreboard panel redraws.
  function applyBoard(next, at) {
    board = next || {};
    boardAt = at;
    let changed = false;
    const mine = itemsOf(st.me[0]);
    if (st.me.length && board[st.me[0]] && mine.join() !== st.owned.join()) { st.owned = mine; renderOwned(); changed = true; }
    for (const id of Object.keys(st.fed)) {
      const souls = board[id]?.souls;
      if (souls && souls !== st.fed[id]) { st.fed[id] = souls; changed = true; }
    }
    if (changed) save();
    // Enemy items, souls, damage and healing steer the advice too, so a new snapshot means new advice.
    const sig = liveSig();
    if (sig !== lastLiveSig) { lastLiveSig = sig; changed = true; }
    renderBoard();
    if (changed) refresh(); else if (lastRes) renderColumns(lastRes);
  }

  // Souls spent on each kind of item: the three bars on the game's scoreboard.
  function slotBars(items) {
    const spent = { weapon: 0, vitality: 0, spirit: 0 };
    for (const id of items) { const it = DATA.items[id]; if (it && it.slot in spent) spent[it.slot] += it.cost || 0; }
    const top = Math.max(1, ...Object.values(spent));
    return `<span class="sb-bars" title="Souls spent: gun ${num(spent.weapon)}, vitality ${num(spent.vitality)}, spirit ${num(spent.spirit)}">
      ${Object.entries(spent).map(([k, v]) => `<span class="${k}"><i style="height:${Math.round(v / top * 100)}%"></i></span>`).join("")}</span>`;
  }

  function abilityPips(abilities, hero) {
    return `<span class="sb-abilities">${(abilities || []).map(a => {
      const info = DATA.items[a.id] || hero?.abilities?.find(x => x.id === a.id) || {};
      return `<span class="sb-ab ${a.unlocked ? "" : "locked"}" title="${esc(info.name || "Ability")}: ${a.unlocked ? `${a.upgrades} of 3 upgrades` : "not unlocked"}">
        ${info.image ? `<img src="${esc(info.image)}" alt="">` : ""}<span class="sb-pips">${[1, 2, 3].map(n => `<i class="${n <= a.upgrades ? "on" : ""}"></i>`).join("")}</span></span>`;
    }).join("")}</span>`;
  }

  // The scoreboard, the main thing on the Match screen: both teams like Tab in game. Before the
  // match it shows the heroes (or open slots); stats fill in from the broadcast every 30 seconds.
  function renderBoard() {
    renderLineup();
    const box = $("#ia-live-items");
    const live = Object.keys(board).length > 0;
    const mine = [...st.me, ...st.allies];
    const dash = `<span class="sb-na">–</span>`;
    const row = (id, team) => {
      const h = heroById(id), r = board[id];
      if (!h) return "";
      const me = id === st.me[0];
      const items = r ? itemsOf(id) : [];
      return `<div class="sb-row ${team} ${me ? "me" : ""} ${r && !r.alive ? "dead" : ""}">
        <span class="sb-portrait"><img class="sb-hero" src="${heroArt(h, "card")}" alt="">
          ${r && !r.alive ? `<b class="sb-respawn" title="Respawns in ${r.respawn_in}s">${r.respawn_in || "†"}</b>` : ""}
          ${r?.level ? `<span class="sb-level" title="Level">${r.level}</span>` : ""}</span>
        <span class="sb-who"><b>${esc(r?.name || h.name)}</b><small>${me ? "You · " : ""}${esc(h.name)}</small>${me ? "" : Stats.lobbyLine(scout[id], id)}</span>
        <span class="sb-souls" title="Souls">${r ? soulsK(r.souls) : dash}</span>
        <span class="sb-kda" title="Kills / deaths / assists">${r ? `${r.kills ?? 0} / ${r.deaths ?? 0} / ${r.assists ?? 0}` : dash}</span>
        <span class="sb-lh" title="Last hits / denies">${r ? `${r.last_hits ?? 0} / ${r.denies ?? 0}` : dash}</span>
        <span class="sb-num" title="Damage to heroes">${r ? soulsK(r.damage || 0) : dash}</span>
        <span class="sb-num" title="Healing">${r ? soulsK(r.healing || 0) : dash}</span>
        <span class="sb-num" title="Objective damage">${r ? soulsK(r.obj_damage || 0) : dash}</span>
        ${r ? abilityPips(r.abilities, h) : `<span class="sb-abilities"></span>`}
        <span class="sb-items">${items.length ? itemIcons(items) : r ? `<span class="hint">no items yet</span>` : ""}</span>
      </div>`;
    };
    const open = (n, team) => Array.from({ length: Math.max(0, n) }, () =>
      `<div class="sb-row ${team} sb-open"><span class="sb-portrait"></span><span class="sb-who"><small>Open slot</small></span></div>`).join("");
    const sum = (ids, k) => ids.reduce((t, id) => t + (board[id]?.[k] || 0), 0);
    const lead = sum(mine, "souls") - sum(st.enemies, "souls");
    const head = (team, label, ids, diff) => `<div class="sb-team ${team}">
        <span>${label}</span>
        ${live ? `<span class="sb-team-stats"><span title="Team kills">${sum(ids, "kills")} kills</span>
          <b title="Team souls">${soulsK(sum(ids, "souls"))}</b>${diff > 0 ? `<span class="sb-lead" title="Souls ahead of the other team">+${soulsK(diff)}</span>` : ""}</span>` : ""}
      </div>`;
    const cols = `<div class="sb-row sb-cols" aria-hidden="true"><span></span><span>Player</span><span>Souls</span><span>K / D / A</span>
      <span>LH / D</span><span title="Damage to heroes">Dmg</span><span>Heal</span><span title="Objective damage">Obj</span><span>Abilities</span><span>Items</span></div>`;
    const empty = !st.me.length && !st.enemies.length;
    box.innerHTML = `${cols}
      ${head("ally", "Your team", mine, lead)}${mine.map(id => row(id, "ally")).join("")}${open(6 - mine.length, "ally")}
      ${head("enemy", "Enemy team", st.enemies, -lead)}${st.enemies.map(id => row(id, "enemy")).join("")}${open(6 - st.enemies.length, "enemy")}
      ${empty ? `<div class="sb-wait"><b>${liveLogFound ? "Waiting for your match…" : "No match yet"}</b>
        <span>${liveLogFound ? "Both teams fill in by themselves while your match loads, and the timer starts at 0:00. Stats follow every 30 seconds."
          : "Add <code>-condebug</code> to Deadlock's launch options so both teams fill in by themselves, or pick them yourself."}</span>
        <button class="primary sb-pick">Pick heroes yourself</button></div>` : ""}`;
  }

  async function pollLive() {
    const res = await api.live_status().catch(() => null);
    if (!res?.ok) return;
    if (liveLogFound !== res.log_found) { liveLogFound = res.log_found; renderLineup(); }
    // With the game's log, heroes fill in by themselves; the live-list lookup is only for setups without it.
    $("#ia-detect").hidden = liveLogFound;
    $("#condebug-tip").hidden = liveLogFound || !!DATA.settings.condebug_tip_dismissed;
    const m = res.match;
    if (!m) return;
    const id = m.match_id;
    const note = text => api.live_note(`${id} ${text}`).catch(() => {});
    // Street Brawl (and other modes): the timer, alerts and heroes are for normal matches, so leave
    // the Match screen alone. The broadcast tells us the mode once it's up.
    if (m.heroes_status === "other_mode") {
      if (liveOther !== id) {
        liveOther = id;
        detectMsg(`${m.mode} match: the Match screen only follows normal matches, so nothing was filled in.`);
        note(`${m.mode}: skipped`);
      }
      return;
    }
    if (m.ended_at) {
      // Only reset for a match we watched while it was on, not an old one read from the log at startup.
      if (liveSeen === id && liveEnded !== id) {
        liveEnded = id; matchEnded(true); note("match ended: reset, heroes kept");
        if (typeof matchesAfterGame === "function") matchesAfterGame(id);
      }
      return;
    }
    if (liveSeen !== id) note(`saw the match (heroes ${m.heroes_status})`);
    liveSeen = id;
    if (m.heroes && liveFilled !== id) {
      liveFilled = lastFound = id;
      try {
        fillHeroes(m.heroes);
        note(`filled heroes: me ${st.me} allies ${st.allies} enemies ${st.enemies}`);
      } catch (err) {
        note(`filling heroes failed: ${err}`);
        throw err;
      }
      detectMsg(`Match found from the game log (${st.allies.length + 1} v ${st.enemies.length}). Heroes filled in.`, true);
    } else if (!m.heroes && liveFilled !== id) {
      const text = {
        pending: "Match found in the game log. Getting heroes from the live broadcast…",
        waiting: "Match found in the game log. Getting heroes from the live broadcast…",
        not_in_match: "Got this match's broadcast, but you aren't in it. Check your friend code.",
        error: "Couldn't get heroes from the live broadcast. Pick them below.",
      }[m.heroes_status];
      if (text && $("#ia-detect-msg").textContent !== text) { detectMsg(text); note(`heroes ${m.heroes_status}`); }
    }
    if (m.scoreboard && m.scoreboard_at !== boardAt) applyBoard(m.scoreboard, m.scoreboard_at);
    // Wait for the broadcast lookup (it also says the game mode) before starting the timer. The start
    // time comes from the log, so the clock is right even if the lookup finishes after 0:00.
    const modeKnown = !["pending", "waiting"].includes(m.heroes_status);
    if (m.started_at && modeKnown && liveSynced !== id) {
      liveSynced = id;
      setClock(Math.max(0, Date.now() / 1000 - m.started_at));
      const msg = $("#t-set-msg");
      msg.className = "set-msg ok";
      msg.textContent = "Timer started from the game: it matches the in-game clock.";
      note(`timer started at ${fmtTime(elapsed())}`);
    }
  }

  // Clear this section only (heroes, build, fed marks); the timer and your items stay.
  function resetHeroes() {
    st = { ...st, me: [], allies: [], enemies: [], build: "", fed: {} };
    lastFound = null;
    active = "me";
    pickerOpen = true;
    $("#mt-setup").open = true;
    save(); renderTeams(); refresh();
    detectMsg("Heroes cleared.");
  }

  // ---------- the build you're following ----------
  const buildKey = b => `${b.kind || "import"}:${b.build_id}`;

  const isSaved = b => (DATA.imports || []).some(x => x.hero_id === b.hero_id && x.build_id === b.build_id);

  function heroBuilds() {
    const h = heroById(st.me[0]);
    if (!h) return [];
    // A build pasted by ID on this screen, until you save it to your builds.
    const pasted = st.pasted?.hero_id === h.id && !isSaved(st.pasted) ? [{ ...st.pasted, kind: "import", pasted: true }] : [];
    return [...pasted, ...(DATA.imports || []).filter(b => b.hero_id === h.id).map(b => ({ ...b, kind: "import" })), ...h.builds];
  }

  // Paste a build ID (in Deadlock: the build's page shows it) to follow that build here.
  async function useBuildId(e) {
    e.preventDefault();
    const raw = $("#ia-build-id-input").value.replace(/\D/g, "");
    const msg = text => { $("#ia-build-msg").textContent = text; };
    if (!raw) return msg("Paste the build's ID number first.");
    if (!st.me.length) return msg("Pick your hero first.");
    msg("Looking up the build…");
    const res = await api.import_build(+raw, st.me[0], false);
    if (!res.ok || !res.build) return msg(res.error || "Couldn't find that build.");
    const b = res.build;
    st.pasted = b;
    st.build = buildKey({ ...b, kind: "import" });
    st.lastBuild = { ...(st.lastBuild || {}), [st.me[0]]: st.build };
    $("#ia-build-id-input").value = "";
    save(); renderBuildPicker(); refresh();
    msg(`Following “${b.name}” by ${b.author}.`);
  }

  async function saveBuild() {
    const b = heroBuilds().find(x => buildKey(x) === st.build && x.pasted);
    if (!b) return;
    const res = await api.save_import(st.pasted);
    if (!res.ok) return;
    DATA.imports = res.imports;
    st.pasted = null;
    save(); renderBuildPicker();
    $("#ia-build-msg").textContent = `Saved “${b.name}” to your builds (Builds page → Imported).`;
  }

  // The game doesn't say which build you picked in it, so: the build you last followed with this
  // hero here, or else your newest imported build for that hero.
  function autoBuild() {
    if (st.build || !st.me.length) return;
    const list = heroBuilds(), last = st.lastBuild?.[st.me[0]];
    if (last === "") return;   // you chose "None" for this hero
    const pick = list.find(b => buildKey(b) === last) || list.find(b => b.kind === "import");
    if (pick) st.build = buildKey(pick);
  }

  function buildItemIds() {
    const b = heroBuilds().find(b => buildKey(b) === st.build);
    return b ? [...new Set(b.sections.flatMap(s => s.items.map(i => i.id)))] : [];
  }

  function renderBuildPicker() {
    const KIND = { pro: "Pro", deathy: "Recommended", import: "Imported" };
    const list = heroBuilds();
    $("#ia-build").innerHTML = `<option value="">${st.me.length ? "None (not following a build)" : "Pick your hero first"}</option>`
      + list.map(b => `<option value="${esc(buildKey(b))}" ${buildKey(b) === st.build ? "selected" : ""}>
          ${b.pasted ? "Pasted (not saved)" : esc(KIND[b.kind] || "")} · ${esc(b.name)}</option>`).join("");
    $("#ia-build").disabled = !list.length;
    $("#ia-build-save").hidden = !list.some(b => b.pasted && buildKey(b) === st.build);
  }

  // ---------- fed enemies: marked in each enemy's column ----------
  function renderFed() {
    if (lastRes) renderColumns(lastRes);
  }


  // ---------- game time: always the Match Timer (it starts by itself with the match) ----------
  function minute() {
    const t = elapsed();
    return t > 0 ? t / 60 : null;
  }

  function bracket(m) {
    return m == null ? "any" : m < 8 ? 0 : m < 16 ? 1 : m < 25 ? 2 : 3;
  }

  // The tiers still follow the timer (the server picks them); the panel just doesn't spell it out.
  function renderPhase(tiers = lastTiers) { lastTiers = tiers; }

  // Your items still come from the scoreboard (they steer the advice), but aren't listed: you see them in game.
  function renderOwned() {}

  // ---------- advice: one column per enemy with the items that answer them ----------
  async function refresh() {
    const status = $("#ia-status"), out = $("#ia-results");
    lastBracket = bracket(minute());
    renderPhase(null);
    if (!st.me.length || !st.enemies.length) {
      lastRes = null;
      $("#ia-columns").innerHTML = "";
      out.innerHTML = `<div class="ia-start"><p>Suggestions show up here once your match starts.</p></div>`;
      status.textContent = "";
      return;
    }
    const mine = ++request;
    if (!lastRes) status.textContent = "Checking item stats for this matchup…";
    const res = await api.item_advice(st.me[0], st.enemies, st.owned, minute(), buildItemIds(), st.fed, liveForAdvice());
    if (mine !== request) return;   // a newer request is on its way
    if (!res.ok) { status.textContent = res.error; return; }
    lastRes = res;
    status.textContent = "";
    status.title = `For ${res.hero}, from ${num(res.games)} games and ranked matches in the last ${res.data_days} days${res.live ? ", plus what each enemy has bought and done this match" : ""}.`;
    renderPhase(res.tiers);
    renderColumns(res);
    // Below the columns: only what's about the items you already have.
    out.innerHTML = [
      section("Upgrade what you have", "", res.upgrades),
      res.sell ? section("Consider selling", "Does the least against this team of what you own.", [res.sell], true) : "",
    ].join("");
  }

  // Fed enemies first: why they're dangerous, what to look for in an item, what to buy, how to play them.
  const WHY_LONG = { "Spirit resist": "cuts their ability damage", "Bullet resist": "cuts their gun damage",
    "Melee resist": "cuts their melee damage", "Anti-heal": "stops their healing", "Stun & slow resist": "shortens their stuns and slows" };
  function whyLong(x, name, hero) {
    const m = /^\+([\d.]+)% wins vs them$/.exec(x.why || "");
    if (m) return `${hero} players win ${m[1]}% more often against ${name} with it`;
    return WHY_LONG[x.why] ? `${x.why}: ${WHY_LONG[x.why]}` : x.why;
  }
  function renderFocus(res) {
    const list = (res.focus || []).filter(f => f.id in st.fed);
    $("#ia-focus").innerHTML = list.map(f => {
      const h = heroById(f.id), b = board[f.id], avg = avgSouls();
      const ahead = b && avg ? ` · ${soulsK(b.souls)} souls, ${(b.souls / avg).toFixed(1)}× the match average` : "";
      return `<div class="ia-focus-card">
        <div class="ia-focus-head">
          ${h ? `<img src="${heroArt(h, "card")}" alt="">` : ""}
          <div><b>Stop ${esc(f.name)}</b><span class="hint">Marked as fed${ahead}</span></div>
          <button class="ia-fed-toggle" data-id="${f.id}" aria-pressed="true" title="Stop focusing on ${esc(f.name)}">Undo</button>
        </div>
        <div class="ia-focus-label">What to look for in an item</div>
        <ul class="ia-focus-consider">${f.consider.map(c => `<li>${esc(c.text)}${c.covered ? ` <span class="ia-ok">✓ You already have enough${c.have.length ? ` (${esc(c.have.join(", "))})` : ""}</span>`
          : c.have.length ? ` <span class="hint">You have ${esc(c.have.join(", "))}; more helps.</span>` : ""}</li>`).join("")}</ul>
        <div class="ia-focus-label">Buy first</div>
        ${f.items.length ? `<div class="ia-focus-items">${f.items.map(x => `<div class="ia-focus-item ${esc(x.slot || "")}">
          ${x.image ? `<img src="${esc(x.image)}" alt="">` : ""}
          <div><b>${esc(x.name)}</b><small>${esc(whyLong(x, f.name, res.hero))}</small>
          <small class="ia-focus-cost">Tier ${x.tier} · ${num(x.cost)} souls${x.in_build ? " · in your build" : ""}</small></div></div>`).join("")}</div>`
          : `<p class="hint">Nothing new to buy for this game time: your items already answer them.</p>`}
        <div class="ia-focus-label">How to play them</div>
        <ul class="ia-focus-tips">${f.tips.map(t => `<li>${esc(t)}</li>`).join("")}</ul>
      </div>`;
    }).join("");
  }

  function renderColumns(res) {
    renderFocus(res);
    const typing = document.activeElement?.closest?.("#ia-columns .ia-souls");   // keep the souls box focused
    const keep = typing && { id: typing.dataset.id, value: typing.value };
    $("#ia-columns").innerHTML = (res.per_enemy || []).map(c => {
      const h = heroById(c.id), fed = c.id in st.fed;
      // One block per enemy: who they are and what hurts you, then their counter items as easy-to-read rows.
      return `<div class="ia-col ${fed ? "fed" : ""}">
        <div class="ia-col-head">
          ${h ? `<img src="${heroArt(h, "card")}" alt="">` : ""}
          <div><b>${esc(c.name)}</b><span class="ia-col-threat" title="What this enemy hurts you with">${esc(c.threat.join(" · "))}</span></div>
          <button class="ia-fed-toggle ${!fed && isAhead(c.id) ? "ahead" : ""}" data-id="${c.id}" aria-pressed="${fed}"
            title="${fed ? "Marked as fed: what to buy against them is shown above. Press again to undo." : "Far ahead of everyone? Press to see what to buy to stop them, and why."}${board[c.id] ? ` (${soulsK(board[c.id].souls)} souls${isAhead(c.id) ? ", well ahead of the match average" : ""})` : ""}">${fed ? "Fed 🔥" : isAhead(c.id) ? "Fed? ↑" : "Fed?"}</button>
        </div>
        ${c.items.length ? `<div class="ia-col-items">${c.items.map(x => `<div class="ia-col-item ${esc(x.slot || "")}" title="${esc(x.name)}: ${esc(x.why)} · tier ${x.tier}, ${num(x.cost)} souls">
            ${x.image ? `<img src="${esc(x.image)}" alt="">` : ""}<b>${esc(x.name)}</b><small>${esc(x.why)}</small>
          </div>`).join("")}</div>` : `<p class="hint">Nothing new to buy against them right now.</p>`}
      </div>`;
    }).join("");
    const box = keep && $(`#ia-columns .ia-souls[data-id="${keep.id}"]`);
    if (box) { box.value = keep.value; box.focus(); }
  }

  function section(title, note, list, isSell = false) {
    if (!list?.length) return "";
    return `<div class="ia-section"><h3>${title}</h3>${note ? `<p class="hint">${note}</p>` : ""}
      <div class="ia-cards">${list.map(x => card(x, isSell)).join("")}</div></div>`;
  }

  function card(x, isSell) {
    const action = "";
    return `<div class="ia-card ${esc(x.slot || "")}">
      <div class="ia-card-head">${x.image ? `<img src="${esc(x.image)}" alt="">` : ""}
        <div><b>${esc(x.name)}</b>${x.in_build && !isSell ? `<span class="ia-inbuild">In your build</span>` : ""}<div class="ia-meta">${esc(x.slot || "")} · tier ${x.tier} · ${num(x.cost)} souls${x.from ? ` · upgrades ${esc(x.from)}` : ""}</div></div>
        ${action}</div>
      <ul>${x.reasons.map(r => `<li>${esc(r)}</li>`).join("")}</ul></div>`;
  }

  // ---------- Scoreboard / Map ----------
  function showTab(tab) {
    tab = tab === "map" ? "map" : "board";
    for (const b of $$(".mt-tabs button")) b.classList.toggle("active", b.dataset.tab === tab);
    $("#mt-board").hidden = tab !== "board";
    $("#view-match .mt-map").hidden = tab !== "map";
    $("#view-match").dataset.tab = tab;
    try { localStorage.setItem("dt-match-tab", tab); } catch {}
  }

  // ---------- setup ----------
  function bind() {
    const view = $("#view-match");
    $("#condebug-copy").addEventListener("click", e => {
      const btn = e.currentTarget, done = () => { btn.textContent = "Copied"; setTimeout(() => btn.textContent = "Copy -condebug", 1500); };
      const fallback = () => {
        const ta = Object.assign(document.createElement("textarea"), { value: "-condebug" });
        document.body.append(ta); ta.select(); document.execCommand("copy"); ta.remove(); done();
      };
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText("-condebug").then(done, fallback); else fallback();
    });
    $("#condebug-dismiss").addEventListener("click", () => {
      DATA.settings.condebug_tip_dismissed = true;
      api.save_settings({ condebug_tip_dismissed: true });
      $("#condebug-tip").hidden = true;
    });
    // The heroes and build panel drops down over the screen: a click elsewhere or Escape folds it away.
    document.addEventListener("click", e => {
      if ($("#mt-setup").open && !e.target.closest("#mt-setup, .item-pop") && document.contains(e.target)) closeSetup(true);
    });
    document.addEventListener("keydown", e => { if (e.key === "Escape" && $("#mt-setup").open) closeSetup(true); });
    $("#mt-settings-open").addEventListener("click", () => $("#mt-settings").hidden = !$("#mt-settings").hidden);
    $("#mt-settings-close").addEventListener("click", () => $("#mt-settings").hidden = true);
    view.addEventListener("click", e => {
      if (e.target.closest(".sb-pick")) {
        e.stopPropagation();
        pickerOpen = true; active = nextOpenGroup() || "enemies"; $("#mt-setup").open = true;
        return renderTeams();
      }
      const tab = e.target.closest(".mt-tabs button");
      if (tab) return showTab(tab.dataset.tab);
      const pick = e.target.closest(".ia-pick");
      if (pick) return tapHero(+pick.dataset.id);
      const chip = e.target.closest(".ia-hero");
      if (chip) return tapHero(+chip.dataset.id);
      const team = e.target.closest(".ia-team");
      if (team) {
        // Tapping your team's row picks teammates once your own hero is set; the "You" slot picks yours.
        active = e.target.closest(".ia-me") || (team.dataset.group === "allies" && !st.me.length) ? "me" : team.dataset.group;
        pickerOpen = true;
        return renderTeams();
      }
      const fed = e.target.closest(".ia-fed-toggle");
      if (fed) {
        const id = +fed.dataset.id;
        if (id in st.fed) delete st.fed[id]; else st.fed[id] = board[id]?.souls || 0;   // souls from the scoreboard
        save(); renderFed(); refresh();
      }
    });
    view.addEventListener("change", e => {
      if (e.target.id === "ia-build") {
        st.build = e.target.value;
        if (st.me.length) st.lastBuild = { ...(st.lastBuild || {}), [st.me[0]]: st.build };
        save(); renderBuildPicker(); return refresh();
      }
    });
    $("#ia-edit").addEventListener("click", () => { pickerOpen = true; active = nextOpenGroup() || "enemies"; renderTeams(); });
    $("#ia-done").addEventListener("click", closeSetup);
    $("#ia-detect").addEventListener("click", () => findMatch());
    $("#ia-reset").addEventListener("click", resetHeroes);
    $("#ia-build-id").addEventListener("submit", useBuildId);
    $("#ia-build-save").addEventListener("click", saveBuild);
    $("#ia-account").addEventListener("keydown", e => { if (e.key === "Enter") findMatch(); });
    setInterval(() => { if (!st.enemies.length && !liveLogFound) findMatch(true); }, AUTO_FIND_S * 1000);
    pollLive();
    setInterval(pollLive, LIVE_POLL_S * 1000);
    setInterval(() => { if (boardAt) renderLineup(); }, 5000);   // keeps "updated 12s ago" current
    // "Match ended" (Items and Match Timer screens): tap twice to reset the timer and this match.
    document.addEventListener("click", e => {
      const btn = e.target.closest(".match-ended");
      if (!btn) return;
      if (!btn.classList.contains("confirm")) {
        $$(".match-ended").forEach(b => { b.classList.add("confirm"); b.textContent = "Tap again to reset"; });
        clearTimeout(bind.confirmTimer);
        bind.confirmTimer = setTimeout(unconfirm, 4000);
        return;
      }
      unconfirm();
      matchEnded();
    });
    function unconfirm() {
      $$(".match-ended").forEach(b => { b.classList.remove("confirm"); b.textContent = "Match ended"; });
    }
    // Following the Match Timer: refresh when the game moves into the next shop-tier bracket.
    setInterval(() => {
      if (st.me.length && st.enemies.length && bracket(minute()) !== lastBracket) refresh();
      else renderPhase();
    }, 5000);
  }

  // Reset everything for the next match: the Match Timer (camps, Mid Boss, alerts) and this screen,
  // every hero included. When the game's log ends the match (keepHeroes), the lobby stays on screen
  // instead: the next match fills in its own heroes.
  function matchEnded(keepHeroes = false) {
    $("#t-reset").click();
    st = { ...st, owned: [], fed: {}, phase: "timer", ...(keepHeroes ? {} : { me: [], allies: [], enemies: [], build: "" }) };
    board = {};
    if (!keepHeroes) { scout = {}; scoutKey = ""; }
    renderBoard();
    if (!keepHeroes) {
      active = "me";
      pickerOpen = true;
    }
    save(); renderTeams(); renderOwned(); refresh();
    const msg = $("#t-set-msg");
    msg.className = "set-msg ok";
    msg.textContent = keepHeroes ? "Match over: timer, camps and items reset. The heroes stay until your next match fills in."
      : "Match ended: timer, camps and match setup reset.";
  }

  function init() {
    const saved = DATA.settings.advisor;
    if (saved) st = { ...st, ...saved };
    active = nextOpenGroup() || "enemies";
    pickerOpen = !st.me.length || !st.enemies.length;
    $("#mt-setup").open = false;
    let tab = "board";
    try { tab = localStorage.getItem("dt-match-tab") || tab; } catch {}
    showTab(tab);
    bind();
    renderTeams();
    renderOwned();
    refresh();
  }

  return { init, state: () => st, refresh, matchEnded };
})();
