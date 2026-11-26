"use strict";
// Extra numbers from the Deadlock API (app/stats.py): "You, at a glance" on Match History, the
// Stats section on each hero page, the Meta page, and the lobby lines on the Match scoreboard.

const Stats = (() => {
  const pct = (v, d = 1) => v == null ? "–" : (v * 100).toFixed(d) + "%";
  const rate = (w, g) => g ? w / g : null;
  const wrClass = v => v == null ? "" : v >= .55 ? "good" : v <= .45 ? "bad" : "";
  const hero = id => DATA.heroes.find(h => h.id === +id);
  const heroIcon = (id, cls = "") => { const h = hero(id); return h ? `<img class="st-hero ${cls}" src="${esc(h.images.icon_hero_card_webp)}" alt="" title="${esc(h.name)}">` : ""; };
  const heroName = id => hero(id)?.name || `Hero ${id}`;
  const itemIcon = id => { const it = DATA.items[id] || {}; return `<img class="st-item ${esc(it.slot || "")}" src="${esc(it.image || "")}" alt="" title="${esc(it.name || "Item")}">`; };
  const kda = (k, d, a, n = 1) => `${(k / n).toFixed(1)} / ${(d / n).toFixed(1)} / ${(a / n).toFixed(1)}`;
  const ago = t => {
    if (!t) return "";
    const s = Date.now() / 1000 - t;
    return s < 3600 ? `${Math.max(1, Math.round(s / 60))}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`;
  };
  const rankBadge = (r, big = false) => r ? `<span class="st-rank ${big ? "big" : ""}" style="--rank:${esc(r.color || "#999")}" title="${esc(r.name)} ${r.sub}">
    ${r.image ? `<img src="${esc(r.image)}" alt="">` : ""}<b>${esc(r.name)} ${r.sub}</b></span>` : `<span class="st-rank none">Unranked</span>`;
  const loading = text => `<div class="st-loading">${esc(text)}</div>`;
  const bar = (v, cls = "") => `<span class="st-bar ${cls}"><i style="width:${Math.max(2, Math.min(100, (v || 0) * 100)).toFixed(1)}%"></i></span>`;

  // ---------- Match History: you, at a glance ----------
  let profileFor = null;
  async function profile(force = false) {
    const box = $("#profile-box");
    const id = DATA.settings.account_id || DATA.steam_account;
    if (!box || !id || (!force && profileFor === id)) return;
    profileFor = id;
    box.innerHTML = loading("Loading your rank and stats…");
    const res = await api.player_profile(id).catch(() => null);
    if (!res?.ok) { box.innerHTML = `<div class="status error">${esc(res?.error || "Couldn't load your stats.")}</div>`; return; }
    box.innerHTML = renderProfile(res);
    $$("[data-st-hero]", box).forEach(el => el.addEventListener("click", () => openHero(+el.dataset.stHero)));
    const mates = res.mates.slice(0, 6).map(m => m.account_id);
    if (mates.length) feed(mates);
  }

  function openHero(id) {
    $('.nav[data-view="heroes"]').click();
    showHero(id);
  }

  function renderProfile(p) {
    const r = p.rank, l = p.last30;
    const streak = p.streak ? `<span class="${p.streak > 0 ? "good" : "bad"}">${Math.abs(p.streak)} ${p.streak > 0 ? "win" : "loss"}${Math.abs(p.streak) > 1 ? (p.streak > 0 ? "s" : "es") : ""} in a row</span>` : "";
    const top = r?.ahead_percent != null ? `Ahead of ${r.ahead_percent > 99 ? r.ahead_percent.toFixed(1) : Math.round(r.ahead_percent)}% of players` : "";
    const spread = (p.spread || []).length ? (() => {
      const max = Math.max(...p.spread.map(s => s.share));
      return `<div class="st-spread" title="How many players hold each rank">${p.spread.map(s =>
        `<i class="${r && s.badge === r.badge ? "me" : ""}" style="height:${(s.share / max * 100).toFixed(1)}%;--rank:${esc(s.color || "#666")}" title="${esc(s.name)} ${s.badge % 10}: ${pct(s.share)} of players"></i>`).join("")}</div>`;
    })() : "";
    const heroes = p.heroes.slice(0, 10);
    const heroMax = Math.max(1, ...heroes.map(h => h.games));
    return `
      <div class="st-glance">
        <div class="panel st-card st-rankcard">
          <span class="kicker">Your rank</span>
          ${rankBadge(r, true)}
          <div class="st-sub">${[top, p.region, streak].filter(Boolean).join(" · ")}</div>
          ${r?.change != null ? `<div class="st-sub">Last match: <span class="${r.change >= 0 ? "good" : "bad"}">${r.change >= 0 ? "+" : ""}${num(r.change)} rank points</span></div>` : ""}
          ${spread}
        </div>
        <div class="panel st-card">
          <span class="kicker">Last 30 days</span>
          ${l ? `<div class="st-big">${l.games ? pct(rate(l.wins, l.games), 0) : "–"}<small>win rate</small></div>
          <div class="st-grid">
            <div><b>${num(l.games)}</b><span>games (${l.wins} won)</span></div>
            <div><b>${l.kills} / ${l.deaths} / ${l.assists}</b><span>average K / D / A</span></div>
            <div><b>${num(l.souls)}</b><span>average souls</span></div>
            <div><b>${l.hours}h</b><span>played, ${l.minutes} min a game</span></div>
          </div>` : `<p class="hint">No matches on record yet.</p>`}
          ${p.total_games ? `<div class="st-sub">${num(p.total_games)} matches on record in all.</div>` : ""}
        </div>
      </div>
      <div class="st-cols">
        <div class="panel st-card">
          <span class="kicker">Your heroes</span>
          ${heroes.length ? `<div class="st-table st-heroes-table">
            <div class="st-tr st-th"><span></span><span>Hero</span><span>Games</span><span>Win</span><span>K / D / A</span><span>Souls/min</span></div>
            ${heroes.map(h => { const w = rate(h.wins, h.games); return `<div class="st-tr st-click" data-st-hero="${h.hero_id}">
              ${heroIcon(h.hero_id)}<span>${esc(heroName(h.hero_id))}</span>
              <span class="st-gamesbar">${bar(h.games / heroMax, "dim")}${h.games}</span>
              <span class="${wrClass(w)}">${pct(w, 0)}</span>
              <span>${kda(h.kills, h.deaths, h.assists, h.games)}</span>
              <span>${h.souls_min ? num(Math.round(h.souls_min)) : "–"}</span></div>`; }).join("")}
          </div>` : `<p class="hint">No hero stats yet.</p>`}
        </div>
        <div class="st-stack">
          <div class="panel st-card">
            <span class="kicker">Best with</span>
            ${people(p.mates.slice().sort((a, b) => rate(b.wins, b.games) - rate(a.wins, a.games)).slice(0, 6), m => ({ w: rate(m.wins, m.games), text: `${m.wins}–${m.games - m.wins} together` }), "No regular teammates yet (3+ games together).")}
          </div>
          <div class="panel st-card">
            <span class="kicker">Rivals</span>
            ${people(p.enemies.slice(0, 6), e => { const mine = e.games - e.wins; return { w: rate(mine, e.games), text: `you're ${mine}–${e.wins} against them` }; }, "No repeat opponents yet (3+ games against).")}
          </div>
        </div>
      </div>
      <div class="panel st-card st-feedcard" id="st-feed" hidden></div>`;
  }

  function people(list, line, empty) {
    if (!list.length) return `<p class="hint">${esc(empty)}</p>`;
    return `<div class="st-people">${list.map(m => { const { w, text } = line(m); return `<div class="st-person">
      ${m.avatar ? `<img src="${esc(m.avatar)}" alt="">` : `<span class="st-noav"></span>`}
      <span><b>${esc(m.name || "Player " + m.account_id)}</b><small>${esc(text)}</small></span>
      <span class="st-wr ${wrClass(w)}">${pct(w, 0)}</span></div>`; }).join("")}</div>`;
  }

  async function feed(ids) {
    const res = await api.friends_feed(ids).catch(() => null);
    const box = $("#st-feed");
    if (!box || !res?.ok || !res.matches.length) return;
    box.hidden = false;
    box.innerHTML = `<span class="kicker">Your teammates' latest matches</span>
      <div class="st-feed">${res.matches.map(m => `<div class="st-feedrow">
        ${heroIcon(m.hero_id)}<span><b>${esc(m.name || "Player")}</b><small>${esc(heroName(m.hero_id))} · ${ago(m.start_time)}</small></span>
        <span class="res ${m.won ? "win" : "loss"}">${m.won ? "WIN" : "LOSS"}</span>
        <span>${m.kills} / ${m.deaths} / ${m.assists}</span><span class="hint">${num(m.souls)} souls · ${fmtTime(m.duration_s)}</span></div>`).join("")}</div>`;
  }

  // ---------- Hero page: Stats section ----------
  async function heroSection(h) {
    const box = $("#hero-numbers");
    if (!box) return;
    box.innerHTML = loading(`Loading ${h.name}'s stats from the last two weeks…`);
    const res = await api.hero_numbers(h.id).catch(() => null);
    if (currentHero !== h.id || !$("#hero-numbers")) return;
    if (!res?.ok) { box.innerHTML = `<div class="status error">${esc(res?.error || "Couldn't load stats.")}</div>`; return; }
    box.innerHTML = renderHero(h, res);
    $$("[data-st-hero]", box).forEach(el => el.addEventListener("click", () => showHero(+el.dataset.stHero)));
  }

  function heroList(list, empty = "Not enough games yet.") {
    if (!list?.length) return `<p class="hint">${empty}</p>`;
    return `<div class="st-mini">${list.map(r => `<div class="st-mrow st-click" data-st-hero="${r.hero_id}">${heroIcon(r.hero_id)}
      <span>${esc(heroName(r.hero_id))}<small>${num(r.games)} games</small></span><b class="${wrClass(r.win_rate)}">${pct(r.win_rate)}</b></div>`).join("")}</div>`;
  }

  function renderHero(h, s) {
    const o = s.overview, rk = s.ranks || {}, n = s.hero_count || 0;
    const stat = (v, label, place) => `<div class="stat"><b>${v}</b><span>${label}${place ? ` · #${place} of ${n}` : ""}</span></div>`;
    const ability = id => h.abilities.find(a => a.id === id) || DATA.items[id] || {};
    return `
      ${o ? `<div class="stat-row">
        ${stat(pct(o.win_rate), "Win rate", rk.win_rate)}
        ${stat(pct(o.pick_rate), "Pick rate", rk.pick_rate)}
        ${stat(pct(o.ban_rate), "Ban rate", rk.ban_rate)}
        ${stat(kda(o.kills, o.deaths, o.assists), "Average K / D / A")}
        ${stat(num(Math.round(o.souls)), "Average souls")}
        ${stat(num(Math.round(o.damage)), "Hero damage")}
        ${stat(pct(o.accuracy, 0), "Accuracy")}
        ${o.swapped_away != null ? stat(pct(o.swapped_away, 0), "Swapped away in draft") : ""}
      </div>` : ""}
      <div class="st-hgrid">
        <div class="panel st-card"><span class="kicker">Best partners</span>${heroList(s.partners?.best)}</div>
        <div class="panel st-card"><span class="kicker">Worst partners</span>${heroList(s.partners?.worst)}</div>
        <div class="panel st-card"><span class="kicker">Hardest matchups</span>${heroList(s.matchups?.hardest)}</div>
        <div class="panel st-card"><span class="kicker">Easiest matchups</span>${heroList(s.matchups?.easiest)}</div>
      </div>
      <div class="st-hgrid two">
        <div class="panel st-card"><span class="kicker">Which ability to max first</span>
          ${s.max_first?.length ? `<div class="st-mini">${s.max_first.filter(r => r.share >= .01).map(r => { const a = ability(r.ability_id); return `<div class="st-mrow">
            ${a.image ? `<img class="st-item" src="${esc(a.image)}" alt="">` : ""}<span>${esc(a.name || "Ability")}<small>${pct(r.share, 0)} of players</small></span>
            ${bar(r.share)}<b class="${wrClass(r.win_rate)}">${pct(r.win_rate)}</b></div>`; }).join("")}</div>` : `<p class="hint">No data yet.</p>`}
        </div>
        <div class="panel st-card"><span class="kicker">Item pairs that win</span>
          ${s.item_pairs?.length ? `<div class="st-mini">${s.item_pairs.map(r => `<div class="st-mrow">
            <span class="st-pair">${r.item_ids.map(itemIcon).join("<i>+</i>")}</span>
            <span>${r.item_ids.map(i => esc(DATA.items[i]?.name || "?")).join(" + ")}<small>${num(r.games)} games</small></span>
            <b class="${wrClass(r.win_rate)}">${pct(r.win_rate)}</b></div>`).join("")}</div>` : `<p class="hint">No data yet.</p>`}
        </div>
      </div>
      ${s.buy_order?.length ? `<div class="panel st-card"><span class="kicker">Usual buy order</span>
        <p class="hint">The item most players buy at each step, with the souls they had when they bought it.</p>
        <div class="st-order">${s.buy_order.map(r => `<div class="st-step">${itemIcon(r.item_id)}
          <b>${esc(DATA.items[r.item_id]?.name || "?")}</b><small>${num(r.souls_at_buy)} souls · ${pct(r.win_rate, 0)} win</small></div>`).join("<span class='st-arrow'>›</span>")}</div></div>` : ""}
      ${s.top_players?.length ? `<div class="panel st-card"><span class="kicker">Most wins on ${esc(h.name)} (last 30 days)</span>
        <div class="st-mini">${s.top_players.map((p, i) => `<div class="st-mrow"><span class="st-num">${i + 1}</span>
          <span>${esc(p.name || "Player " + p.account_id)}<small>${num(p.games)} games</small></span>
          <b>${num(p.wins)} wins</b></div>`).join("")}</div></div>` : ""}
      <p class="hint">From all ranked and unranked matches in the last two weeks. Updated twice a day.</p>`;
  }

  // ---------- Meta page ----------
  let metaData = null, metaSort = "tier", lbRegion = "NAmerica", lbHero = "";
  const REGIONS = { NAmerica: "North America", Europe: "Europe", Asia: "Asia", SAmerica: "South America", Oceania: "Oceania" };

  function initMeta() {
    $('.nav[data-view="meta"]')?.addEventListener("click", () => { if (!metaData) loadMeta(); });
    $("#lb-region").innerHTML = Object.entries(REGIONS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("");
    $("#lb-hero").innerHTML = `<option value="">All heroes</option>` + [...DATA.heroes].sort((a, b) => a.name.localeCompare(b.name))
      .map(h => `<option value="${h.id}">${esc(h.name)}</option>`).join("");
    $("#lb-region").addEventListener("change", e => { lbRegion = e.target.value; loadBoard(); });
    $("#lb-hero").addEventListener("change", e => { lbHero = e.target.value; loadBoard(); });
    $("#meta-sort").addEventListener("change", e => { metaSort = e.target.value; renderTiers(); });
  }

  async function loadMeta() {
    $("#meta-tiers").innerHTML = loading("Loading the meta…");
    const res = await api.meta_stats().catch(() => null);
    if (!res?.ok) { $("#meta-tiers").innerHTML = `<div class="status error">${esc(res?.error || "Couldn't load the meta.")}</div>`; metaData = null; return; }
    metaData = res;
    renderTiers();
    renderGame();
    loadBoard();
  }

  // A tier from win rate, with pick and ban rates as a smaller nudge: popular, banned heroes are strong.
  function score(r) { return (r.win_rate - .5) * 100 + (r.pick_rate - .3) * 8 + (r.ban_rate || 0) * 20; }
  function renderTiers() {
    if (!metaData) return;
    const rows = metaData.heroes.filter(r => hero(r.hero_id)).map(r => ({ ...r, score: score(r) }));
    const sorted = [...rows].sort((a, b) => metaSort === "tier" ? b.score - a.score : (b[metaSort] ?? 0) - (a[metaSort] ?? 0));
    const ranked = [...rows].sort((a, b) => b.score - a.score);
    const tierOf = r => { const i = ranked.indexOf(r) / ranked.length; return i < .12 ? "S" : i < .35 ? "A" : i < .65 ? "B" : i < .88 ? "C" : "D"; };
    $("#meta-tiers").innerHTML = `<div class="st-table st-meta-table">
      <div class="st-tr st-th"><span>Tier</span><span></span><span>Hero</span><span>Win</span><span>Pick</span><span>Ban</span><span>K / D / A</span><span>Souls</span><span>Games</span></div>
      ${sorted.map(r => { const t = tierOf(r); return `<div class="st-tr st-click" data-st-hero="${r.hero_id}">
        <span class="st-tier t-${t}">${t}</span>${heroIcon(r.hero_id)}<span>${esc(heroName(r.hero_id))}</span>
        <span class="${wrClass(r.win_rate)}">${pct(r.win_rate)}</span><span>${pct(r.pick_rate, 0)}</span><span>${pct(r.ban_rate)}</span>
        <span>${kda(r.kills, r.deaths, r.assists)}</span><span>${num(Math.round(r.souls))}</span><span class="hint">${num(r.games)}</span></div>`; }).join("")}</div>`;
    $$("[data-st-hero]", $("#meta-tiers")).forEach(el => el.addEventListener("click", () => openHero(+el.dataset.stHero)));
  }

  function renderGame() {
    const g = metaData.game;
    const spread = metaData.spread || [];
    const max = Math.max(...spread.map(s => s.share)) || 1;
    $("#meta-game").innerHTML = (g ? `<div class="st-grid wide">
      <div><b>${fmtTime(g.avg_duration_s)}</b><span>game length</span></div>
      <div><b>${g.avg_kills.toFixed(1)} / ${g.avg_deaths.toFixed(1)} / ${g.avg_assists.toFixed(1)}</b><span>K / D / A per player</span></div>
      <div><b>${num(Math.round(g.avg_net_worth))}</b><span>souls per player</span></div>
      <div><b>${num(Math.round(g.avg_last_hits))}</b><span>last hits</span></div>
      <div><b>${num(Math.round(g.avg_player_damage))}</b><span>hero damage</span></div>
      <div><b>${num(Math.round(g.avg_player_healing))}</b><span>healing</span></div>
      <div><b>${pct(g.avg_accuracy, 0)}</b><span>accuracy</span></div>
      <div><b>${num(g.total_matches)}</b><span>matches in 2 weeks</span></div>
    </div>` : "") + (spread.length ? `<span class="kicker st-gap">Players in each rank</span>
      <div class="st-spread tall">${spread.map(s => `<i style="height:${(s.share / max * 100).toFixed(1)}%;--rank:${esc(s.color || "#666")}" title="${esc(s.name)} ${s.badge % 10}: ${pct(s.share)} of players"></i>`).join("")}</div>
      <div class="st-spread-names">${[...new Map(spread.map(s => [s.name, s])).values()].map(s => `<span style="color:${esc(s.color)}">${esc(s.name)}</span>`).join("")}</div>` : "");
  }

  async function loadBoard() {
    const box = $("#meta-board");
    box.innerHTML = loading("Loading the leaderboard…");
    const res = await api.leaderboard(lbRegion, lbHero || null).catch(() => null);
    if (!res?.ok) { box.innerHTML = `<div class="status error">${esc(res?.error || "Couldn't load the leaderboard.")}</div>`; return; }
    box.innerHTML = res.entries.length ? `<div class="st-mini">${res.entries.slice(0, 50).map(e => `<div class="st-mrow">
      <span class="st-num">${e.rank}</span><span>${esc(e.name)}</span>
      <span class="st-tops">${e.heroes.slice(0, 3).map(id => heroIcon(id)).join("")}</span></div>`).join("")}</div>` : `<p class="hint">Nobody on this leaderboard yet.</p>`;
  }

  // ---------- Match page: who's in the lobby ----------
  async function lobby(accounts) {
    const res = await api.lobby_scout(accounts).catch(() => null);
    return res?.ok ? res.players : {};
  }
  // One short line under a player's name on the scoreboard.
  function lobbyLine(p, heroId) {
    if (!p) return "";
    const bits = [];
    if (p.hero) {
      const w = rate(p.hero.wins, p.hero.games);
      bits.push(`<span title="Their games on ${esc(heroName(heroId))}">${num(p.hero.games)} on hero · <span class="${wrClass(w)}">${pct(w, 0)}</span></span>`);
    } else if (p.games) bits.push(`<span class="warn" title="Their first game on this hero">first time on hero</span>`);
    if (p.main && p.main.hero_id !== +heroId && p.main.games >= 20) bits.push(`<span title="Their most played hero">${esc(heroName(p.main.hero_id))} main</span>`);
    if (p.vs_you?.games) bits.push(`<span title="Your record against them">you ${p.vs_you.your_wins}–${p.vs_you.games - p.vs_you.your_wins} vs</span>`);
    else if (p.with_you?.games) bits.push(`<span title="Your record with them">${p.with_you.wins}–${p.with_you.games - p.with_you.wins} together</span>`);
    return `<span class="sb-scout">${p.rank ? `<img src="${esc(p.rank.image)}" alt="" title="${esc(p.rank.name)} ${p.rank.sub}">` : ""}${bits.join(" · ")}</span>`;
  }

  // ---------- Crosshairs: preview any code ----------
  function initCrosshairPreview() {
    const form = $("#xh-preview"), out = $("#xh-preview-out");
    if (!form) return;
    form.addEventListener("submit", e => {
      e.preventDefault();
      const code = $("#xh-preview-code").value.trim();
      if (!code) return;
      out.innerHTML = `<img src="https://api.deadlock-api.com/v1/crosshair/code/image?code=${encodeURIComponent(code)}&scale=2" alt="Crosshair preview"
        onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'hint',textContent:'That code didn\\'t work.'}))">`;
    });
  }

  function init() { initMeta(); initCrosshairPreview(); }

  return { init, profile, heroSection, lobby, lobbyLine, rankBadge };
})();
