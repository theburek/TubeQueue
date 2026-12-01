// Release a new version for self-hosted automatic updates.
//
//   npm run release              sign the current manifest version on AMO (unlisted),
//                                download it as dist/tubequeue-<version>.xpi, then add
//                                it to updates.json. Safe to rerun: a version already
//                                submitted to AMO is picked up instead of re-uploaded.
//   npm run release -- --skip-sign
//                                use dist/tubequeue-<version>.xpi as is, without contacting AMO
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

const manifest = JSON.parse(readFileSync(join(ROOT, "src", "manifest.json"), "utf8"));
const { version } = manifest;
const id = manifest.browser_specific_settings.gecko.id;
const tag = `v${version}`;
const xpiName = `tubequeue-${version}.xpi`;
const xpiPath = join(DIST, xpiName);
const updateLink = `https://github.com/${REPO}/releases/download/${tag}/${xpiName}`;

function fail(msg) {
  console.error(`\n✖ ${msg}\n`);
  process.exit(1);
}

// ---------- 1. sanity checks ----------

const updates = existsSync(UPDATES)
  ? JSON.parse(readFileSync(UPDATES, "utf8"))
  : { addons: { [id]: { updates: [] } } };
updates.addons[id] ??= { updates: [] };
const entries = updates.addons[id].updates;

if (entries.some((u) => u.version === version)) {
  fail(`Version ${version} is already in updates.json. Bump "version" in src/manifest.json first.`);
}
if (!manifest.browser_specific_settings.gecko.update_url) {
  fail("src/manifest.json has no gecko.update_url, so installed copies would never see this update.");
}

// ---------- 2. AMO API (for waiting on approval and downloading) ----------
// web-ext only uploads here (--approval-timeout 0). Its approval polling signs every
// request with a token valid for exactly AMO's 300 s maximum, which AMO sometimes
// rejects ("JWT exp (expiration) is too long") when its clock is a fraction of a
// second behind ours. Our requests use 60 s tokens. Doing this ourselves also lets a
// rerun pick up a version that was already submitted.

const AMO_API = "https://addons.mozilla.org/api/v5/addons/";
const { WEB_EXT_API_KEY: apiKey, WEB_EXT_API_SECRET: apiSecret } = process.env;

function b64url(data) {
  return Buffer.from(data).toString("base64url");
}

function authHeader() {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64url(
    JSON.stringify({ iss: apiKey, jti: randomUUID(), iat: now, exp: now + 60 })
  );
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
  process.stdout.write("Waiting for AMO approval");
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

// ---------- 3. sign: upload if needed, wait, download ----------

if (!existsSync(xpiPath)) {
  if (process.argv.includes("--skip-sign")) {
    fail(`--skip-sign given, but dist/${xpiName} doesn't exist.`);
  }
  if (!apiKey || !apiSecret) {
    fail("WEB_EXT_API_KEY / WEB_EXT_API_SECRET are not set (see README → One-time setup).");
  }

  if (await findAmoVersion()) {
    console.log(`${version} was already submitted to AMO; picking it up.`);
  } else {
    console.log(`Uploading ${version} to AMO (unlisted)…`);
    const r = spawnSync("npx", ["web-ext", "sign", "--approval-timeout", "0"], {
      cwd: ROOT,
      stdio: "inherit",
      shell: true,
    });
    // A failure here may still have created the version (e.g. a late network error),
    // so look it up before giving up.
    if (r.status !== 0 && !(await findAmoVersion())) fail("Upload failed (see output above).");
  }

  const fileUrl = await waitForSignedFile();
  const r = await amo(fileUrl);
  if (!r) fail(`Signed file not found at ${fileUrl}`);
  mkdirSync(DIST, { recursive: true });
  writeFileSync(xpiPath, Buffer.from(await r.arrayBuffer()));
  console.log(`Downloaded ${fileUrl}`);
}

// ---------- 4. add to updates.json ----------

const hash = createHash("sha256").update(readFileSync(xpiPath)).digest("hex");
entries.push({ version, update_link: updateLink, update_hash: `sha256:${hash}` });
writeFileSync(UPDATES, JSON.stringify(updates, null, 2) + "\n");

// ---------- 5. what's left (manual, without the gh CLI) ----------

console.log(`
✔ Signed:        dist/${xpiName}
✔ updates.json:  added ${version}

To finish the release:

  1. Commit and push (the changes for this version, plus updates.json):
       git add -A
       git commit -m "Release ${version}"
       git push

  2. Right after that, create the GitHub release and attach the .xpi:
       https://github.com/${REPO}/releases/new?tag=${tag}&title=${tag}
     Drag in dist/${xpiName} and click "Publish release".
     (Until the file is uploaded, a copy that checks for updates just fails
     quietly and tries again at its next check.)

Installed copies pick it up within a day, or right away via
about:addons → gear icon → Check for Updates.
`);
