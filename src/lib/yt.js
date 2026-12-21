// Shared helpers, loaded by the background script, the content script and the sidebar.
// eslint-disable-next-line no-unused-vars
const TQ = {
  /**
   * Recognize a YouTube video link and normalize it.
   * Handles /watch?v=, /shorts/, /live/, /embed/ and youtu.be links.
   * Playlist params are dropped; a start time (t= / start=) is kept.
   * @returns {{videoId: string, url: string} | null}
   */
  parseVideo(href, base) {
    let u;
    try {
      u = new URL(href, base);
    } catch {
      return null;
    }
    const host = u.hostname.replace(/^(www|m)\./, "");
    let id = null;
    if (host === "youtu.be") {
      id = u.pathname.slice(1).split("/")[0];
    } else if (host === "youtube.com") {
      if (u.pathname === "/watch") {
        id = u.searchParams.get("v");
      } else {
        const m = u.pathname.match(/^\/(shorts|live|embed)\/([^/?#]+)/);
        if (m) id = m[2];
      }
    }
    if (!id || !/^[\w-]{11}$/.test(id)) return null;

    const t = u.searchParams.get("t") || u.searchParams.get("start");
    let url = `https://www.youtube.com/watch?v=${id}`;
    if (t) url += `&t=${encodeURIComponent(t)}`;
    return { videoId: id, url };
  },

  thumbnail(videoId) {
    return `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;
  },

  /** User settings (storage.local key `settings`). Day counts of 0 mean off. */
  DEFAULT_SETTINGS: {
    freshCount: 5, // how many of the newest entries get the freshness glow (0–20)
    staleDays: 10, // entries older than this look faded (0–60, below cleanupDays)
    cleanupDays: 30, // entries older than this are removed at browser startup (0–60)
    side: "left", // which window edge the panel lives on: "left" | "right"
  },

  /** Stored settings merged over the defaults, with out-of-range values clamped. */
  settings(stored) {
    const s = { ...TQ.DEFAULT_SETTINGS, ...(stored || {}) };
    const clamp = (v, max, def) => (Number.isFinite(v) ? Math.min(max, Math.max(0, Math.round(v))) : def);
    s.freshCount = clamp(s.freshCount, 20, TQ.DEFAULT_SETTINGS.freshCount);
    s.cleanupDays = clamp(s.cleanupDays, 60, TQ.DEFAULT_SETTINGS.cleanupDays);
    s.staleDays = clamp(s.staleDays, TQ.maxStaleDays(s.cleanupDays), TQ.DEFAULT_SETTINGS.staleDays);
    if (s.side !== "right") s.side = "left";
    return s;
  },

  /** When an entry's age counts from: when it was added, or when "Keep" was
   *  last clicked on it, whichever is later. Drives fading and auto-removal. */
  ageStart(item) {
    return Math.max(item.addedAt ?? 0, item.keptAt ?? 0);
  },

  /** Fading must start before removal: at most cleanupDays − 1 (or 60 if cleanup is off). */
  maxStaleDays(cleanupDays) {
    return cleanupDays > 0 ? Math.min(60, cleanupDays - 1) : 60;
  },
};
