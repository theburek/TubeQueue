// Release a version for self-hosted automatic updates, end to end.
//
//   npm run release -- 0.3.0      set the version (manifest + package.json) and release it
//   npm run release -- minor      same, bumping patch / minor / major
//   npm run release               release the version currently in the manifest
//   npm run release -- --skip-sign
//                                 use dist/tubequeue-<version>.xpi as is, without AMO
//
// Steps, each skipped if already done, so rerunning finishes a half-done release:
//   1. set the version (if given)
//   2. require a clean git tree, so the build matches a commit
//   3. sign on AMO (unlisted) and download dist/tubequeue-<version>.xpi
//   4. add the version, its download link and SHA-256 to updates.json
//   5. commit "Release <version>" and push
//   6. create GitHub release v<version> with the .xpi attached (needs the GitHub
//      CLI, `gh`, installed and logged in; otherwise prints how to do it by hand)
//   7. check the public download link serves exactly this file
//
// Installed copies check updates.json (manifest -> gecko.update_url) about once a
// day and install newer versions from the GitHub release download link.

import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "theburek/TubeQueue";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(ROOT, "dist");
const UPDATES = join(ROOT, "updates.json");
const MANIFEST = join(ROOT, "src", "manifest.json");
const PACKAGE = join(ROOT, "package.json");
const RELEASE_FILES = ["src/manifest.json", "package.json", "updates.json"];

const args = process.argv.slice(2);
const skipSign = args.includes("--skip-sign");
const versionArg = args.find((a) => !a.startsWith("--"));

function fail(msg) {
  console.error(`\n✖ ${msg}\n`);
  process.exit(1);
}

function step(msg) {
  console.log(`\n▸ ${msg}`);
}

/** Run a command (no shell); returns { status, out, err }. With inherit, output goes to the console. */
function run(cmd, cmdArgs, { inherit = false } = {}) {
  const r = spawnSync(cmd, cmdArgs, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: inherit ? "inherit" : "pipe",
  });
  // trimEnd only: `git status --porcelain` lines start with a significant space.
  return { status: r.error ? -1 : r.status, out: (r.stdout || "").trimEnd(), err: (r.stderr || "").trim() };
}

/** Run the project's web-ext directly with Node (npx would need a shell on Windows). */
const WEB_EXT = join(ROOT, "node_modules", "web-ext", "bin", "web-ext.js");
function webExt(...a) {
  return run(process.execPath, [WEB_EXT, ...a], { inherit: true });
}

function git(...a) {
  const r = run("git", a);
  if (r.status !== 0) fail(`git ${a.join(" ")} failed:\n${r.err}`);
  return r.out;
}

// ---------- 1. version ----------

let manifestText = readFileSync(MANIFEST, "utf8");
let manifest = JSON.parse(manifestText);

function bump(current, kind) {
  const [maj, min, pat] = current.split(".").map(Number);
  if (kind === "major") return `${maj + 1}.0.0`;
  if (kind === "minor") return `${maj}.${min + 1}.0`;
  if (kind === "patch") return `${maj}.${min}.${pat + 1}`;
  return kind;
}

/** Replace the top-level "version" value without reformatting the file. */
function setVersionIn(path, text, newVersion) {
  const updated = text.replace(/("version"\s*:\s*")[^"]*(")/, `$1${newVersion}$2`);
  writeFileSync(path, updated);
  return updated;
}

if (versionArg) {
  const target = bump(manifest.version, versionArg);
  if (!/^\d+\.\d+\.\d+$/.test(target)) {
    fail(`"${versionArg}" isn't a version (like 0.3.0) or patch / minor / major.`);
  }
  if (target !== manifest.version) {
    step(`Setting version ${manifest.version} → ${target}`);
    manifestText = setVersionIn(MANIFEST, manifestText, target);
    setVersionIn(PACKAGE, readFileSync(PACKAGE, "utf8"), target);
    manifest = JSON.parse(manifestText);
  }
}

const { version } = manifest;
const id = manifest.browser_specific_settings.gecko.id;
const tag = `v${version}`;
const xpiName = `tubequeue-${version}.xpi`;
const xpiPath = join(DIST, xpiName);
const updateLink = `https://github.com/${REPO}/releases/download/${tag}/${xpiName}`;

if (!manifest.browser_specific_settings.gecko.update_url) {
  fail("src/manifest.json has no gecko.update_url, so installed copies would never see this update.");
}

// ---------- 2. clean tree ----------

const dirty = git("status", "--porcelain")
  .split("\n")
  .filter(Boolean)
  .map((line) => line.slice(3).replace(/^"|"$/g, ""))
  .filter((path) => !RELEASE_FILES.includes(path));
if (dirty.length) {
  fail(
    `Uncommitted changes (the build would include them, but the release commit wouldn't):\n  ` +
      dirty.join("\n  ") +
      `\nCommit or stash them first.`
  );
}

const updates = existsSync(UPDATES)
  ? JSON.parse(readFileSync(UPDATES, "utf8"))
  : { addons: { [id]: { updates: [] } } };
updates.addons[id] ??= { updates: [] };
const entries = updates.addons[id].updates;
const existingEntry = entries.find((u) => u.version === version);

console.log(`Releasing TubeQueue ${version}`);

// ---------- 3. sign on AMO ----------
// web-ext only uploads (--approval-timeout 0). Its approval polling signs every
// request with a token valid for exactly AMO's 300 s maximum, which AMO sometimes
// rejects ("JWT exp (expiration) is too long") when its clock is a fraction of a
// second behind ours. Our requests use 60 s tokens. Doing this ourselves also lets a
// rerun pick up a version that was already submitted.

const AMO_API = "https://addons.mozilla.org/api/v5/addons/";
const { WEB_EXT_API_KEY: apiKey, WEB_EXT_API_SECRET: apiSecret } = process.env;

function authHeader() {
  const now = Math.floor(Date.now() / 1000);
  const b64url = (data) => Buffer.from(data).toString("base64url");
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iss: apiKey, jti: randomUUID(), iat: now, exp: now + 60 }));
  const sig = createHmac("sha256", apiSecret).update(`${header}.${payload}`).digest("base64url");
  return `JWT ${header}.${payload}.${sig}`;
}

async function amo(url) {
  const r = await fetch(url, {
    headers: { Authorization: authHeader(), Accept: "application/json", "User-Agent": "tubequeue-release" },
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${r.status} ${r.statusText} for ${url}: ${await r.text()}`);
  return r;
}

/** This version's AMO record ({ id, version, file: { status, url } }), or null. */
async function findAmoVersion() {
  let url = `${AMO_API}addon/${encodeURIComponent(id)}/versions/?filter=all_with_unlisted&page_size=50`;
  while (url) {
    const r = await amo(url);
    if (!r) return null; // add-on unknown to AMO
    const page = await r.json();
    const hit = page.results.find((v) => v.version === version);
    if (hit) return hit;
    url = page.next;
  }
  return null;
}

async function waitForSignedFile() {
  const deadline = Date.now() + 15 * 60 * 1000;
  process.stdout.write("  Waiting for AMO approval");
  for (;;) {
    const v = await findAmoVersion();
    if (v?.file?.status === "public" && v.file.url) {
      console.log(" ✔");
      return v.file.url;
    }
    if (v?.file?.status === "disabled") fail(`AMO rejected ${version}. Check the add-on in the Developer Hub.`);
    if (Date.now() > deadline) fail("Timed out waiting for AMO approval. Rerun later to pick it up.");
    process.stdout.write(".");
    await new Promise((res) => setTimeout(res, 5000));
  }
}

if (existsSync(xpiPath)) {
  step(`Signed file already in dist/${xpiName}`);
} else {
  if (skipSign) fail(`--skip-sign given, but dist/${xpiName} doesn't exist.`);
  if (!apiKey || !apiSecret) {
    fail("WEB_EXT_API_KEY / WEB_EXT_API_SECRET are not set (see README → One-time setup).");
  }
  step("Signing on AMO (unlisted)");
  if (await findAmoVersion()) {
    console.log(`  ${version} was already submitted to AMO; picking it up.`);
  } else {
    if (existingEntry) fail(`updates.json lists ${version}, but AMO has no such version.`);
    const lint = webExt("lint");
    if (lint.status !== 0) fail("Lint failed; not uploading.");
    const r = webExt("sign", "--approval-timeout", "0");
    // A failure here may still have created the version (e.g. a late network error),
    // so look it up before giving up.
    if (r.status !== 0 && !(await findAmoVersion())) fail("Upload failed (see output above).");
  }
  const fileUrl = await waitForSignedFile();
  const r = await amo(fileUrl);
  if (!r) fail(`Signed file not found at ${fileUrl}`);
  mkdirSync(DIST, { recursive: true });
  writeFileSync(xpiPath, Buffer.from(await r.arrayBuffer()));
  console.log(`  Downloaded to dist/${xpiName}`);
}

const xpiBytes = readFileSync(xpiPath);
const hash = `sha256:${createHash("sha256").update(xpiBytes).digest("hex")}`;

// ---------- 4. updates.json ----------

if (existingEntry) {
  if (existingEntry.update_hash !== hash) {
    fail(`updates.json has a different hash for ${version} than dist/${xpiName}.`);
  }
  step(`updates.json already lists ${version}`);
} else {
  step(`Adding ${version} to updates.json`);
  entries.push({ version, update_link: updateLink, update_hash: hash });
  writeFileSync(UPDATES, JSON.stringify(updates, null, 2) + "\n");
}

// ---------- 5. commit and push ----------

if (git("status", "--porcelain", "--", ...RELEASE_FILES)) {
  step(`Committing "Release ${version}"`);
  git("add", "--", ...RELEASE_FILES);
  git("commit", "-q", "-m", `Release ${version}`);
}
const ahead = run("git", ["rev-list", "--count", "@{u}..HEAD"]);
if (ahead.status !== 0 || ahead.out !== "0") {
  step("Pushing");
  const p = run("git", ["push"], { inherit: true });
  if (p.status !== 0) fail("git push failed.");
}

// ---------- 6. GitHub release ----------

const ghReady = run("gh", ["auth", "status"]).status === 0;
let manual = false;
if (ghReady) {
  const view = run("gh", ["release", "view", tag, "--repo", REPO, "--json", "assets", "-q", ".assets[].name"]);
  if (view.status !== 0) {
    step(`Creating GitHub release ${tag}`);
    const sha = git("rev-parse", "HEAD");
    const c = run(
      "gh",
      ["release", "create", tag, xpiPath, "--repo", REPO, "--target", sha, "--title", tag, "--notes", `TubeQueue ${version}`],
      { inherit: true }
    );
    if (c.status !== 0) fail("gh release create failed.");
  } else if (!view.out.split("\n").includes(xpiName)) {
    step(`Attaching ${xpiName} to existing release ${tag}`);
    const u = run("gh", ["release", "upload", tag, xpiPath, "--repo", REPO], { inherit: true });
    if (u.status !== 0) fail("gh release upload failed.");
  } else {
    step(`GitHub release ${tag} already has ${xpiName}`);
  }
} else {
  manual = true;
}

// ---------- 7. check the public download ----------

async function publicFileMatches() {
  try {
    const r = await fetch(updateLink, { redirect: "follow" });
    if (!r.ok) return false;
    return Buffer.from(await r.arrayBuffer()).equals(xpiBytes);
  } catch {
    return false;
  }
}

if (await publicFileMatches()) {
  step("Public download link serves this exact file ✔");
  console.log(`
Released ${version}. Installed copies pick it up within a day, or right away via
about:addons → gear icon → Check for Updates.
`);
} else if (manual) {
  console.log(`
One step left (the GitHub CLI isn't installed or logged in):
  Create the GitHub release and attach the .xpi:
    https://github.com/${REPO}/releases/new?tag=${tag}&title=${tag}
  Drop dist/${xpiName} into "Attach binaries" (below the description) and
  click "Publish release". Then rerun this command to verify.
`);
} else {
  fail(`The release exists, but ${updateLink} doesn't serve this file (yet). Rerun to check again.`);
}
