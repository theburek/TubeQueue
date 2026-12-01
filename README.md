# TubeQueue

A Firefox extension that collapses your YouTube tabs into one queue.
Middle-click (or Ctrl+click) a video on YouTube and it goes into the queue instead of a new tab.

## Running it

```powershell
npm install
npm start
```

`npm start` launches the browser set in `package.json` → `webExt.run.firefox` (currently
Waterfox at `C:\Program Files\Waterfox\waterfox.exe`; any Firefox-based browser works).
It uses a separate, temporary profile with the extension loaded and reloads it
automatically whenever you edit a file in `src/`. This profile is not your normal one,
so you are not signed in to YouTube there. You can sign in, or test in your own
profile instead:

1. Open `about:debugging#/runtime/this-firefox`
2. Click **Load Temporary Add-on…** and pick `src/manifest.json`
3. It stays loaded until Firefox closes. After changing code, click **Reload** there.

> If YouTube pages don't react, check `about:addons` → TubeQueue → **Permissions**
> and make sure access to youtube.com is allowed.

## Using it

| Action | Result |
| --- | --- |
| Middle-click / Ctrl+click a video link on YouTube | Added to the queue (a red glow flashes on the left edge; a message appears only if it was already queued) |
| Shift + middle-click | Opens a tab as usual (bypass) |
| Right-click a YouTube link anywhere → **Add to TubeQueue** | Added to the queue |
| Push the mouse against the **left edge** of a YouTube page | Queue panel slides in over the page; it closes when the mouse leaves it |
| **Pin** button in the panel | Keep it open until unpinned or Esc |
| Toolbar button or **Alt+Shift+Q** | Toggle the panel (opens pinned, search focused). On a non-YouTube tab: jump to the player tab |
| Click an item in the panel | Play it in this tab |
| Drag items | Reorder |
| Middle-click an item / ✕ | Remove |
| ⤒ | Move to top |
| Paste a YouTube link in the search box + Enter | Add it |
| **Done & next** | Remove the current video and play the next one |
| **Gather tabs** | Queue the videos from all other YouTube tabs (all windows, in tab order, resuming where each was) and close them. Non-video YouTube tabs are just closed. The current tab stays; pinned tabs are left alone |

**Player tab:** whichever YouTube tab you play something from becomes the player tab.
When a video ends there, it is removed from the queue and the next one starts.

**Resume:** while you watch a queued video (in any YouTube tab), its position is saved
every few seconds and on pause, seek or leaving the page. Playing it from the queue
resumes there. If it was barely started (under 5 s) or nearly finished (last 10 s),
it plays from the start. Thumbnails in the panel show a red progress bar, as YouTube
does.

**The panel doesn't depend on YouTube's page.** It is one element appended to `<html>`
with its UI inside a closed shadow root, positioned over the page. It uses no YouTube
selectors, so YouTube's CSS can't affect it and it never moves YouTube's layout. Keys
typed in its search box are kept from reaching YouTube's keyboard shortcuts.

The queue lives in `browser.storage.local`, so it survives browser restarts.

## Layout

```
src/
  manifest.json      extension definition (Manifest V3)
  background.js      owns the queue: add/remove/reorder, player tab, context menu, toolbar
  overlay.js         the in-page queue panel (shadow DOM, left-edge trigger)
  content.js         runs on youtube.com: click capture, end-of-video detection
  lib/yt.js          shared YouTube URL parsing
```

## Scripts

- `npm run lint` checks the extension with Mozilla's linter
- `npm run build` creates a zip in `dist/`, ready for signing on addons.mozilla.org
