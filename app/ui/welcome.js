"use strict";
// Welcome overlay: a short tour the first time the app starts (welcome and thanks, setup, the pages,
// make it yours). After an update it opens once more on a "What's new" page. "Welcome & setup" in the
// sidebar opens the tour any time; Shift + click shows it as a brand-new player sees it.
//
// ---- Everything you'd edit for a release is here ----
const APP_VERSION = "1.0.0";
const WELCOME = {
  // Headlines: words in [brackets] get the orange tag.
  title: "Learn [Deadlock] the easy way",
  thanks: "Thanks for trying WTF Deadlock. It's free, no ads and made by a Deadlock player who had no idea what to do in game. I hope this helps when you're starting out.",
  // Your welcome video: a YouTube link. Empty = no video on the first page.
  video: "",
  // What changed in each version, newest first. The newest one shows on the first page, and on the
  // "What's new" page that opens once for players who had an older version.
  updates: [
    { version: "1.0.0", date: "2026-11-08", notes: [
      "First release: Home, Heroes, Builds, Match, Crosshairs and Match History.",
      "Add builds from a YouTube or TikTok link.",
      "Crosshairs can be filtered by shape.",
    ] },
  ],
  // The three cards on the first page. "shot" picks the little picture on top: heroes, board or build.
  intro: [
    { shot: "heroes", title: "Pick a hero", text: "Abilities, guides and builds for every hero." },
    { shot: "board", title: "Play with the app open", text: "It shows the scoreboard and what to buy." },
    { shot: "build", title: "Use a build in game", text: "Copy the ID here. Paste it in Deadlock." },
  ],
  // A line on each page, for the tour.
  pages: [
    { view: "home", icon: "🏠", name: "Home", text: "Patch news, who's live, and new Deadlock videos." },
    { view: "heroes", icon: "🦸", name: "Heroes", text: "Every hero: stats, abilities, combos and builds. Compare any two." },
    { view: "builds", icon: "🛠", name: "Builds", text: "Browse every build in the game, save the ones you like, and compare two. Add one by build ID or video link too." },
    { view: "match", icon: "⚔", name: "Match", text: "Fills itself in while you play: scoreboard, timers, map and counter items." },
    { view: "crosshairs", icon: "🎯", name: "Crosshairs", text: "About 2,600 crosshairs. Filter by shape and copy the code." },
    { view: "matches", icon: "📜", name: "Match History", text: "Your recent matches and where your souls came from." },
  ],
  // "Make it yours": each card opens a page (go) and can click something on it (then).
  customize: [
    { icon: "🎥", title: "Follow your streamers", text: "See who's live on Home.", go: "home", then: "#live-manage" },
    { icon: "🛠", title: "Save builds", text: "Paste a build ID or a YouTube / TikTok link.", go: "builds", then: "#bp-import-id" },
    { icon: "🎯", title: "Find your crosshair", text: "Filter by shape and copy the code.", go: "crosshairs" },
    { icon: "⏱", title: "Set up match alerts", text: "Choose which timers and map layers you see.", go: "match", then: "#mt-settings-open" },
    { icon: "📱", title: "Use it on your phone", text: "Same screens on your phone, over home Wi-Fi.", phone: true },
  ],
};
// ------------------------------------------------------

const Welcome = (() => {
  let step = 0, mode = "tour", previewing = false, todos = [];

  // The setup steps the app can't do by itself. The app checks each one; only the missing ones show.
  async function todo() {
    const live = previewing ? null : await api.live_status().catch(() => null);
    const steps = [];
    if (!live?.log_found) steps.push({ title: "Add -condebug",
      text: "Steam &gt; Deadlock &gt; Properties &gt; Launch Options. Paste it, then restart.",
      shot: `<button class="wc-pill wc-copy">⧉ Copy -condebug</button>` });
    if (previewing || !(DATA.settings.account_id || DATA.steam_account)) steps.push({ title: "Add your friend code",
      text: "Find it in Steam &gt; Friends. Paste it on Match History.",
      shot: `<button class="wc-pill dark" data-wc-go="matches">Open Match History</button>` });
    steps.push({ title: "Play a match", text: "Keep the app open. It fills in by itself.",
      shot: `<span class="wc-ready"><i>✓</i>Ready to play</span>` });
    return steps;
  }

  // Shown when the app found the Steam account by itself (not typed in by the player).
  const steamNote = () => !previewing && !DATA.settings.account_id && DATA.steam_account
    ? `<p class="wc-steam">The app uses the Steam account last signed in on this PC. Wrong account? Paste your friend code on Match History.</p>` : "";

  const youtubeEmbed = url => {
    const id = youtubeId(url);
    return id ? `<div class="wc-video"><iframe src="https://www.youtube-nocookie.com/embed/${id}?rel=0" title="Welcome video"
      allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe></div>` : "";
  };
  const headline = t => esc(t).replace(/\[(.+?)\]/g, '<span class="hl">$1</span>');
  const head = (kicker, title, lede) => `<div class="wc-kicker">${esc(kicker)}</div>
    <h2 class="wc-title">${headline(title)}</h2>${lede ? `<p class="wc-thanks">${lede}</p>` : ""}`;
  // Step cards: a little picture on top, then STEP n, a title and one line.
  const cards = list => `<div class="wc-stepcards">${list.map((c, i) => `
    <div class="wc-stepcard"><div class="wc-shot">${c.shot}</div>
      <span class="wc-num">Step ${i + 1}</span><b>${esc(c.title)}</b><p>${c.text}</p></div>`).join("")}</div>`;
  const SHOTS = {
    heroes: () => `<div class="wc-heroes">${DATA.heroes.filter(h => h.complexity === 1 && !h.new_or_in_development)
      .slice(0, 4).map(h => `<img src="${heroArt(h, "card")}" alt="">`).join("")}</div>`,
    board: () => `<span class="wc-live">● LIVE</span><div class="wc-board">${[["a", 80, "14.2k"], ["a", 65, "11.8k"], ["e", 95, "18.9k"], ["e", 55, "9.6k"]]
      .map(([t, w, n]) => `<div class="${t}"><i></i><s style="width:${w}%"></s><em>${n}</em></div>`).join("")}</div>`,
    build: () => `<span class="wc-pill">⤓ Copy build ID</span>`,
  };
  const notesList = u => `<ul class="wc-notes">${u.notes.map(n => `<li>${esc(n)}</li>`).join("")}</ul>`;
  const latest = () => WELCOME.updates[0];

  // ---------- the pages of the tour ----------
  const PAGES = {
    welcome: () => `
      ${head("Welcome", WELCOME.title, esc(WELCOME.thanks))}
      ${youtubeEmbed(WELCOME.video)}
      ${cards(WELCOME.intro.map(c => ({ ...c, text: esc(c.text), shot: SHOTS[c.shot]() })))}
      ${latest() ? `<div class="wc-verline"><b>Version ${esc(APP_VERSION)}</b> · ${esc(latest().notes[0])}</div>` : ""}`,
    setup: () => todos.length > 1 ? `
      ${head("Setup", "Connect your [matches]", "Do this once.")}
      ${cards(todos)}${steamNote()}` : `
      ${head("Setup", "You're [all set]", "Keep the app open while you play. It fills in by itself.")}${steamNote()}`,
    pages: () => `
      ${head("The app", "What's [in the app]", "Six pages, all in the sidebar.")}
      <div class="wc-pages">${WELCOME.pages.map(p => `
        <button class="wc-page" data-wc-go="${p.view}"><span class="wc-icon">${p.icon}</span>
          <div><b>${esc(p.name)}</b><span>${esc(p.text)}</span></div></button>`).join("")}</div>`,
    yours: () => `
      ${head("Your turn", "Make it [yours]", "Pick what to do first.")}
      <div class="wc-cards">${WELCOME.customize.map((c, i) => `
        <button class="wc-card" data-wc-card="${i}"><span class="wc-icon">${c.icon}</span>
          <b>${esc(c.title)}</b><span>${esc(c.text)}</span></button>`).join("")}</div>`,
    whatsnew: () => `
      ${head("What's new", `Updated to [version ${APP_VERSION}]`, "Thanks for sticking with the app. Here's what changed.")}
      ${youtubeEmbed(latest()?.video || "")}
      ${WELCOME.updates.filter(u => newer(u.version, seenVersion())).map(u => `
        <div class="wc-version"><b>Version ${esc(u.version)}</b>${notesList(u)}</div>`).join("")}`,
  };
  const TOUR = ["welcome", "setup", "pages", "yours"];
  const TIPS = { welcome: "Open this again from <b>Welcome &amp; setup</b>.", setup: "Not working? Restart Deadlock.",
    pages: "Click a page to open it.", yours: "Open this again from <b>Welcome &amp; setup</b>." };
  const steps = () => mode === "update" ? ["whatsnew"] : TOUR;

  function render() {
    const list = steps(), last = step === list.length - 1;
    $("#welcome-body").innerHTML = `
      ${previewing ? `<div class="wc-preview">Preview: what a new player sees. Nothing on this PC was changed.</div>` : ""}
      <div class="wc-page-body ${list.length > 1 ? "tour" : ""}">${PAGES[list[step]]()}</div>
      <div class="wc-foot">
        ${list.length > 1 ? `<div class="wc-dots">${list.map((_, i) => `<span class="${i === step ? "on" : ""}"></span>`).join("")}</div>` : ""}
        <div class="wc-tip">${TIPS[list[step]] || ""}</div>
        <div class="wc-nav">
          ${step > 0 ? `<button id="wc-back">Back</button>` : list.length > 1 ? `<button id="wc-skip" class="link-btn">Skip</button>` : ""}
          <button class="wc-go" id="${last ? "welcome-done" : "wc-next"}">${last ? "Let's go" : "Next"}</button>
        </div>
      </div>`;
  }

  // ---------- versions: "1.2.0" style, compared number by number ----------
  const seenVersion = () => DATA.settings.welcome_version || "";
  function newer(a, b) {
    if (!b) return true;
    const x = a.split(".").map(Number), y = b.split(".").map(Number);
    for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
    return false;
  }

  async function open(e, as = "tour") {
    previewing = !!e?.shiftKey;
    mode = as; step = 0;
    todos = await todo();
    $("#welcome-modal").hidden = false;
    render();
  }

  // Closing marks this version as seen, so it opens by itself again only after the next update.
  function close() {
    $("#welcome-modal").hidden = true;
    $("#welcome-body").innerHTML = "";   // stops the video
    if (!previewing && newer(APP_VERSION, seenVersion())) {
      DATA.settings.welcome_version = APP_VERSION;
      api.save_settings({ welcome_version: APP_VERSION });
    }
  }

  function go(view, then) {
    close();
    $(`.nav[data-view="${view}"]`)?.click();
    if (then) setTimeout(() => { const el = $(then); el?.focus(); if (el?.tagName === "BUTTON") el.click(); }, 150);
  }

  function init() {
    $("#app-version").textContent = `Version ${APP_VERSION}`;
    $("#welcome-open").addEventListener("click", e => open(e));
    $("#welcome-close").addEventListener("click", close);
    $("#welcome-modal").addEventListener("click", e => {
      const id = e.target.id;
      if (id === "welcome-modal" || id === "welcome-done" || id === "wc-skip") return close();
      if (id === "wc-next") { step++; return render(); }
      if (id === "wc-back") { step--; return render(); }
      const card = e.target.closest("[data-wc-card]");
      if (card) {
        const c = WELCOME.customize[+card.dataset.wcCard];
        if (c.phone) { close(); return $("#phone-open").click(); }
        return go(c.go, c.then);
      }
      const page = e.target.closest("[data-wc-go]");
      if (page) return go(page.dataset.wcGo);
      const copy = e.target.closest(".wc-copy");
      if (copy) navigator.clipboard?.writeText("-condebug").then(() => { copy.textContent = "Copied!"; }, () => {});
    });
    document.addEventListener("keydown", e => {
      if ($("#welcome-modal").hidden) return;
      if (e.key === "Escape") close();
      else if (e.key === "ArrowRight" && $("#wc-next")) $("#wc-next").click();
      else if (e.key === "ArrowLeft" && $("#wc-back")) $("#wc-back").click();
    });
    // In the desktop app: the full tour the first time, "What's new" once after each update.
    if (!IN_APP) return;
    if (!seenVersion()) open(null, "tour");
    else if (newer(APP_VERSION, seenVersion())) open(null, "update");
  }

  return { init, open, version: APP_VERSION };
})();
