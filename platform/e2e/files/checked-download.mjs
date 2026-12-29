// Substitute only the native chooser. Chromium stages and commits actual
// FileSystemWritableFileStream writes inside this test's empty profile.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

const tag = randomUUID().slice(0, 8);
const part = 8 * 1024 ** 2;
const data = Buffer.alloc(part + 637);
data.write("Conference recording " + tag);
data.write("Part two", part);
const sha = createHash("sha256").update(data).digest("hex");
const owner = as("owner");
const saved = await upload("Recording " + tag + ".bin", data, { space: "private" });
const url = origin + "/files?item=" + encodeURIComponent(saved.urn) + "&details=1";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
page.setDefaultTimeout(22000);
const errors = [],
  requests = [],
  ranges = [];
const match = (url) => url.pathname.endsWith("/files/" + saved.id + "/content") && url.searchParams.get("download") === "1";
const first = "bytes=0-" + (part - 1),
  last = "bytes=" + part + "-" + (data.length - 1);
const modal = page.getByRole("dialog", { name: "Verify file" });
const click = (name, p = page) => p.getByRole("button", { name, exact: true }).click();
const choose = () => click("Download and verify");
const size = () => page.evaluate(async () => (await window.temp.getFile()).size);
const result = () =>
  page.evaluate(async () => {
    const b = await (await window.temp.getFile()).arrayBuffer();
    return [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join("");
  });
const screenshot = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, "checked-download-" + name + ".png"), animations: "disabled" });
  const issues = await modal.evaluate(async (root) => {
    const axe = await window.axe.run(root, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      resultTypes: ["violations"],
    });
    return {
      overflow: root.scrollWidth > root.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1,
      violations: axe.violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
    };
  });
  assert.deepEqual(issues, { overflow: false, violations: [] });
};
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  requests.push(r.url() + " " + (r.postData() ?? ""));
  if (!match(new URL(r.url()))) return;
  const headers = r.headers();
  ranges.push([
    headers.range,
    headers["x-files-person"],
    headers["x-files-workspace"],
    new URL(r.url()).searchParams.get("v"),
    new URL(r.url()).searchParams.get("offline"),
  ]);
});
const install = async (p) => {
  await p.addInitScript(() => {
    let n = 0;
    window.showSaveFilePicker = async ({ suggestedName }) => {
      window.suggested = suggestedName;
      if (window.repeat) return window.temp;
      const dir = await navigator.storage.getDirectory();
      return (window.temp = await dir.getFileHandle("device-only-" + ++n + ".bin", { create: true }));
    };
  });
  await p.goto(url);
  await click("Verify file", p);
  await p.getByRole("button", { name: "Download and verify" }).waitFor();
};
try {
  await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  await install(page);
  await screenshot("ready");
  await page.route(match, async (route) => {
    if (route.request().headers().range === last) await route.fulfill({ status: 503, body: "Temporary error" });
    else await route.continue();
  });
  await choose();
  await modal.getByText(/Connection interrupted/).waitFor();
  await page.unroute(match);
  assert.equal(await page.evaluate(() => window.suggested), saved.name);
  assert.equal(await size(), 0);
  await page.setViewportSize({ width: 320, height: 660 });
  await modal.getByText(/99% · 637 B left/).waitFor();
  await screenshot("interrupted-phone");
  await click("Resume download");
  await modal.getByText(/Saved and verified a copy of v1/).waitFor();
  assert.equal(await result(), sha);
  assert.equal(await modal.locator("code").innerText(), sha);
  assert.deepEqual(
    ranges,
    [first, last, last].map((range) => [range, "usr_robin", "org_studio", saved.versionId, "1"]),
  );
  assert(
    await modal
      .locator('[data-outcome="match"]')
      .evaluate(
        (el) => el.getBoundingClientRect().top >= 0 && el.getBoundingClientRect().bottom <= innerHeight && document.activeElement === el,
      ),
  );
  await screenshot("saved-phone");

  await page.evaluate(() => {
    window.repeat = true;
  });
  await choose();
  await modal.getByText(/won’t replace an existing copy/).waitFor();
  assert.equal(ranges.length, 3);
  assert.equal(await result(), sha);
  await page.evaluate(() => {
    window.repeat = false;
  });
  await page.setViewportSize({ width: 1360, height: 920 });
  const barrier = Promise.withResolvers();
  const seen = Promise.withResolvers();
  await page.route(
    match,
    async (route) => {
      seen.resolve();
      await barrier.promise;
      await route.abort().catch(() => {});
    },
    { times: 1 },
  );
  try {
    await choose();
    await seen.promise;
    await click("Pause download");
    await modal.getByText(/Resume here/).waitFor();
    await click("Cancel download");
  } finally {
    barrier.resolve();
  }
  await modal.getByRole("button", { name: "Done" }).waitFor();
  assert.equal(await size(), 0);

  await page.route(
    match,
    async (route) => {
      const response = await route.fetch();
      assert.equal(response.status(), 206);
      const damaged = Buffer.from(await response.body());
      damaged[0] ^= 128;
      await route.fulfill({ response, body: damaged });
    },
    { times: 1 },
  );
  await choose();
  await modal.getByText(/don’t match the upload record/).waitFor();
  assert.equal(await size(), 0);
  await screenshot("mismatch");
  assert(requests.every((v) => !v.includes("device-only-")));

  const { share } = await owner.post("/items/" + saved.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  const member = await browser.newPage({ extraHTTPHeaders: { "x-fixture-person": "member" } });
  member.on("pageerror", (e) => errors.push(e.message));
  await install(member);
  await member.route(match, async (route) => {
    const response = await route.fetch();
    assert.equal(response.status(), 206);
    if (route.request().headers().range === last) await owner.post("/shares/" + share.id + "/revoke");
    await route.fulfill({ response });
  });
  await click("Download and verify", member);
  await member.getByText(/version or your access changed/).waitFor();
  assert.equal(await member.evaluate(async () => (await window.temp.getFile()).size), 0);
  assert.deepEqual(errors, []);
  console.log(
    "Verified copy, range resume, pause, cancel, disk readback, local privacy, overwrite and corruption guards, revocation before commit and four accessibility states passed.",
  );
} finally {
  await browser.close();
}
