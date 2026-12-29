import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { chromium, firefox, webkit } from "playwright-core";
import { as, upload, origin } from "./local-client.mjs";

const engine = process.env.FILES_ENGINE || "chromium";
const tag = randomUUID().slice(0, 7);
const owner = as("owner");
const bytes = Buffer.alloc(8 * 1024 ** 2 + 35);
bytes.write("Field recordings " + tag);
bytes.write("Two upload parts", 8 * 1024 ** 2);
const hex = (buffer) => createHash("sha256").update(buffer).digest("hex");
const file = await upload("Field recordings " + tag + ".bin", bytes, { space: "private" });
const storage = await owner.post("/actions", {
  op: "verifyBytes",
  id: file.id,
  version: file.versionId,
  actor: { person: "usr_robin", workspace: "org_studio" },
});
assert.notEqual(storage.storage, hex(bytes));
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const context = await browser.newContext({ viewport: { width: 1350, height: 907 }, reducedMotion: "reduce" });
context.setDefaultTimeout(24000);
const page = await context.newPage();
const failures = [],
  traffic = [];
context.on("page", (p) => p.on("pageerror", (e) => failures.push(e.message)));
page.on("pageerror", (e) => failures.push(e.message));
page.on("request", (r) => traffic.push({ url: r.url(), body: r.postData() ?? "", method: r.method() }));
const button = (name, p = page) => p.getByRole("button", { name, exact: true });
const modal = (p = page) => p.getByRole("dialog", { name: "Verify file" });
const snap = async (stage, p = page) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, "integrity-" + engine + "-" + stage + ".png"), animations: "disabled" });
};
const url = origin + "/files?item=" + encodeURIComponent(file.urn) + "&details=1";
const resource = "/files/" + file.id + "/content";
const cloudRead = (r) => r.url.includes(resource) && r.url.includes("download=1");
const localName = "local-only-" + tag + ".bin";
async function compare(data) {
  const chosen = page.waitForEvent("filechooser");
  await button("Choose local copy").click();
  await (await chosen).setFiles({ name: localName, mimeType: "application/octet-stream", buffer: data });
}
async function begin(p = page) {
  await button("Verify file", p).click();
  await modal(p)
    .getByText(/Version \d+ ·/)
    .waitFor();
}
const pause = () => {
  let release;
  const wait = new Promise((ok) => {
    release = ok;
  });
  return { release, wait };
};
try {
  await page.goto(origin + "/files?q=" + tag);
  await button(file.name).hover();
  await button("Inspect " + file.name).click();
  await begin();
  await snap("review");
  traffic.length = 0;
  await compare(Buffer.from("A tiny file."));
  await modal()
    .getByText(/Different file sizes/)
    .waitFor();
  const altered = Buffer.from(bytes);
  altered[altered.length - 2] = 129;
  await compare(altered);
  await modal()
    .getByText(/Your copy differs from v1/)
    .waitFor();
  assert.equal(await modal().locator("code").count(), 0);
  await compare(bytes);
  await modal().getByText("Your copy matches v1.").waitFor();
  assert.equal(await modal().locator("code").innerText(), hex(bytes));
  assert.equal(traffic.some(cloudRead), false);
  assert.equal(
    traffic.some((r) => r.url.includes("/uploads")),
    false,
  );
  for (const r of traffic) {
    for (const token of [localName, hex(bytes), hex(altered), "Two upload parts"])
      assert(!r.body.includes(token) && !r.url.includes(token));
    if (r.method === "POST") assert(r.body.length < 8192);
  }
  if (engine === "chromium") {
    await context.grantPermissions(["clipboard-write", "clipboard-read"], { origin });
    await button("Copy SHA-256").click();
    await modal().getByText("Checksum copied.").waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), hex(bytes));
  }
  await snap("local");
  await button("Verify stored bytes").click();
  await modal()
    .getByText(/Stored bytes match the upload record for v1/)
    .waitFor();
  assert.equal(await modal().locator("code").innerText(), hex(bytes));
  assert.equal(traffic.filter(cloudRead).length, 1);
  assert.equal(new URL(traffic.find(cloudRead).url).searchParams.get("v"), file.versionId);
  await snap("stored");
  const routeMatches = (url) => url.pathname.endsWith(resource) && url.searchParams.get("download") === "1";
  await page.route(routeMatches, (route) => route.fulfill({ body: altered, status: 200, contentType: "application/octet-stream" }), {
    times: 1,
  });
  await button("Verify stored bytes").click();
  await modal()
    .getByText(/differ from the upload record/)
    .waitFor();
  assert.equal(await modal().locator("code").count(), 0);
  const barrier = pause();
  await page.route(
    routeMatches,
    async (route) => {
      await barrier.wait;
      await route.abort().catch(() => {});
    },
    { times: 1 },
  );
  try {
    await Promise.all([page.waitForRequest((r) => routeMatches(new URL(r.url()))), button("Verify stored bytes").click()]);
    await button("Cancel check").click();
  } finally {
    barrier.release();
  }
  assert(!(await button("Cancel check").count()));
  await modal().getByRole("button", { name: "Done" }).click();
  const fresh = Buffer.from("A new version");
  await upload(file.name, fresh, { space: "private", replace: file.id, baseVersionId: file.versionId });
  await page.waitForLoadState("networkidle");
  await page.setViewportSize({ width: 360, height: 790 });
  await page.goto(url + "&version=" + file.versionId);
  await begin();
  await modal()
    .getByText(/Version 1 · Earlier version/)
    .waitFor();
  await compare(bytes);
  await modal().getByText("Your copy matches v1.").waitFor();
  assert.equal(await modal().locator("code").innerText(), hex(bytes));
  assert(await modal().evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await snap("phone");
  await page.waitForLoadState("networkidle");
  await page.goto(url);
  // Wait for both Files and the linked discussion to finish loading before
  // testing a fresh reload. WebKit otherwise aborts the prior page's imports.
  await button("Verify file").waitFor();
  await page.waitForLoadState("networkidle");
  await page.reload();
  await begin();
  await modal()
    .getByText(/Version 2 · Current/)
    .waitFor();
  assert.equal(await modal().locator("code").innerText(), hex(fresh));
  assert.equal(await modal().getByText("Saved SHA-256").count(), 1);
  const share = await owner.post("/items/" + file.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  const second = await browser.newPage({ extraHTTPHeaders: { "x-fixture-person": "member" } });
  second.setDefaultTimeout(24000);
  await second.goto(url);
  await begin(second);
  // Finish a real read, then revoke before its final permission check.
  await second.route(
    routeMatches,
    async (route) => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await owner.post("/shares/" + share.share.id + "/revoke");
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await button("Verify stored bytes", second).click();
  await modal(second)
    .getByText(/permissions have changed/)
    .waitFor();
  assert.equal(await modal(second).locator("code").count(), 0);
  assert.equal(
    await modal(second)
      .getByText(/Stored bytes match/)
      .count(),
    0,
  );
  await snap("revoked", second);
  assert.deepEqual(failures, []);
  console.log(
    engine,
    "Multipart and direct SHA-256, local-only comparison, different bytes, stored verification, interruption, pinned history, phone and mid-read revocation passed.",
  );
} catch (e) {
  console.error((await page.locator("body").innerText()).slice(-570), failures);
  await snap("failed");
  throw e;
} finally {
  await browser.close();
}
