/* global TQ, TQOverlay */
// Runs on youtube.com pages (after lib/yt.js and overlay.js).
//  1. Intercepts middle-clicks and Ctrl/Cmd+clicks on video links and enqueues
//     them instead of letting the browser open a new tab.
//     Hold Shift while clicking to bypass and open the tab normally.
//  2. Reports the playback position of the video being watched, so queued
//     videos resume where you left off (the background ignores non-queued ones).
//  3. Tells the background when a video finishes, so the player tab can advance.
//  4. Toggles the queue overlay when the toolbar button / shortcut is used.

(() => {
  const REPORT_EVERY_MS = 5000;

  function mainVideo() {
    if (document.querySelector("#movie_player.ad-showing")) return null; // an ad, not the video
    return document.querySelector("#movie_player video");
  }

  /** The id of the video in the player, or null if unsure. During YouTube's
   *  in-page navigation the URL changes before the player switches videos, so
   *  check with the player itself (Firefox lets content scripts call page
   *  functions via wrappedJSObject) and bail out on a mismatch. */
  function currentVideoId() {
    const fromUrl = TQ.parseVideo(location.href)?.videoId ?? null;
    try {
      const data = document.getElementById("movie_player")?.wrappedJSObject?.getVideoData?.();
      if (data?.video_id && data.video_id !== fromUrl) return null;
    } catch {
      /* player API unavailable: trust the URL */
    }
    return fromUrl;
  }

  /** { videoId, time, duration } for the playing video, or null. */
  function snapshot() {
    const video = mainVideo();
    if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return null; // also skips live streams
    const videoId = currentVideoId();
    if (!videoId) return null;
    return { videoId, time: video.currentTime, duration: video.duration };
  }

  browser.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "toggleOverlay") {
      TQOverlay.toggle();
      return Promise.resolve(true);
    }
    if (msg?.type === "flash") {
      TQOverlay.flash();
      return undefined;
    }
    if (msg?.type === "getPlayback") {
      // Used by "Gather tabs" so a gathered video resumes where it was.
      return Promise.resolve(snapshot());
    }
    return undefined;
  });

  let intercept = true;
  browser.storage.local.get({ intercept: true }).then((s) => (intercept = s.intercept));
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.intercept) intercept = changes.intercept.newValue;
  });

  // ---------- click interception ----------

  function findLink(e) {
    for (const node of e.composedPath()) {
      if (node instanceof HTMLAnchorElement && node.href) return node;
    }
    return null;
  }

  function onClick(e) {
    if (!intercept || e.shiftKey || e.altKey) return;
    const middle = e.type === "auxclick" && e.button === 1;
    const modClick = e.type === "click" && e.button === 0 && (e.ctrlKey || e.metaKey);
    if (!middle && !modClick) return;

    const link = findLink(e);
    if (!link) return;
    const video = TQ.parseVideo(link.href, location.href);
    if (!video) return;

    // Capture phase on window: we run before YouTube's own handlers.
    e.preventDefault();
    e.stopImmediatePropagation();

    browser.runtime
      // fromVideoId: the page it was opened from, so it lands next to related videos.
      .sendMessage({ type: "enqueue", url: video.url, fromVideoId: TQ.parseVideo(location.href)?.videoId ?? null })
      .then((r) => {
        if (!r?.ok) return;
        // New video: the edge glow is the feedback. Duplicate: say so explicitly.
        if (r.duplicate) toast("Already in queue");
        else TQOverlay.flash();
      })
      .catch((err) => console.error("TubeQueue: failed to add video", err));
  }

  window.addEventListener("auxclick", onClick, true);
  window.addEventListener("click", onClick, true);

  // ---------- playback position & end-of-video ----------

  let lastReport = 0;
  function reportProgress(force) {
    const now = Date.now();
    if (!force && now - lastReport < REPORT_EVERY_MS) return null;
    const snap = snapshot();
    if (!snap) return null;
    lastReport = now;
    browser.runtime.sendMessage({ type: "progress", ...snap }).catch(() => {});
    return snap;
  }

  /** Media events don't bubble, but they do go through the capture phase. */
  function onPlayerEvent(type, handler) {
    document.addEventListener(
      type,
      (e) => {
        const el = e.target;
        // Only the main player; ignore hover previews elsewhere on the page.
        if (el instanceof HTMLVideoElement && el.closest("#movie_player")) handler(el);
      },
      true
    );
  }

  onPlayerEvent("timeupdate", () => reportProgress(false));
  onPlayerEvent("pause", () => reportProgress(true));
  onPlayerEvent("seeked", () => reportProgress(true));
  window.addEventListener("pagehide", () => reportProgress(true));

  onPlayerEvent("ended", () => {
    const snap = reportProgress(true); // records it as fully watched
    if (snap) browser.runtime.sendMessage({ type: "ended", videoId: snap.videoId });
  });

  // ---------- toast ----------

  let toastEl = null;
  let toastTimer = 0;
  function toast(text) {
    if (!toastEl) {
      toastEl = document.createElement("div");
      Object.assign(toastEl.style, {
        position: "fixed",
        left: "50%",
        bottom: "32px",
        transform: "translateX(-50%)",
        zIndex: "2147483647",
        padding: "10px 16px",
        borderRadius: "8px",
        background: "rgba(20,20,20,0.92)",
        color: "#fff",
        font: "500 14px/1.3 Roboto, Arial, sans-serif",
        boxShadow: "0 4px 16px rgba(0,0,0,0.35)",
        pointerEvents: "none",
        transition: "opacity 150ms",
      });
    }
    toastEl.textContent = text;
    toastEl.style.opacity = "1";
    if (!toastEl.isConnected) document.documentElement.appendChild(toastEl);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toastEl.style.opacity = "0"), 1600);
  }
})();
