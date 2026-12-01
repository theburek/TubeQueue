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
};
