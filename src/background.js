/* global TQ */
// Background (event page). The UI lives in the page (overlay.js); this script
// owns all writes to the queue so concurrent
// requests (e.g. rapid middle-clicks) can't overwrite each other.
//
// storage.local:   { queue: Item[], currentId: string|null, intercept: boolean,
//                    progress: { [videoId]: { time, duration, at } },
//                    history: { undo: number, redo: number } }
// storage.session: { playerTabId: number, undoStack: Item[][], redoStack: Item[][] }
//                  (forgotten on browser restart)
//
// Item = { id, videoId, url, title, channel, addedAt, keptAt?, parentId }
// keptAt: last time "Keep" was clicked; fading and auto-removal count from the
// later of addedAt and keptAt (TQ.ageStart).
// `parentId` links an item to the queued video whose page it was opened from,
// forming a tree like tab-tree extensions do; new children go after their
// parent's existing descendants, so related videos cluster together.
// `progress` is kept in its own key (not on items) because it is written every
// few seconds while watching; the panel can then update just the bars instead
// of re-rendering the whole list. Positions are only recorded for queued videos,
// but kept for a while after removal, so undoing a removal (or re-adding a
// video) doesn't lose the position.
// `history` only holds the undo/redo stack sizes, for the panel's buttons
// (content scripts can't read storage.session).

const DEFAULTS = { queue: [], currentId: null, intercept: true, progress: {} };
const PROGRESS_LIMIT = 500; // positions kept, counting removed videos
const HISTORY_LIMIT = 50; // undo steps

/** Keep at most PROGRESS_LIMIT positions, dropping those of no-longer-queued
 *  videos, least recently watched first. Returns true if any were dropped. */
function pruneProgress(state) {
  const ids = Object.keys(state.progress);
  if (ids.length <= PROGRESS_LIMIT) return false;
  const queued = new Set(state.queue.map((i) => i.videoId));
  const stale = ids
    .filter((id) => !queued.has(id))
    .sort((a, b) => (state.progress[a].at ?? 0) - (state.progress[b].at ?? 0));
  for (const id of stale.slice(0, ids.length - PROGRESS_LIMIT)) delete state.progress[id];
  return true;
}

// ---------- serialized state mutation ----------

let lock = Promise.resolve();
function withLock(fn) {
  const run = lock.then(fn);
  lock = run.catch(() => {});
  return run;
}

/** Identity of the queue's contents and order (ignores titles etc.). */
const shape = (queue) => queue.map((i) => i.id).join(",");

/** After items were removed, point their children at the nearest surviving
 *  ancestor (like closing a tab in a tab tree), so clusters stay connected. */
function reparentOrphans(before, queue) {
  const present = new Set(queue.map((i) => i.id));
  const parentOf = new Map(before.map((i) => [i.id, i.parentId ?? null]));
  for (const item of queue) {
    let p = item.parentId ?? null;
    const seen = new Set();
    while (p && !present.has(p) && !seen.has(p)) {
      seen.add(p);
      p = parentOf.get(p) ?? null;
    }
    item.parentId = p && present.has(p) ? p : null;
  }
}

/** Run fn(state) under the lock, then persist queue/currentId. If the queue
 *  gained, lost or reordered items, the previous queue becomes an undo step.
 *  (Title lookups and playing don't change the shape, so they don't.) */
function mutate(fn) {
  return withLock(async () => {
    const state = await browser.storage.local.get(DEFAULTS);
    const before = structuredClone(state.queue);
    const result = (await fn(state)) || {};
    reparentOrphans(before, state.queue);
    await browser.storage.local.set({ queue: state.queue, currentId: state.currentId });
    if (shape(before) !== shape(state.queue)) await pushHistory(before);
    return result;
  });
}

// ---------- undo / redo ----------

async function getStacks() {
  return browser.storage.session.get({ undoStack: [], redoStack: [] });
}

async function saveStacks({ undoStack, redoStack }) {
  await browser.storage.session.set({ undoStack, redoStack });
  await browser.storage.local.set({ history: { undo: undoStack.length, redo: redoStack.length } });
}

/** Record `previous` as an undo step; a new change clears the redo stack. Call under the lock. */
async function pushHistory(previous) {
  const stacks = await getStacks();
  stacks.undoStack.push(previous);
  if (stacks.undoStack.length > HISTORY_LIMIT) stacks.undoStack.shift();
  stacks.redoStack = [];
  await saveStacks(stacks);
}

/** Undo (from = "undoStack") or redo (from = "redoStack") one queue change. */
function stepHistory(from) {
  const to = from === "undoStack" ? "redoStack" : "undoStack";
  return withLock(async () => {
    const stacks = await getStacks();
    const target = stacks[from].pop();
    if (!target) return;
    const state = await browser.storage.local.get(DEFAULTS);
    stacks[to].push(state.queue);

    // Snapshots may predate a title lookup: keep the newest known title/channel.
    const known = new Map(state.queue.map((i) => [i.videoId, i]));
    for (const item of target) {
      const k = known.get(item.videoId);
      if (k) {
        item.title ??= k.title;
        item.channel ??= k.channel;
      }
    }
    const currentId = target.some((i) => i.id === state.currentId) ? state.currentId : null;

    await browser.storage.local.set({ queue: target, currentId });
    await saveStacks(stacks);
    for (const item of target) if (!item.title) fetchMeta(item.videoId);
  });
}

// ---------- queue maintenance ----------

const DAY_MS = 24 * 60 * 60 * 1000;

/** Give entries without an `addedAt` the current time, and (at startup) remove
 *  entries older than the "remove after" setting (off when 0). The removal is a
 *  normal, undoable change. */
async function maintainQueue({ removeOld }) {
  const now = Date.now();
  const { settings } = await browser.storage.local.get("settings");
  const { cleanupDays } = TQ.settings(settings);
  return mutate((s) => {
    for (const item of s.queue) item.addedAt ??= now;
    if (removeOld && cleanupDays > 0) {
      const cutoff = now - cleanupDays * DAY_MS;
      s.queue = s.queue.filter((i) => TQ.ageStart(i) >= cutoff || i.id === s.currentId);
    }
  });
}

// Undo history lives in storage.session, which a browser restart or an
// extension update clears; reset the panel's button state to match first.
browser.runtime.onStartup.addListener(async () => {
  await browser.storage.local.set({ history: { undo: 0, redo: 0 } });
  await maintainQueue({ removeOld: true });
});

/** Save playback positions ({ videoId, time, duration }[]) for queued videos.
 *  With `markCurrent` (a live report from a page that's playing it), that video
 *  also becomes the current item, however the page got there (the panel, Back,
 *  a link inside YouTube...). */
function recordProgress(entries, { markCurrent = false } = {}) {
  return withLock(async () => {
    const state = await browser.storage.local.get(DEFAULTS);
    const queued = new Set(state.queue.map((i) => i.videoId));
    if (markCurrent && entries.length === 1) {
      const item = state.queue.find((i) => i.videoId === entries[0].videoId);
      if (item && item.id !== state.currentId) {
        await browser.storage.local.set({ currentId: item.id });
      }
    }
    let changed = false;
    for (const e of entries) {
      if (!queued.has(e.videoId) || !(e.duration > 0)) continue;
      const time = Math.floor(e.time);
      const duration = Math.floor(e.duration);
      const old = state.progress[e.videoId];
      if (old && old.time === time && old.duration === duration) continue;
      state.progress[e.videoId] = { time, duration, at: Date.now() };
      changed = true;
    }
    if (changed) {
      pruneProgress(state);
      await browser.storage.local.set({ progress: state.progress });
    }
  });
}

/** URL to open an item at: its saved position, unless it was barely started or
 *  already (nearly) finished, in which case from the start. */
function resumeUrl(item, progress) {
  const p = progress[item.videoId];
  if (!p) return item.url;
  const base = `https://www.youtube.com/watch?v=${item.videoId}`;
  if (p.time < 5 || p.time > p.duration - 10) return base;
  return `${base}&t=${p.time}s`;
}

// ---------- queue operations ----------

/** True if `item` is a descendant of the item with id `ancestorId`. */
function isDescendant(item, ancestorId, byId) {
  const seen = new Set();
  let p = item.parentId;
  while (p && !seen.has(p)) {
    if (p === ancestorId) return true;
    seen.add(p);
    p = byId.get(p)?.parentId;
  }
  return false;
}

/** Where a new child of `parent` goes: after the parent and after any of its
 *  descendants that directly follow it, so related videos stay together. */
function childInsertIndex(queue, parent) {
  const byId = new Map(queue.map((i) => [i.id, i]));
  let i = queue.indexOf(parent) + 1;
  while (i < queue.length && isDescendant(queue[i], parent.id, byId)) i++;
  return i;
}

/** Add videos in one write, skipping ones already queued. If `fromVideoId` (the
 *  video of the page they were opened from) is queued, they become its children
 *  and go after its existing descendants; otherwise they go to the end. */
async function enqueueMany(rawUrls, { fromVideoId = null } = {}) {
  const videos = rawUrls.map((u) => TQ.parseVideo(u)).filter(Boolean);
  const { added, count } = await mutate((s) => {
    const have = new Set(s.queue.map((i) => i.videoId));
    const parent = fromVideoId ? s.queue.find((i) => i.videoId === fromVideoId) : null;
    const added = [];
    for (const v of videos) {
      if (have.has(v.videoId)) continue;
      have.add(v.videoId);
      const item = {
        id: crypto.randomUUID(),
        videoId: v.videoId,
        url: v.url,
        title: null,
        channel: null,
        addedAt: Date.now(),
        parentId: parent?.id ?? null,
      };
      if (parent) s.queue.splice(childInsertIndex(s.queue, parent), 0, item);
      else s.queue.push(item);
      added.push(v.videoId);
    }
    return { added, count: s.queue.length };
  });
  added.forEach(fetchMeta); // fire and forget
  return { valid: videos.length, added: added.length, count };
}

async function enqueue(rawUrl, fromVideoId = null) {
  const r = await enqueueMany([rawUrl], { fromVideoId });
  if (!r.valid) return { ok: false, reason: "not-a-video" };
  return { ok: true, duplicate: r.added === 0, count: r.count };
}

// Regular YouTube pages only: music.youtube.com, studio.youtube.com etc. are left alone.
const YT_PAGE_PATTERNS = ["*://www.youtube.com/*", "*://m.youtube.com/*", "*://youtube.com/*"];

/** Pull every other YouTube tab into the queue and close it. Video tabs are
 *  enqueued in tab order (resuming where you left off); non-video YouTube tabs
 *  are just closed. The tab the request came from stays open and becomes the
 *  player tab. Pinned tabs are left alone. */
async function gatherTabs(keepTabId) {
  const tabs = await browser.tabs.query({ url: YT_PAGE_PATTERNS });
  tabs.sort((a, b) => a.windowId - b.windowId || a.index - b.index);
  const others = tabs.filter((t) => t.id !== keepTabId && !t.pinned);

  const found = await Promise.all(
    others.map(async (t) => {
      const v = TQ.parseVideo(t.url);
      if (!v) return null;
      // Unloaded (discarded) tabs have no content script: they keep their URL
      // (including any &t=) and get no saved position.
      const snap = await browser.tabs.sendMessage(t.id, { type: "getPlayback" }).catch(() => null);
      return { url: v.url, snap: snap?.videoId === v.videoId ? snap : null };
    })
  );
  const videos = found.filter(Boolean);

  const r = await enqueueMany(videos.map((f) => f.url));
  await recordProgress(videos.map((f) => f.snap).filter(Boolean));
  if (others.length) await browser.tabs.remove(others.map((t) => t.id));
  if (keepTabId != null) await setPlayerTab(keepTabId);
  return { added: r.added, closed: others.length };
}

async function fetchMeta(videoId) {
  try {
    const url = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(
      `https://www.youtube.com/watch?v=${videoId}`
    )}`;
    const r = await fetch(url);
    if (!r.ok) return;
    const data = await r.json();
    await mutate((s) => {
      for (const item of s.queue) {
        if (item.videoId === videoId) {
          item.title = data.title || item.title;
          item.channel = data.author_name || item.channel;
        }
      }
    });
  } catch (e) {
    console.warn("TubeQueue: metadata fetch failed", videoId, e);
  }
}

// ---------- player tab ----------

async function getPlayerTab() {
  const { playerTabId } = await browser.storage.session.get("playerTabId");
  if (playerTabId != null) {
    try {
      return await browser.tabs.get(playerTabId);
    } catch {
      /* tab is gone */
    }
  }
  return null;
}

async function setPlayerTab(tabId) {
  await browser.storage.session.set({ playerTabId: tabId });
}

/** Open an item in a tab. `fromTabId` is the YouTube tab the request came
 *  from (the overlay lives in the page), and it becomes the player tab.
 *  Otherwise use the existing player tab, or open a new one. */
async function openInPlayer(item, fromTabId) {
  const { progress } = await browser.storage.local.get({ progress: {} });
  const url = resumeUrl(item, progress);
  let tab = null;
  if (fromTabId != null) tab = await browser.tabs.get(fromTabId).catch(() => null);
  if (!tab) tab = await getPlayerTab();
  if (tab) {
    await browser.tabs.update(tab.id, { url, active: true });
    await browser.windows.update(tab.windowId, { focused: true });
    await setPlayerTab(tab.id);
  } else {
    const created = await browser.tabs.create({ url, active: true });
    await setPlayerTab(created.id);
  }
}

async function play(id, fromTabId) {
  const item = await mutate((s) => {
    const it = s.queue.find((i) => i.id === id);
    if (it) s.currentId = it.id;
    return it ? { item: it } : {};
  });
  if (item.item) await openInPlayer(item.item, fromTabId);
}

/** Remove the watched item and play whatever comes after it. The watched item
 *  is the queued video `videoId` (what the tab is actually showing) if given,
 *  otherwise the stored current item. */
async function finishCurrentAndAdvance(fromTabId, videoId = null) {
  const { next } = await mutate((s) => {
    let idx = videoId ? s.queue.findIndex((i) => i.videoId === videoId) : -1;
    if (idx === -1) idx = s.queue.findIndex((i) => i.id === s.currentId);
    if (idx === -1) {
      // Nothing playing: start from the top.
      s.currentId = s.queue[0]?.id ?? null;
      return { next: s.queue[0] };
    }
    s.queue.splice(idx, 1);
    const nxt = s.queue[idx] ?? null;
    s.currentId = nxt ? nxt.id : null;
    return { next: nxt };
  });
  if (next) await openInPlayer(next, fromTabId);
}

/** Remove an item. Works like closing a tab: if the requesting tab is showing
 *  that video, it moves on to the item that took its place (or the one before,
 *  if it was last), or to the YouTube home page if the queue is now empty. */
async function removeItem(id, tabId, pageVideoId) {
  const { removed, neighbour } = await mutate((s) => {
    const idx = s.queue.findIndex((i) => i.id === id);
    if (idx === -1) return {};
    const [removed] = s.queue.splice(idx, 1);
    if (s.currentId === id) s.currentId = null;
    return { removed, neighbour: s.queue[idx] ?? s.queue[idx - 1] ?? null };
  });
  if (!removed || tabId == null || removed.videoId !== pageVideoId) return;

  if (neighbour) {
    await play(neighbour.id, tabId);
  } else {
    await browser.tabs.update(tabId, { url: "https://www.youtube.com/" });
  }
}

async function onVideoEnded(videoId, tabId) {
  const player = await getPlayerTab();
  if (!player || player.id !== tabId) return; // only the player tab auto-advances
  const { queue } = await browser.storage.local.get(DEFAULTS);
  if (!queue.some((i) => i.videoId === videoId)) return; // a video that isn't queued
  await finishCurrentAndAdvance(tabId, videoId);
}

// ---------- messaging ----------

browser.runtime.onMessage.addListener((msg, sender) => {
  switch (msg?.type) {
    case "enqueue":
      return enqueue(msg.url, msg.fromVideoId ?? null);
    case "progress":
      return recordProgress([msg], { markCurrent: true });
    case "ended":
      return onVideoEnded(msg.videoId, sender.tab?.id);
    case "play":
      return play(msg.id, sender.tab?.id);
    case "next":
      return finishCurrentAndAdvance(sender.tab?.id, msg.pageVideoId ?? null);
    case "gather":
      return gatherTabs(sender.tab?.id);
    case "copyText":
      return navigator.clipboard.writeText(msg.text).then(
        () => true,
        (err) => (console.warn("TubeQueue: clipboard write failed", err), false)
      );
    case "remove":
      return removeItem(msg.id, sender.tab?.id, msg.pageVideoId);
    case "moveToTop":
      return mutate((s) => {
        const idx = s.queue.findIndex((i) => i.id === msg.id);
        if (idx > 0) s.queue.unshift(...s.queue.splice(idx, 1));
      });
    case "reorder":
      return mutate((s) => {
        const byId = new Map(s.queue.map((i) => [i.id, i]));
        const ordered = msg.ids.map((id) => byId.get(id)).filter(Boolean);
        const rest = s.queue.filter((i) => !msg.ids.includes(i.id)); // added meanwhile
        s.queue = [...ordered, ...rest];
      });
    case "keep": // restart the entry's age, so it stops looking old and isn't auto-removed
      return mutate((s) => {
        const item = s.queue.find((i) => i.id === msg.id);
        if (item) item.keptAt = Date.now();
      });
    case "undo":
      return stepHistory("undoStack");
    case "redo":
      return stepHistory("redoStack");
    case "clear":
      return mutate((s) => {
        s.queue = [];
        s.currentId = null;
      });
    default:
      return undefined;
  }
});

// ---------- toolbar button, context menu, tab cleanup ----------

/** Toggle the in-page panel in the active tab. On a non-YouTube tab (no content
 *  script to answer), jump to the player tab, or open YouTube. */
async function toggleOverlay() {
  const [active] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
  try {
    if (active && (await browser.tabs.sendMessage(active.id, { type: "toggleOverlay" }))) return;
  } catch {
    /* not a YouTube page */
  }
  const player = await getPlayerTab();
  if (player) {
    await browser.tabs.update(player.id, { active: true });
    await browser.windows.update(player.windowId, { focused: true });
  } else {
    await browser.tabs.create({ url: "https://www.youtube.com/" });
  }
}

browser.action.onClicked.addListener(toggleOverlay);
browser.commands.onCommand.addListener((cmd) => {
  if (cmd === "toggle-overlay") toggleOverlay();
});

browser.runtime.onInstalled.addListener(() => {
  browser.storage.local.set({ history: { undo: 0, redo: 0 } }); // session (and its history) was cleared
  maintainQueue({ removeOld: false }); // backfill timestamps for entries from older versions
  browser.menus.create({
    id: "tq-add-link",
    title: "Add to TubeQueue",
    contexts: ["link"],
    targetUrlPatterns: ["*://*.youtube.com/*", "*://youtu.be/*"],
  });
});

browser.menus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "tq-add-link" || !info.linkUrl) return;
  // tab.url is readable for YouTube tabs (host permission); elsewhere it's undefined.
  const r = await enqueue(info.linkUrl, TQ.parseVideo(tab?.url ?? "")?.videoId ?? null);
  // Glow on the page it was added from, if that's a YouTube page (others have no content script).
  if (r.ok && !r.duplicate && tab?.id != null) {
    browser.tabs.sendMessage(tab.id, { type: "flash" }).catch(() => {});
  }
});

browser.tabs.onRemoved.addListener(async (tabId) => {
  const { playerTabId } = await browser.storage.session.get("playerTabId");
  if (playerTabId === tabId) await browser.storage.session.remove("playerTabId");
});
