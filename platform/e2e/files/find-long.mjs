import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

const tag = randomUUID().slice(0, 7),
  owner = as("owner");
const KiB = 1024,
  MiB = KiB * 1024;
const term = "Tide." + tag + "[1]";
const data = Buffer.alloc(8 * MiB + 65536, 32);
data.write("Coast survey\r\nStations\r\n");
const base = 256 * KiB - 1040;
const prefix = "\r\nSouth shore   ·   Marker 04\r\n08:15  Cormorants on the breakwater\r\n08:22  First measurement    ";
const first = base - 5;
data.write(prefix, first - Buffer.byteLength(prefix));
data.write(term + "    1.57 m\r\n08:35  Waves beginning to break\r\n", first);
const words = [
  "Evening survey",
  "Harbour point   ·   Marker 18",
  "",
  "16:05  Signs of erosion near the east pier",
  "16:10  Light wind, cloudy",
  "16:30  Checked water levels",
  "16:35  Gauge stable at 1.19 m",
  "16:40  Saved second measurement",
].join("\r\n");
const second = 8 * MiB + Buffer.byteLength(words) + 36;
data.write("\r\n" + words + "\r\n" + term.toLowerCase() + "    1.23 m\r\nNext visit at low tide", 8 * MiB + 32);
const file = await upload("Shore survey " + tag + ".txt", data, { space: "private" });
const code = Buffer.from("\uFEFF// Ocean observations 🌊\r\nconst gauge = '" + term + "';\r\nconst height = 1.57;\r\n");
const short = await upload("Observation " + tag + ".ts", code, { space: "private" });
const share = async (file) => owner.post("/items/" + file.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
const grant = await share(file);
await share(short);
const engine = process.env.FILES_ENGINE || "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const desktop = { width: 1270, height: 830 };
const p = await browser.newPage({ viewport: desktop, extraHTTPHeaders: { "x-fixture-person": "member" }, reducedMotion: "reduce" });
p.setDefaultTimeout(24000);
const faults = [],
  ranges = [];
let leak = false;
p.on("pageerror", (e) => faults.push(e.message));
p.on("request", (r) => {
  const req = decodeURIComponent(r.url()) + " " + (r.postData() || "");
  if (req.toLowerCase().includes(term.toLowerCase())) leak = true;
});
p.on("response", (r) => {
  if (r.url().includes("/" + file.id + "/content")) ranges.push({ range: r.request().headers().range, status: r.status(), url: r.url() });
});
const btn = (name) => p.getByRole("button", { name, exact: true });
const region = p.getByRole("search", { name: "Find in file" });
const query = region.getByLabel("Find text in file");
const mark = p.locator(".files-text mark");
const status = region.locator(":scope > [role=status]");
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/find-" + engine + "-" + name + ".png", animations: "disabled" });
};
async function open(href) {
  await p.waitForLoadState("networkidle");
  await p.goto(href);
  await p.locator("pre.files-text").waitFor();
}
const path = (f, at) => origin + "/files?" + new URLSearchParams({ workspace: "org_studio", item: f.urn, version: f.versionId, ...at });
async function follow(f, offset, line) {
  const href = path(f, { line, atByte: offset, byteCount: Buffer.byteLength(term) });
  if (engine === "chromium") {
    await p.context().grantPermissions(["clipboard-write", "clipboard-read"], { origin });
    await btn("Copy link to match").click();
    await region.getByText("Link copied").waitFor();
    assert.equal(await p.evaluate(() => navigator.clipboard.readText()), href);
  }
  await open(href);
}
function delayed() {
  let entered, release;
  const caught = new Promise((ok) => (entered = ok));
  const gate = new Promise((ok) => (release = ok));
  return {
    caught,
    release,
    intercept: async (route) => {
      const range = route.request().headers().range ?? "";
      if (range.startsWith("bytes=" + (first + Buffer.byteLength(term)) + "-")) {
        entered();
        await gate;
      }
      await route.continue().catch(() => {});
    },
  };
}
const resource = "**/" + file.id + "/content**";
const wait = async (promise) => {
  let timer;
  try {
    await Promise.race([
      promise,
      new Promise((_, no) => {
        timer = setTimeout(() => no(Error("No second range")), 15000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};
try {
  await open(path(short));
  await btn("Find in file").click();
  await query.fill(term);
  await query.press("Enter");
  await mark.waitFor();
  assert.equal(await mark.textContent(), term);
  await status.filter({ hasText: "1 of 1 · Line 2" }).waitFor();
  await snap("short");
  await follow(short, code.indexOf(term), 2);
  await mark.waitFor();
  assert.equal(await mark.textContent(), term);
  await open(path(file));
  assert.ok(
    ranges.every((r) => Number(r.range?.split("-")[1]) < 68 * KiB),
    "Opening should only read the first section",
  );
  const held = delayed();
  await p.route(resource, held.intercept);
  await p.getByRole("region", { name: "Text section preview" }).focus();
  await p.keyboard.press("Control+f");
  await query.fill(term);
  await query.press("Enter");
  await wait(held.caught);
  await mark.waitFor();
  await btn("Pause").click();
  await btn("Continue").waitFor();
  assert.equal(await mark.textContent(), term);
  await snap("paused");
  held.release();
  await p.unroute(resource, held.intercept);
  await btn("Continue").click();
  await status.filter({ hasText: "1 of 2 · Line 6" }).waitFor();
  await btn("Next match").click();
  await p.waitForFunction((t) => document.querySelector(".files-text mark")?.textContent === t, term.toLowerCase());
  const line = data
    .subarray(0, second)
    .toString()
    .split(/\r\n?|\n/).length;
  assert.equal(await status.textContent(), "2 of 2 · Line " + line);
  await snap("desktop");
  await p.setViewportSize({ width: 360, height: 765 });
  await snap("phone");
  assert.equal(await region.evaluate((e) => e.scrollWidth <= e.clientWidth + 2 && e.scrollHeight <= e.clientHeight + 1), true);
  await query.press("Shift+Enter");
  await status.filter({ hasText: "1 of 2" }).waitFor();
  await query.press("Enter");
  await status.filter({ hasText: "2 of 2" }).waitFor();
  await p.waitForFunction((t) => document.querySelector(".files-text mark")?.textContent === t, term.toLowerCase());
  await follow(file, second, line);
  await mark.waitFor();
  assert.equal(await mark.textContent(), term.toLowerCase());
  assert.equal(await p.getByLabel("Text section", { exact: true }).inputValue(), "129");
  assert.equal(leak, false);
  assert.ok(ranges.every((r) => r.status === 206 && r.url.includes(file.versionId)));
  await p.setViewportSize(desktop);
  await btn("Find in file").click();
  await btn("Match case").click();
  await query.fill(term);
  await query.press("Enter");
  await status.filter({ hasText: "1 of 1 · Line 6" }).waitFor();
  await query.fill("not-in-file-" + tag);
  await query.press("Enter");
  await status.filter({ hasText: "No matches" }).waitFor();
  await query.press("Escape");
  await btn("Find in file").waitFor();
  assert.equal(await p.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Find in file");
  const revoke = delayed();
  await p.route(resource, revoke.intercept);
  await btn("Find in file").click();
  await query.fill(term);
  await query.press("Enter");
  await wait(revoke.caught);
  await mark.waitFor();
  await owner.post("/shares/" + grant.share.id + "/revoke");
  revoke.release();
  await p
    .getByText(/no longer have access|no longer available|unavailable|request access/i)
    .first()
    .waitFor();
  await snap("revoked");
  assert.equal(await mark.count(), 0);
  assert.equal(await query.count(), 0);
  assert.equal((await p.locator("body").innerText()).includes("Cormorants"), false);
  assert.equal(leak, false);
  assert.deepEqual(faults, []);
  console.log(
    engine,
    "source and paged Find, CRLF/BOM code and exact link, cross-range, pause, continue, later than 8 MiB, case, no match, keyboard, phone, no search term on wire and revoked access passed",
  );
} catch (e) {
  console.error(
    (await p.locator("body").innerText()).trim().slice(-600),
    faults,
    ranges.slice(-6).map(({ range, status }) => [range, status]),
  );
  await snap("error");
  throw e;
} finally {
  await browser.close();
}
