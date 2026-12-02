/* global TQ */
// In-page queue panel for youtube.com.
//
// Design goals:
//  - Depend on nothing in YouTube's page. The panel is a single custom element
//    appended to <html>, with everything inside a closed shadow root, so
//    YouTube's CSS can't reach in and ours can't leak out. No YouTube selectors
//    are used to place it.
//  - Never move YouTube's layout: the panel is position:fixed on top of the page.
//  - Opens when the pointer rests at the left edge of the window; closes when the
//    pointer leaves it (unless pinned). The toolbar button / Alt+Shift+Q toggle it.

// eslint-disable-next-line no-unused-vars
const TQOverlay = (() => {
  const EDGE_PX = 2; // how close to the left edge counts as touching it
  const OPEN_DWELL_MS = 120; // pointer must rest at the edge this long (avoids accidental opens)
  const CLOSE_DELAY_MS = 350; // grace period after the pointer leaves the panel

  const CSS = `
    :host { all: initial; }
    .panel {
      --bg: #ffffff; --fg: #0f0f0f; --muted: #606060; --line: #e5e5e5;
      --hover: #f2f2f2; --accent: #e62117; --current: #fdecea;
      position: fixed; top: 0; left: 0; bottom: 0;
      width: 380px; max-width: 90vw;
      display: flex; flex-direction: column;
      background: var(--bg); color: var(--fg);
      font: 13px/1.35 Roboto, "Segoe UI", system-ui, sans-serif;
      box-shadow: 6px 0 32px rgba(0,0,0,0.6), 1px 0 4px rgba(0,0,0,0.4);
      transform: translateX(-100%); visibility: hidden;
      transition: transform 160ms ease, visibility 0s linear 160ms;
    }
    .panel.open { transform: none; visibility: visible; transition: transform 160ms ease; }
    @media (prefers-color-scheme: dark) {
      .panel {
        --bg: #212121; --fg: #f1f1f1; --muted: #aaaaaa; --line: #3a3a3a;
        --hover: #2f2f2f; --accent: #ff4e45; --current: #3a2626;      }
    }
    * { box-sizing: border-box; }

    .titlebar {
      display: flex; align-items: center; gap: 8px;
      padding: 8px 8px 8px 6px;
      background: #e62117; color: #fff;
    }
    h1 {
      flex: 1; margin: 0; font-size: 16px; font-weight: 600;
      display: flex; align-items: center; gap: 8px;
    }
    .count {
      display: inline-flex; align-items: center; justify-content: center;
      min-width: 20px; height: 20px; padding: 0 6px; border-radius: 10px;
      background: #fff; color: #e62117;
      font-size: 11px; font-weight: 700; line-height: 1;
    }
    .count:empty { display: none; }
    /* Icon buttons on the red title bar (undo, redo, pin). */
    .tb {
      width: 28px; height: 28px; padding: 0; border: none; border-radius: 50%;
      background: transparent; color: #fff;
      display: grid; place-items: center;
    }
    .tb:hover:not(:disabled) { background: rgba(255, 255, 255, 0.2); }
    .tb:disabled { opacity: 0.4; cursor: default; }
    .tb svg { width: 18px; height: 18px; fill: currentColor; }
    .pin svg { transform: rotate(45deg); opacity: 0.8; transition: transform 120ms ease; }
    .pin[aria-pressed=true] { background: rgba(255, 255, 255, 0.3); }
    .pin[aria-pressed=true] svg { transform: none; opacity: 1; }

    header {
      padding: 10px; border-bottom: 1px solid var(--line);
      display: flex; flex-direction: column; gap: 8px;
    }
    .row { display: flex; align-items: center; justify-content: space-between; gap: 6px; }

    input[type=search] {
      width: 100%; padding: 7px 9px; border: 1px solid var(--line); border-radius: 6px;
      background: var(--bg); color: inherit; font: inherit;
    }
    button {
      font: inherit; padding: 4px 10px; border: 1px solid var(--line); border-radius: 6px;
      background: var(--bg); color: inherit; cursor: pointer;
    }
    button:hover { background: var(--hover); }
    button.danger:hover { color: var(--accent); border-color: var(--accent); }
    button.with-icon { display: inline-flex; align-items: center; gap: 5px; padding-left: 7px; }
    button.with-icon svg { width: 16px; height: 16px; fill: currentColor; flex: none; }
    /* "Done & next" gets a slight green tint to stand out. */
    button.go { background: rgba(46, 157, 72, 0.14); border-color: rgba(46, 157, 72, 0.45); }
    button.go:hover { background: rgba(46, 157, 72, 0.26); }

    .list {
      flex: 1; overflow-y: auto; overscroll-behavior: contain;
      list-style: none; margin: 0; padding: 4px 0;
    }
    .item {
      display: flex; align-items: center; gap: 8px; padding: 6px 10px; cursor: pointer;
      border-top: 2px solid transparent; border-bottom: 2px solid transparent;
    }
    /* The five most recently added entries: a red glow along the right edge,
       twice as wide as the edge glow shown when adding, fading from the newest. */
    .item { position: relative; }
    .item.fresh::after {
      content: ""; position: absolute; top: 0; right: 0; bottom: 0; width: 56px;
      background: linear-gradient(to left, rgba(230, 33, 23, 0.75), rgba(230, 33, 23, 0));
      pointer-events: none;
    }
    .item.recent-1::after { opacity: 1; }
    .item.recent-2::after { opacity: 0.8; }
    .item.recent-3::after { opacity: 0.6; }
    .item.recent-4::after { opacity: 0.4; }
    .item.recent-5::after { opacity: 0.2; }
    .actions { position: relative; z-index: 1; } /* buttons stay above the glow */
    /* Entries added more than 10 days ago look faded. */
    .item.old .thumb, .item.old .meta { opacity: 0.8; }
    .item:hover { background: var(--hover); }
    .item.current { background: var(--current); box-shadow: inset 3px 0 0 var(--accent); }
    .item.dragging { opacity: 0.4; }
    .item.drop-before { border-top-color: var(--accent); }
    .item.drop-after { border-bottom-color: var(--accent); }
    .thumb {
      position: relative; flex: none;
      width: 100px; aspect-ratio: 16 / 9; border-radius: 4px; overflow: hidden;
      background: var(--line);
    }
    .thumb img { display: block; width: 100%; height: 100%; object-fit: cover; }
    /* Watch progress, like YouTube's own: red fill on a dark track along the bottom. */
    .progress {
      position: absolute; left: 0; right: 0; bottom: 0; height: 4px;
      background: rgba(0, 0, 0, 0.6);
    }
    .progress[hidden] { display: none; }
    .progress .bar { height: 100%; background: #e62117; }
    .meta { flex: 1; min-width: 0; }
    .title {
      display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
      overflow: hidden; font-weight: 500;
    }
    .channel { color: var(--muted); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .actions { display: flex; flex-direction: column; gap: 1px; opacity: 0; }
    .item:hover .actions { opacity: 1; }
    .actions button {
      width: 26px; height: 18px; padding: 0; border-radius: 4px;
      display: grid; place-items: center;
    }
    .actions svg { width: 14px; height: 14px; fill: currentColor; }
    .actions .remove:hover { color: var(--accent); border-color: var(--accent); }
    .actions .copy.copied { color: #2e9d48; border-color: #2e9d48; }
    .empty { color: var(--muted); text-align: center; padding: 24px 12px; margin: 0; }

    /* Brief glow along the left edge when a video is caught: as if something
       just off-screen, where the panel lives, lit up. */
    .glow {
      position: fixed; top: 0; left: 0; bottom: 0; width: 28px;
      background: linear-gradient(to right, rgba(230, 33, 23, 0.75), rgba(230, 33, 23, 0));
      opacity: 0; pointer-events: none;
    }
    .glow.flash { animation: tq-glow 500ms ease-out; }
    @keyframes tq-glow {
      0%   { opacity: 0; }
      15%  { opacity: 1; }
      100% { opacity: 0; }
    }
    @media (prefers-reduced-motion: reduce) {
      .glow.flash { animation-duration: 800ms; animation-timing-function: linear; }
    }
  `;

  /** Tiny DOM builder (avoids innerHTML, which YouTube's Trusted Types policy may block). */
  function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") el.className = v;
      else if (k in el) el[k] = v;
      else el.setAttribute(k, v);
    }
    el.append(...children);
    return el;
  }

  // ---------- build ----------

  const host = h("tubequeue-overlay");
  host.style.cssText =
    "position:fixed !important; top:0 !important; left:0 !important; width:0 !important;" +
    "height:0 !important; z-index:2147483647 !important; display:block !important;";
  const root = host.attachShadow({ mode: "closed" });

  /** Monochrome icons (Material Icons, Apache 2.0), 24×24, colored via currentColor. */
  const ICONS = {
    pin: "M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z",
    toTop: "M8 11h3v10h2V11h3l-4-4-4 4zM4 3v2h16V3H4z", // vertical_align_top
    copy: "M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z",
    check: "M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z",
    close: "M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z",
    home: "M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z",
    next: "M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z", // skip_next: play with a bar at the tip
    merge: "M17 20.41L18.41 19 15 15.59 13.59 17 17 20.41zM7.5 8H11v5.59L5.59 19 7 20.41l6-6V8h3.5L12 3.5 7.5 8z", // merge_type
    trash: "M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z",
    undo: "M12.5 8c-2.65 0-5.05.99-6.9 2.6L2 7v9h9l-3.62-3.62c1.39-1.16 3.16-1.88 5.12-1.88 3.54 0 6.55 2.31 7.6 5.5l2.37-.78C21.08 11.03 17.15 8 12.5 8z",
    redo: "M18.4 10.6C16.55 8.99 14.15 8 11.5 8c-4.65 0-8.58 3.03-9.96 7.22L3.9 16c1.05-3.19 4.05-5.5 7.6-5.5 1.95 0 3.73.72 5.12 1.88L13 16h9V7l-3.6 3.6z",
  };

  function icon(name) {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", ICONS[name]);
    svg.append(path);
    return svg;
  }

  const countEl = h("span", { class: "count", title: "Videos in queue" });
  const undoBtn = h(
    "button",
    { class: "tb", title: "Undo the last queue change", ariaLabel: "Undo", disabled: true },
    icon("undo")
  );
  const redoBtn = h(
    "button",
    { class: "tb", title: "Redo", ariaLabel: "Redo", disabled: true },
    icon("redo")
  );
  const pinBtn = h(
    "button",
    { class: "tb pin", title: "Keep the panel open", ariaLabel: "Pin panel" },
    icon("pin")
  );
  // Note: the "catch middle-clicks" setting (storage key `intercept`, read by
  // content.js, default on) has no UI for now. It can be re-exposed elsewhere,
  // e.g. an options page.
  const searchEl = h("input", {
    type: "search",
    placeholder: "Search, or paste a YouTube link + Enter",
    autocomplete: "off",
  });
  const homeBtn = h(
    "button",
    { class: "tb", title: "YouTube home page", ariaLabel: "YouTube home page" },
    icon("home")
  );
  const nextBtn = h(
    "button",
    { class: "with-icon go", title: "Mark the current video watched and play the next one" },
    icon("next"),
    "Done & next"
  );
  const gatherLabel = h("span", {}, "Gather tabs");
  const gatherBtn = h(
    "button",
    {
      class: "with-icon",
      title: "Queue the videos from all other YouTube tabs and close those tabs (pinned tabs are kept)",
    },
    icon("merge"),
    gatherLabel
  );
  const clearBtn = h("button", { class: "with-icon danger" }, icon("trash"), "Clear…");
  const listEl = h("ol", { class: "list" });
  const emptyEl = h(
    "p",
    { class: "empty" },
    "Queue is empty.",
    h("br"),
    "Middle-click a video to add it."
  );

  const panel = h(
    "aside",
    { class: "panel" },
    h(
      "div",
      { class: "titlebar" },
      homeBtn,
      h("h1", {}, "TubeQueue", countEl),
      undoBtn,
      redoBtn,
      pinBtn
    ),
    h(
      "header",
      {},
      searchEl,
      h("div", { class: "row" }, nextBtn, h("div", { class: "row" }, gatherBtn, clearBtn))
    ),
    listEl,
    emptyEl
  );

  const glow = h("div", { class: "glow" });

  const style = h("style");
  style.textContent = CSS;
  root.append(style, glow, panel);

  /** Flash the left-edge glow. Skipped while the panel is open, since the new
   *  item showing up in the list is feedback enough. */
  function flash() {
    if (isOpen) return;
    glow.classList.remove("flash");
    void glow.offsetWidth; // restart the animation if it's already running
    glow.classList.add("flash");
  }
  glow.addEventListener("animationend", () => glow.classList.remove("flash"));

  function attach() {
    if (!host.isConnected) document.documentElement.appendChild(host);
  }
  if (document.documentElement) attach();
  else document.addEventListener("DOMContentLoaded", attach, { once: true });

  // ---------- state & rendering ----------

  const DEFAULT_STATE = {
    queue: [],
    currentId: null,
    intercept: true,
    progress: {},
    history: { undo: 0, redo: 0 },
  };
  let state = { ...DEFAULT_STATE };
  const send = (type, extra = {}) => browser.runtime.sendMessage({ type, ...extra });

  function matches(item, terms) {
    const hay = `${item.title || ""} ${item.channel || ""} ${item.videoId}`.toLowerCase();
    return terms.every((t) => hay.includes(t));
  }

  /** Watched fraction 0..1, or null if never started. Within the last 10 s counts
   *  as fully watched (matches where the background stops resuming). */
  function watchedFraction(videoId) {
    const p = state.progress?.[videoId];
    if (!p || p.time < 1 || !(p.duration > 0)) return null;
    if (p.time > p.duration - 10) return 1;
    return Math.min(1, p.time / p.duration);
  }

  function setBar(progressEl, videoId) {
    const f = watchedFraction(videoId);
    progressEl.hidden = f === null;
    if (f !== null) progressEl.firstChild.style.width = `${(f * 100).toFixed(1)}%`;
  }

  /** Update just the progress bars (cheap; progress changes every few seconds while watching). */
  function updateBars() {
    for (const li of listEl.children) setBar(li.querySelector(".progress"), li.dataset.videoId);
  }

  const RECENT_COUNT = 5;
  const FADE_AFTER_MS = 10 * 24 * 60 * 60 * 1000; // entries older than 10 days look faded

  /** Map of item id → 1..5 for the most recently added entries (1 = newest). */
  function recentRanks(queue) {
    const newest = queue
      .map((item, index) => ({ item, index }))
      .sort((a, b) => (b.item.addedAt ?? 0) - (a.item.addedAt ?? 0) || b.index - a.index)
      .slice(0, RECENT_COUNT);
    return new Map(newest.map(({ item }, n) => [item.id, n + 1]));
  }

  /** Item to highlight: the video this page is on, if it's queued (so the
   *  highlight follows Back/Forward and links inside YouTube); otherwise the
   *  stored current item. Set by render(). */
  let highlightId = null;

  function itemEl(item, draggable, recentRank, now) {
    const progressEl = h("div", { class: "progress" }, h("div", { class: "bar" }));
    setBar(progressEl, item.videoId);
    const li = h(
      "li",
      { class: "item", draggable, title: item.title || item.url },
      h(
        "div",
        { class: "thumb" },
        h("img", { alt: "", loading: "lazy", src: TQ.thumbnail(item.videoId) }),
        progressEl
      ),
      h(
        "div",
        { class: "meta" },
        h("div", { class: "title" }, item.title || item.url),
        h("div", { class: "channel" }, item.channel || "")
      ),
      h(
        "div",
        { class: "actions" },
        h("button", { class: "top", title: "Move to top", ariaLabel: "Move to top" }, icon("toTop")),
        h("button", { class: "copy", title: "Copy video link", ariaLabel: "Copy video link" }, icon("copy")),
        h("button", { class: "remove", title: "Remove", ariaLabel: "Remove" }, icon("close"))
      )
    );
    li.dataset.id = item.id;
    li.dataset.videoId = item.videoId;
    if (item.id === highlightId) li.classList.add("current");
    if (recentRank) li.classList.add("fresh", `recent-${recentRank}`);
    if (item.addedAt && now - item.addedAt > FADE_AFTER_MS) li.classList.add("old");
    return li;
  }

  function render() {
    const raw = searchEl.value.trim();
    const terms = raw.toLowerCase().split(/\s+/).filter(Boolean);
    const filtering = terms.length > 0 && !TQ.parseVideo(raw);
    const visible = filtering ? state.queue.filter((i) => matches(i, terms)) : state.queue;

    countEl.textContent = state.queue.length || ""; // pill hides itself when empty
    emptyEl.hidden = state.queue.length > 0;
    updateHistoryButtons();
    // Reordering a filtered view would be ambiguous, so dragging is off while searching.
    const pageVid = pageVideoId();
    const viewing = pageVid && state.queue.find((i) => i.videoId === pageVid);
    highlightId = viewing ? viewing.id : state.currentId;
    const ranks = recentRanks(state.queue); // over the whole queue, not just search hits
    const now = Date.now();
    listEl.replaceChildren(
      ...visible.map((item) => itemEl(item, !filtering, ranks.get(item.id), now))
    );
  }

  function updateHistoryButtons() {
    const { undo = 0, redo = 0 } = state.history ?? {};
    undoBtn.disabled = undo === 0;
    redoBtn.disabled = redo === 0;
    undoBtn.title = undo ? `Undo the last queue change (${undo} available)` : "Nothing to undo";
    redoBtn.title = redo ? `Redo (${redo} available)` : "Nothing to redo";
  }

  /** The video this page is showing, if it's a watch page. */
  function pageVideoId() {
    return TQ.parseVideo(location.href)?.videoId ?? null;
  }

  /** Scroll the list so this page's video (if queued) sits in the middle, with
   *  what comes before and after it visible around it. (The browser clamps at
   *  the list's ends.) Done by hand rather than scrollIntoView(), which could
   *  also scroll YouTube's page. */
  function scrollToViewing() {
    const id = pageVideoId();
    const li = id && [...listEl.children].find((el) => el.dataset.videoId === id);
    if (!li) return;
    const top = li.offsetTop - listEl.offsetTop; // both relative to the panel
    listEl.scrollTop = top + li.offsetHeight / 2 - listEl.clientHeight / 2;
  }

  // YouTube navigates between videos (links, Back/Forward) without reloading the
  // page; it fires this event when it's done. Update the highlight and scroll.
  // popstate covers Back/Forward if YouTube's event ever goes away; opening the
  // panel re-renders anyway.
  function onPageNavigated() {
    if (dragId) return;
    render();
    if (isOpen) scrollToViewing();
  }
  window.addEventListener("yt-navigate-finish", onPageNavigated);
  window.addEventListener("popstate", onPageNavigated);

  browser.storage.local.get(DEFAULT_STATE).then((s) => {
    state = s;
    render();
  });

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    for (const [k, { newValue }] of Object.entries(changes)) state[k] = newValue ?? DEFAULT_STATE[k];
    const keys = Object.keys(changes);
    if (keys.length === 1 && keys[0] === "progress") updateBars();
    else if (keys.length === 1 && keys[0] === "history") updateHistoryButtons();
    else if (!dragId) render(); // don't yank the list out from under an active drag
  });

  // ---------- open / close ----------

  let isOpen = false;
  let pinned = false;
  let dwellTimer = 0;
  let closeTimer = 0;
  let dragId = null;

  function setPinned(v) {
    pinned = v;
    pinBtn.setAttribute("aria-pressed", String(v));
  }

  function show({ focus = false } = {}) {
    clearTimeout(closeTimer);
    isOpen = true;
    panel.classList.add("open");
    if (!dragId) render(); // the page may have changed videos since the last render
    scrollToViewing();
    if (focus) searchEl.focus();
  }

  function hide() {
    clearTimeout(closeTimer);
    isOpen = false;
    setPinned(false);
    panel.classList.remove("open");
    root.activeElement?.blur();
  }

  function toggle() {
    if (isOpen) {
      hide();
    } else {
      setPinned(true); // opened deliberately: stay until closed deliberately
      show({ focus: true });
    }
  }

  function cancelDwell() {
    clearTimeout(dwellTimer);
    dwellTimer = 0;
  }

  document.addEventListener(
    "mousemove",
    (e) => {
      if (isOpen) return;
      if (e.clientX <= EDGE_PX) {
        if (!dwellTimer) {
          dwellTimer = setTimeout(() => {
            dwellTimer = 0;
            if (!document.fullscreenElement) show();
          }, OPEN_DWELL_MS);
        }
      } else {
        cancelDwell();
      }
    },
    { capture: true, passive: true }
  );
  // Pointer left the window (e.g. onto a monitor to the left): don't open.
  document.addEventListener(
    "mouseout",
    (e) => {
      if (!e.relatedTarget) cancelDwell();
    },
    true
  );

  panel.addEventListener("mouseenter", () => clearTimeout(closeTimer));
  panel.addEventListener("mouseleave", () => {
    if (pinned || dragId) return;
    clearTimeout(closeTimer);
    closeTimer = setTimeout(hide, CLOSE_DELAY_MS);
  });

  pinBtn.addEventListener("click", () => setPinned(!pinned));
  undoBtn.addEventListener("click", () => send("undo"));
  redoBtn.addEventListener("click", () => send("redo"));

  // ---------- keyboard ----------
  // Key events from inside the shadow root look (to the page) like they came from
  // <tubequeue-overlay>, so YouTube would treat typing in our search box as player
  // shortcuts (k, j, l, f, /, numbers...). This content script loads at
  // document_start, so our window capture listeners run before YouTube's. We handle
  // our keys here and stop the event from reaching the page; typing itself still
  // works because we don't preventDefault.
  for (const type of ["keydown", "keypress", "keyup"]) {
    window.addEventListener(
      type,
      (e) => {
        if (!e.composedPath().includes(host)) return;
        e.stopImmediatePropagation();
        if (type === "keydown") onKey(e);
      },
      true
    );
  }

  async function onKey(e) {
    if (e.key === "Escape") {
      if (root.activeElement === searchEl && searchEl.value) {
        searchEl.value = "";
        render();
      } else {
        hide();
      }
    } else if (e.key === "Enter" && root.activeElement === searchEl) {
      const video = TQ.parseVideo(searchEl.value.trim());
      if (video) {
        await send("enqueue", { url: video.url });
        searchEl.value = "";
        render();
      }
    }
  }

  // ---------- header controls ----------

  searchEl.addEventListener("input", render);
  nextBtn.addEventListener("click", () => send("next", { pageVideoId: pageVideoId() }));

  let gatherLabelTimer = 0;
  gatherBtn.addEventListener("click", async () => {
    gatherBtn.disabled = true;
    clearTimeout(gatherLabelTimer);
    try {
      const r = await send("gather");
      gatherLabel.textContent = r.closed
        ? `+${r.added} queued, ${r.closed} closed`
        : "No other tabs";
    } catch (err) {
      console.error("TubeQueue: gather failed", err);
      gatherLabel.textContent = "Gather failed";
    }
    gatherBtn.disabled = false;
    gatherLabelTimer = setTimeout(() => (gatherLabel.textContent = "Gather tabs"), 2500);
  });
  homeBtn.addEventListener("click", () => {
    location.href = "https://www.youtube.com/";
  });
  clearBtn.addEventListener("click", () => {
    if (state.queue.length && confirm(`Remove all ${state.queue.length} videos from the queue?`)) {
      send("clear");
    }
  });

  // ---------- list items ----------

  /** Remove an item. Like closing a tab: if it's the video this page is showing,
   *  the background switches this tab to a neighbouring item (or the YouTube home
   *  page if the queue is now empty). */
  function removeItem(id) {
    send("remove", { id, pageVideoId: pageVideoId() });
  }

  async function copyLink(button, videoId) {
    const text = `https://www.youtube.com/watch?v=${videoId}`;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // The page's clipboard access can be refused; the background script has
      // the extension's clipboardWrite permission.
      const ok = await send("copyText", { text }).catch(() => false);
      if (!ok) {
        console.error("TubeQueue: copy failed");
        return;
      }
    }
    button.classList.add("copied");
    button.replaceChildren(icon("check"));
    setTimeout(() => {
      button.classList.remove("copied");
      button.replaceChildren(icon("copy"));
    }, 1200);
  }

  listEl.addEventListener("click", (e) => {
    const li = e.target.closest(".item");
    if (!li) return;
    const id = li.dataset.id;
    const button = e.target.closest("button");
    if (button?.classList.contains("remove")) removeItem(id);
    else if (button?.classList.contains("top")) send("moveToTop", { id });
    else if (button?.classList.contains("copy")) copyLink(button, li.dataset.videoId);
    else send("play", { id });
  });

  // Middle-click an item to remove it, like middle-clicking closes a tab.
  listEl.addEventListener("mousedown", (e) => {
    if (e.button === 1) e.preventDefault(); // no autoscroll
  });
  listEl.addEventListener("auxclick", (e) => {
    const li = e.target.closest(".item");
    if (li && e.button === 1) {
      e.preventDefault();
      removeItem(li.dataset.id);
    }
  });

  // ---------- drag to reorder ----------

  function clearDropMarks() {
    for (const el of listEl.querySelectorAll(".drop-before, .drop-after")) {
      el.classList.remove("drop-before", "drop-after");
    }
  }

  listEl.addEventListener("dragstart", (e) => {
    const li = e.target.closest(".item");
    if (!li) return;
    dragId = li.dataset.id;
    li.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", dragId);
  });

  listEl.addEventListener("dragover", (e) => {
    const li = e.target.closest(".item");
    if (!dragId || !li) return;
    e.preventDefault();
    clearDropMarks();
    if (li.dataset.id === dragId) return;
    const r = li.getBoundingClientRect();
    li.classList.add(e.clientY < r.top + r.height / 2 ? "drop-before" : "drop-after");
  });

  listEl.addEventListener("drop", (e) => {
    e.preventDefault();
    const target = listEl.querySelector(".drop-before, .drop-after");
    if (dragId && target) {
      const ids = state.queue.map((i) => i.id).filter((id) => id !== dragId);
      let idx = ids.indexOf(target.dataset.id);
      if (target.classList.contains("drop-after")) idx += 1;
      ids.splice(idx, 0, dragId);
      send("reorder", { ids });
    }
    clearDropMarks();
  });

  listEl.addEventListener("dragend", () => {
    dragId = null;
    clearDropMarks();
    render();
  });

  return { toggle, show, hide, flash };
})();
