"use strict";
// Home: one column with Valve's latest post, a one-line row of earlier updates, streamers who are live
// now (yours, then popular ones), creators' latest videos (by group or hero), a "New to Deadlock?" card
// and the top r/DeadlockTheGame posts.
// Videos and streams scroll sideways; "All news" opens the full list of updates in place.
// Links open inside the app (see openLink in app.js).
// Uses globals from app.js. Feeds come from app/feeds.py (cached for 30 minutes).

const Home = (() => {
  const PER_CHANNEL_IN_ALL = 2;   // keep busy channels from flooding the "All" grid
  const SHORT = { news: 4, posts: 3 };
  let feeds = null, group = "all", hero = "", allNews = false, liveRes = null;
  const day = unix => new Date(unix * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" });

  const ago = unix => {
    if (!unix) return "";
    const s = Date.now() / 1000 - unix;
    if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
    if (s < 86400) return `${Math.round(s / 3600)}h ago`;
    if (s < 86400 * 14) return `${Math.round(s / 86400)}d ago`;
    return new Date(unix * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  };
  const ext = (url, inner, cls = "") => `<a href="${/^https?:\/\//i.test(url) ? esc(url) : "#"}" class="${cls}">${inner}</a>`;

  async function load(force = false) {
    $("#home-updated").textContent = force ? "Refreshing…" : "Loading…";
    const res = await api.get_feeds(force);
    if (!res.ok) { $("#home-updated").textContent = "Couldn't load feeds: " + res.error; return; }
    feeds = res;
    render();
  }

  function render() {
    const errs = Object.keys(feeds.errors || {});
    $("#home-updated").textContent = `Updated ${ago(feeds.fetched_at)}` + (errs.length ? ` · ${errs.length} source(s) failed, showing last copy` : "");
    renderFeatured();
    renderOfficial();
    renderVideoChips();
    renderHeroPick();
    renderVideos();
    renderStart();
    const channels = feeds.config.creators || [];
    $("#home-vid-note").textContent = `The newest uploads from ${channels.length} Deadlock YouTube channels we picked, checked every 30 minutes.`;
    $("#home-vid-note").title = channels.map(c => c.name).join(", ");
  }

  function renderFeatured() {
    const n = feeds.official_news[0];
    if (!n) { $("#home-featured").innerHTML = ""; return; }
    $("#home-featured").innerHTML = ext(n.url, `
      ${n.image ? `<img src="${esc(n.image)}" alt="">` : ""}
      <div class="feat-body">
        <div class="kicker">Latest from Valve · ${esc(day(n.date))}</div>
        <h2>${esc(n.title)}</h2>
        <p>${esc(n.summary)}</p>
        <span class="read">Read more →</span>
      </div>`, "featured");
  }

  // One line under the latest post; "All news" opens the whole list below it.
  function renderOfficial() {
    const rest = feeds.official_news.slice(1);
    const row = n => ext(n.url, `<span class="date">${esc(day(n.date))}</span><span class="ttl">${esc(n.title)}</span>`, "news-row");
    $("#home-official").innerHTML = rest.slice(0, SHORT.news).map(row).join("") || `<span class="empty">No announcements.</span>`;
    $("#home-news-all").innerHTML = rest.map(row).join("");
    $("#home-news-all").hidden = !allNews;
    $("#home-all-news").hidden = rest.length <= SHORT.news;
    $("#home-all-news").textContent = allNews ? "Show fewer" : "All news →";
  }

  function renderVideoChips() {
    const groups = [["all", "All"], ...Object.entries(feeds.config.groups)];
    $("#home-chips").innerHTML = groups.map(([id, label]) =>
      `<button data-group="${id}" class="${id === group ? "active" : ""}">${esc(label)}</button>`).join("");
  }

  // A video is about a hero when its title names them as a whole word.
  const heroRe = name => new RegExp(`(^|[^a-z])${name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z])`);
  // Names people use in video titles besides the full hero name.
  const HERO_ALIASES = {
    "Grey Talon": ["talon"], "Lady Geist": ["geist"], "The Doorman": ["doorman"], "Mo & Krill": ["mo and krill", "mo&krill", "mo & krill"],
    "Deadman Danny": ["danny"], "Nurse Harrow": ["harrow"], "Rat King": ["ratking"],
  };
  const aboutHero = (v, name) => {
    const t = v.title.toLowerCase();
    return [name, ...(HERO_ALIASES[name] || [])].some(n => heroRe(n).test(t));
  };
  // Every hero is listed, A to Z; the number is how many of the current videos are about them.
  function renderHeroPick() {
    const counts = [...DATA.heroes].sort((a, b) => a.name.localeCompare(b.name))
      .map(h => [h, feeds.videos.filter(v => aboutHero(v, h.name)).length]);
    $("#home-hero").innerHTML = `<option value="">All heroes</option>` + counts
      .map(([h, n]) => `<option value="${esc(h.name)}" ${h.name === hero ? "selected" : ""}>${esc(h.name)} (${n})</option>`).join("");
  }

  function renderVideos() {
    let list = feeds.videos.filter(v => group === "all" || v.group === group);
    if (hero) list = list.filter(v => aboutHero(v, hero));
    if (group === "all" && !hero) {
      const per = {};
      list = list.filter(v => (per[v.channel] = (per[v.channel] || 0) + 1) <= PER_CHANNEL_IN_ALL);
    }
    $("#home-videos").innerHTML = list.map(v => ext(v.url, `
      <div class="thumb"><img src="${esc(v.thumb)}" alt="" loading="lazy">${v.duration ? `<span class="dur">${esc(v.duration)}</span>` : ""}</div>
      <div class="vt">${esc(v.title)}</div>
      <div class="vm">${esc(v.channel)} · ${esc(v.age || "")}</div>`, "video")).join("")
      || `<div class="empty">${hero ? `No new videos about ${esc(hero)}${group === "all" ? "" : " in this group"}.` : "No videos yet."}</div>`;
    $("#home-videos").scrollLeft = 0;
    arrows();
  }

  // Arrows page the strip; each is greyed out at its end.
  function arrows() {
    const el = $("#home-videos");
    $("#home-vid-prev").disabled = el.scrollLeft <= 2;
    $("#home-vid-next").disabled = el.scrollLeft + el.clientWidth >= el.scrollWidth - 2;
  }
  const page = dir => $("#home-videos").scrollBy({ left: dir * $("#home-videos").clientWidth * .9, behavior: "smooth" });

  // ---------- live now ----------
  async function loadLive(force = false) {
    $("#live-status").textContent = "Checking…";
    const res = await api.live_streams(force);
    if (!res.ok) { $("#live-status").textContent = "Couldn't check: " + res.error; return; }
    liveRes = res;
    renderLive();
  }

  const PLATFORM = { twitch: "Twitch", youtube: "YouTube" };
  // Your streamers first, then popular Deadlock streamers who are live (data/curated/popular_streamers.json).
  const allLive = () => [...(liveRes?.streamers || []), ...(liveRes?.top || [])];
  function renderLive() {
    const rows = liveRes.streamers, on = rows.filter(r => r.live), top = liveRes.top || [];
    const dl = on.filter(r => r.live.deadlock), other = on.filter(r => !r.live.deadlock);
    $("#live-status").textContent = `${dl.length + top.length} live · checked ${ago(liveRes.checked_at)}`;
    const card = (r, popular) => `<button class="video live-card" data-key="${esc(r.key)}">
      <div class="thumb"><img src="${esc(r.live.thumb)}" alt="" loading="lazy"><span class="live-badge">LIVE</span>
        <span class="dur">${esc(PLATFORM[r.platform])}${r.live.viewers ? ` · ${esc(r.live.viewers)} watching` : ""}</span></div>
      <div class="vt">${esc(r.live.title || r.name)}</div>
      <div class="vm">${esc(r.name)} · ${popular ? "Popular" : "You follow"}</div></button>`;
    $("#live-strip").innerHTML = [...dl.map(r => card(r, false)), ...top.map(r => card(r, true))].join("")
      || `<div class="empty">Nobody is streaming Deadlock right now${rows.length ? "" : ". Add streamers to see when they go live"}.</div>`;
    $("#live-also").innerHTML = other.length ? "Also live, playing something else: " + other.map(r =>
      `<button class="link" data-key="${esc(r.key)}">${esc(r.name)}</button>${r.live.game ? ` (${esc(r.live.game)})` : ""}`).join(", ") : "";
  }

  // Twitch plays in the app's own player; YouTube live streams play like any other YouTube video.
  function watch(key) {
    const r = allLive().find(x => x.key === key);
    if (!r?.live) return;
    if (r.platform === "youtube") return openLink(r.live.url, r.live.title || r.name);
    $("#video-title").textContent = `${r.name} · live on Twitch`;
    $("#video-frame").src = `https://player.twitch.tv/?channel=${encodeURIComponent(r.login)}&parent=${encodeURIComponent(location.hostname || "localhost")}&autoplay=true`;
    $("#video-modal").hidden = false;
  }

  // The streamers list: add by link, remove with ×.
  async function openManage() {
    $("#live-modal").hidden = false;
    $("#live-msg").textContent = "";
    renderManage((await api.streamers()).streamers);
    $("#live-link").focus();
  }
  function renderManage(list) {
    $("#live-list").innerHTML = list.map(s => `<div class="live-row">
      <span class="live-plat ${s.platform}">${esc(PLATFORM[s.platform])}</span><b>${esc(s.name)}</b>
      <span class="hint">${esc(s.login || s.handle || "")}</span>
      <button class="live-remove" data-key="${esc(s.key)}" aria-label="Remove ${esc(s.name)}">×</button></div>`).join("")
      || `<div class="empty">No streamers yet.</div>`;
  }
  function closeManage() {
    $("#live-modal").hidden = true;
    loadLive();
  }

  // New players: three steps, each one click away.
  function renderStart() {
    const easy = DATA.heroes.filter(h => h.complexity === 1 && !h.new_or_in_development)
      .sort((a, b) => (b.match_stats.win_rate ?? 0) - (a.match_stats.win_rate ?? 0)).slice(0, 4);
    $("#home-start").innerHTML = `
      <div class="sh-step"><span class="sh-num">1</span><div><b>Pick an easy hero</b>
        <p>Simple kits that win a lot. Tap one to see how to play it.</p>
        <div class="sh-heroes">${easy.map(h => `<button data-hero="${h.id}" style="--hero:${esc(h.color || "#e8a23a")}">
          <img src="${heroArt(h, "card")}" alt="" loading="lazy"><span>${esc(h.name)}</span></button>`).join("")}</div>
        <button class="link" data-go="heroes">See all heroes by difficulty →</button></div></div>
      <div class="sh-step"><span class="sh-num">2</span><div><b>Watch a coaching video</b>
        <p>Guides and coaching from creators who teach the game.</p>
        <button class="link" data-go="guides">Show guide videos →</button></div></div>
      <div class="sh-step"><span class="sh-num">3</span><div><b>Bring a build into your game</b>
        <p>Every hero page has builds. Copy the build ID and import it in Deadlock's build browser.</p>
        <button class="link" data-go="builds">Open Builds →</button></div></div>`;
  }

  function startClick(e) {
    const h = e.target.closest("[data-hero]");
    if (h) { $(".nav[data-view=heroes]").click(); showHero(+h.dataset.hero); return; }
    const go = e.target.closest("[data-go]")?.dataset.go;
    if (go === "heroes") {
      $(".nav[data-view=heroes]").click();
      showGallery();
      $("#hero-sort").value = "easy";
      $("#hero-group").value = "difficulty";
      $("#hero-group").dispatchEvent(new Event("change"));
      $("#view-heroes").scrollTop = 0;
    } else if (go === "guides") {
      group = "guides"; hero = "";
      $("#home-hero").value = "";
      renderVideoChips(); renderVideos();
      $("#home-videos").closest("section").scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (go === "builds") $(".nav[data-view=builds]").click();
  }

  function init() {
    $("#home-chips").addEventListener("click", e => {
      const b = e.target.closest("[data-group]");
      if (!b) return;
      group = b.dataset.group;
      renderVideoChips(); renderVideos();
    });
    $("#home-all-news").addEventListener("click", () => { allNews = !allNews; renderOfficial(); });
    $("#home-vid-prev").addEventListener("click", () => page(-1));
    $("#home-vid-next").addEventListener("click", () => page(1));
    $("#home-videos").addEventListener("scroll", arrows, { passive: true });
    addEventListener("resize", arrows);
    // A mouse wheel over the strip scrolls it sideways.
    $("#home-videos").addEventListener("wheel", e => {
      const el = $("#home-videos");
      if (!e.deltaY || Math.abs(e.deltaX) > Math.abs(e.deltaY) || el.scrollWidth <= el.clientWidth) return;
      e.preventDefault();
      el.scrollBy({ left: e.deltaY });
    }, { passive: false });
    $("#home-hero").addEventListener("change", e => { hero = e.target.value; renderVideos(); });
    $("#live-strip").addEventListener("click", e => { const b = e.target.closest("[data-key]"); if (b) watch(b.dataset.key); });
    $("#live-also").addEventListener("click", e => { const b = e.target.closest("[data-key]"); if (b) watch(b.dataset.key); });
    $("#live-manage").addEventListener("click", openManage);
    $("#home-start").addEventListener("click", startClick);
    $("#live-close").addEventListener("click", closeManage);
    $("#live-modal").addEventListener("click", e => { if (e.target.id === "live-modal") closeManage(); });
    $("#live-add").addEventListener("submit", async e => {
      e.preventDefault();
      const link = $("#live-link").value.trim();
      if (!link) return;
      $("#live-msg").textContent = "Looking it up…";
      const res = await api.add_streamer(link);
      $("#live-msg").textContent = res.ok ? `Added ${res.added}.` : res.error;
      if (res.ok) { $("#live-link").value = ""; renderManage((await api.streamers()).streamers); }
    });
    $("#live-list").addEventListener("click", async e => {
      const b = e.target.closest(".live-remove");
      if (!b) return;
      await api.remove_streamer(b.dataset.key);
      renderManage((await api.streamers()).streamers);
    });
    $("#home-refresh").addEventListener("click", () => { load(true); loadLive(true); });
    load();
    loadLive();
    setInterval(() => loadLive(), 5 * 60 * 1000);
    setInterval(() => load(), 30 * 60 * 1000);
  }

  return { init };
})();
