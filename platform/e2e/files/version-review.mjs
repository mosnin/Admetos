import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { origin, as, upload } from "./local-client.mjs";

assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium";
const tag = randomUUID().slice(0, 6);
const owner = as("owner"),
  member = as("member");
const save = (name, body, previous, account = owner) =>
  upload(
    name,
    Buffer.from(body),
    {
      space: "private",
      ...(previous && { replace: previous.id, baseVersionId: previous.versionId }),
    },
    account,
  );
const name = "Release notes " + tag + ".txt";
const original = await save(name, "Opening day " + tag + "\n" + "North coast\n".repeat(300));
const copy = await owner.post("/items/" + original.id + "/copy", { space: "private", folder: null, versionId: original.versionId });
const next = await save(name, "Second reading " + tag, original);
const last = await save(name, "Published " + tag, next);
const privateName = "Private feedback " + tag + ".txt";
const hidden = await save(privateName, "unpublished " + tag, undefined, member);
await save(privateName, "a revision", hidden, member);
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 1440, height: 990 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(16000);
const button = (label, root = page) => root.getByRole("button", { name: label, exact: true });
const click = (label) => button(label).click();
const menu = (label) => page.getByRole("menuitem", { name: label, exact: true }).click();
const review = page.locator(".files-old-versions");
const row = (v) => review.locator('[data-storage-version="' + v.versionId + '"]');
const filter = review.getByRole("combobox", { name: "Version retention" });
const search = async (value) => {
  await review.getByRole("searchbox", { name: "Filter versions by file name" }).fill(value);
  await click("Find versions");
  await review
    .getByRole("status")
    .filter({ hasText: new RegExp("Matches for|No matching") })
    .waitFor();
};
const snap = async (view) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/revision-" + engine + "-" + view + ".png", animations: "disabled" });
};
async function check(view) {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await snap(view);
  const overflow = await review.evaluate((root) =>
    [root, ...root.querySelectorAll(".files-old-row,.files-old-open,.files-old-filters,.files-old-heading")]
      .filter((e) => e.scrollWidth > e.clientWidth + 1)
      .map((e) => [e.className, e.clientWidth, e.scrollWidth]),
  );
  assert.deepEqual(overflow, [], view);
  if (engine === "chromium") {
    const failures = await review.evaluate(async (el) =>
      (
        await axe.run(el, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          resultTypes: ["violations"],
        })
      ).violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
    );
    assert.deepEqual(failures, [], view);
  }
}
const storage = async () => {
  await page.goto(origin + "/files?view=storage");
  await click("Review older versions");
};
try {
  if (engine === "chromium") await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  await storage();
  await search(tag);
  await row(original).waitFor();
  assert.equal(await review.locator("li").count(), 2);
  assert.equal(await review.getByText(privateName).count(), 0);
  assert.match(await review.locator("li").first().innerText(), /Shared bytes/);
  await check("storage");
  for (const width of [770, 320]) {
    await page.setViewportSize({ width, height: 840 });
    await review.scrollIntoViewIfNeeded();
    await check("narrow-" + width);
  }
  await page.setViewportSize({ width: 1440, height: 990 });
  await row(next).click();
  await page
    .locator(".files-stage .files-text")
    .filter({ hasText: "Second reading " + tag })
    .first()
    .waitFor();
  assert.equal(new URL(page.url()).searchParams.get("version"), next.versionId);
  assert.match(await page.locator(".files-versions button[aria-pressed=true]").innerText(), /Version 2/);
  await snap("preview");
  await click("Actions for version 2");
  await menu("Keep this version");
  await page.locator(".files-versions").getByText(/Version 2 · Kept/).waitFor();
  await click("Close preview");
  await row(next).waitFor();
  await page.waitForFunction((v) => document.activeElement?.dataset.storageVersion === v, next.versionId);
  await filter.selectOption("kept");
  await review.getByText("Kept", { exact: true }).waitFor();
  assert.equal(await review.locator("li").count(), 1);
  await filter.selectOption("ordinary");
  await row(original).click();
  await page
    .locator(".files-stage .files-text")
    .filter({ hasText: "Opening day " + tag })
    .first()
    .waitFor();
  await click("Actions for version 1");
  await menu("Delete version");
  await page.getByText(/would leave storage usage unchanged/).waitFor();
  await click("Delete version");
  await page.getByText(/Version deleted\./).waitFor();
  await button("Actions for version 1").waitFor({ state: "detached" });
  await click("Close preview");
  await review.getByText("No matching versions.").waitFor();
  assert.equal((await owner.get("/files/" + last.id)).item.versionId, last.versionId);
  assert.match(await (await owner.request("/files/" + copy.id + "/content")).text(), /^Opening day/);
  await click("Close version review");
  await page.waitForFunction(() => document.activeElement?.hasAttribute("data-review-toggle"));
  const grant = await owner.post("/items/" + original.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  await page.setExtraHTTPHeaders({ "x-fixture-person": "member" });
  await storage();
  await search("Release notes " + tag);
  await review.getByText(/View only/).waitFor();
  assert.match(await review.locator("li .tabular").last().textContent(), /—/);
  await owner.post("/shares/" + grant.share.id + "/revoke");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await review.getByText("No matching versions.").waitFor();
  assert.equal(await review.locator("li").count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "reviewed readable history, kept and deleted exact revisions, preserved a shared copy, restored focus and removed revoked rows",
  );
} catch (error) {
  await snap("error");
  console.error((await page.locator("body").innerText()).slice(-900));
  throw error;
} finally {
  await browser.close();
}
