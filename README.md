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
| Push the mouse against the **left edge** (or the right one, see Settings) of a YouTube page | Queue panel slides in over the page; it closes when the mouse leaves it |
| **Pin** button in the panel | Keep it open until unpinned or Esc |
| Toolbar button or **Alt+Shift+Q** | Toggle the panel (opens pinned, search focused). On a non-YouTube tab: jump to the player tab |
| Click an item in the panel | Play it in this tab |
| Drag items | Reorder |
| Middle-click an item / ✕ (on hover) | Remove. Like closing a tab: if it's the video this tab is showing, the tab switches to the next item (or the previous one, if it was last), or to the YouTube home page if the queue is now empty |
| Move-to-top button (on hover) | Move to top |
| Copy button (on hover) | Copy the video's link |
| Clock button (on hover, faded entries only) | **Keep**: the video's age counts from now, so it stops looking faded and isn't auto-removed. It doesn't get the "new" glow |
| Home icon in the title bar | Go to the YouTube home page in this tab |
| Cog in the title bar | Open the settings (see below) |
| Undo / redo arrows in the title bar | Undo or redo queue changes (adding, removing, reordering, clearing, gathering); up to 50 steps, kept until the browser closes |
| Opening the panel | The list centers on the video this tab is on, if it's queued, and highlights it (this follows Back/Forward and links inside YouTube) |
| Paste a YouTube link in the search box + Enter | Add it |
| **Done & next** | Remove the current video and play the next one |
| **Gather tabs** | Queue the videos from all other YouTube tabs (all windows, in tab order, resuming where each was) and close them. Non-video YouTube tabs are just closed. The current tab stays; pinned tabs are left alone |

**Player tab:** whichever YouTube tab you play something from becomes the player tab.
When a queued video ends there, it is removed from the queue and the next one starts.

**Where new videos go:** a video added from the page of a queued video is placed right
after that video and after the videos already added from it (and from those, and so
on), like tab-tree extensions do, so related videos stay together. Videos added from
anywhere else go to the end. Removing an entry hands its "children" to its own parent.

**Age:** the 5 most recently added entries have a red glow along their outer edge,
strongest for the newest. Entries added more than 10 days ago look faded, and entries older than 30 days
are removed when the browser starts (except one that's playing). That removal can be
undone like any other change. Fading and removal count from when an entry was added
or last kept (clock button), whichever is later; the glow only marks newly added
entries. All three numbers can be changed in Settings.

**Settings** (cog in the title bar; they slide out under it and are saved right away):

| Setting | Range | Default |
| --- | --- | --- |
| Highlight newest | 0 (off) to 20 entries | 5 |
| Fade after | 0 (off) to 60 days, and below "Remove after" | 10 days |
| Remove after | 0 (off) to 60 days, checked at browser startup | 30 days |
| Panel side | Left or right | Left |

On the right side, the panel opens from the right window edge (or just inside the
page's scrollbar), its title bar is mirrored, the freshness glow moves to the entries'
left edge and the current-video bar to their right edge, and the "caught" glow flashes
on the right.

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

## Installing permanently (signed, unlisted)

The extension is signed by Mozilla as an **unlisted** add-on: it is never published on
addons.mozilla.org (AMO), but the signed `.xpi` installs in any Firefox or Waterfox with
the normal signature checks left on.

### One-time setup

1. Sign in at https://addons.mozilla.org (a Firefox account) and open the API key page:
   https://addons.mozilla.org/developers/addon/api/key/. To get there by menus, click
   **Developer Hub** in the top bar, then use the Developer Hub's own **Tools** menu,
   not the one under your account name. On first visit, AMO may ask you to accept the
   developer agreement. Then generate credentials: a *JWT issuer* (API key) and a
   *JWT secret*.
2. Save them as user environment variables. web-ext reads them automatically, and
   they stay out of the repo:

   ```powershell
   [Environment]::SetEnvironmentVariable("WEB_EXT_API_KEY", "user:12345:678", "User")
   [Environment]::SetEnvironmentVariable("WEB_EXT_API_SECRET", "<your secret>", "User")
   ```

   Open a new terminal afterwards so it picks them up.

### Automatic updates

Installed copies update themselves from this GitHub repository. The manifest's
`gecko.update_url` points to [`updates.json`](updates.json) on the `master` branch,
which lists every version with a download link to its signed `.xpi`, attached to a
GitHub release. Firefox and Waterfox check about once a day; to check right away, use
`about:addons` → gear icon → **Check for Updates**. The repository must stay public,
because update checks don't log in.

### Releasing a version

Commit your changes, then run one command:

```powershell
npm run release -- minor
```

The argument sets the new version: `patch`, `minor`, `major`, or an exact one like
`0.3.0`. Leave it out to release the version already in the manifest. AMO rejects a
version number it has signed before.

The script then:
1. updates the version in `src/manifest.json` and `package.json`;
2. refuses to continue if anything else is uncommitted, so the build matches a commit;
3. lints, signs on AMO (usually a few minutes) and saves `dist/tubequeue-<version>.xpi`;
4. adds the version, download link and SHA-256 hash to `updates.json`;
5. commits "Release <version>" and pushes;
6. creates the GitHub release `v<version>` with the `.xpi` attached, using the
   [GitHub CLI](https://cli.github.com/) (`gh`, logged in with `gh auth login`).
   Without it, the script prints a link for doing this step by hand;
7. checks that the public download link serves exactly that file.

Every step is skipped if it's already done, so if something fails, fix it and rerun
the same command (without the version argument) to finish.

### First install on a machine

`about:addons` → gear icon → **Install Add-on From File…** → pick the `.xpi` from a
GitHub release (0.2.0 or later). Versions before 0.2.0 have no update link, so a
0.1.0 install has to be replaced by hand once. Installing over it keeps the queue.

**The add-on ID** (`browser_specific_settings.gecko.id` in the manifest) must never
change. The queue is stored under it, and both AMO and the update check identify the
add-on by it.

## Scripts

- `npm start` runs the extension in a temporary Waterfox profile with live reload
- `npm run lint` checks the extension with Mozilla's linter (self-hosted rules)
- `npm run build` creates an unsigned zip in `dist/`
- `npm run sign` only signs on AMO (unlisted) and downloads the `.xpi` into `dist/`
- `npm run release -- <patch|minor|major|x.y.z>` releases a new version end to end (see above)
