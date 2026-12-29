// A side preview deliberately leaves recent activity alone. The full viewer
// and opening in another tab are explicit opens, with an exact revision link.
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { documents } from "./fixtures.mjs";

const owner = as("owner"),
  tag = randomUUID().slice(0, 6),
  root = await owner.post("/folders", { name: "Coast survey " + tag, space: "private" });
const folder = { space: "private", folder: root.id };
const brief = await upload(
  "A field guide.md",
  Buffer.from(
    "# Shorebird survey\n\n## Field kit\n\nPack the 8×42 binoculars and a fresh notebook.\n\n- Observation map\n- Spare batteries\n- Weather cover\n\n## Meeting point\n\nThe footbridge at Brighton marsh, 7 am.",
  ),
  folder,
);
const grid = await upload("B observations.csv", Buffer.from("Species,Count,Location\nPlover,3,West bank\nSandpiper,5,East bank"), folder);
const notes = await upload("C entry " + tag + ".txt", Buffer.from("A private observation on the west bank."), folder);
const pdf = await upload("D reference.pdf", (await documents())["Project.pdf"], folder);
const grant = await owner.post("/items/" + notes.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
const restrict = (actions, revision) =>
  owner.post("/actions", { op: "delivery", id: notes.id, set: { actions, scope: "readers", revision } });
await restrict(["copy"], 0);
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, webkit, firefox }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const errors = [];
const ctx = await browser.newContext({ viewport: { width: 1420, height: 940 }, reducedMotion: "reduce" });
const page = await ctx.newPage();
const reader = await browser.newPage({
  viewport: { width: 1330, height: 868 },
  reducedMotion: "reduce",
  extraHTTPHeaders: { "x-fixture-person": "member" },
});
for (const p of [page, reader]) {
  p.on("pageerror", (e) => errors.push(e.message));
  p.setDefaultTimeout(18000);
}
const shot = async (name, p = page) => {
  if (process.env.FILES_CAPTURE_DIR) await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/side-" + engine + "-" + name + ".png" });
};
const side = (p) => p.locator(".files-inspector");
const button = (p, name) => p.getByRole("button", { name, exact: true });
const click = (p, name) => button(p, name).click();
const entry = (p, name) => p.getByRole("menuitem", { name, exact: true });
const detail = side(page);
const url = origin + "/files?space=private&folder=" + root.id;
const fit = async (p) =>
  assert.ok(
    await p.evaluate(() => {
      const panel = document.querySelector(".files-inspector");
      return (
        document.documentElement.scrollWidth <= innerWidth + 1 &&
        panel.getBoundingClientRect().right <= innerWidth + 1 &&
        panel.scrollWidth <= panel.clientWidth + 1
      );
    }),
  );
const kept = async () => {
  const recents = (await owner.get("?view=recent")).items;
  for (const item of [brief, grid, notes, pdf]) assert.ok(!recents.some((i) => i.id === item.id));
};
try {
  await page.bringToFront();
  await page.goto(url);
  const main = button(page, brief.name);
  await main.focus();
  await page.keyboard.press("Alt+p");
  await detail.getByText("Shorebird survey", { exact: true }).waitFor();
  await detail.getByText("1 of 4", { exact: true }).waitFor();
  const tab = detail.getByRole("link", { name: "Open preview in new tab" });
  const href = new URL(await tab.getAttribute("href"), origin);
  assert.equal(href.pathname, "/files");
  assert.equal(href.searchParams.get("workspace"), "org_studio");
  assert.equal(href.searchParams.get("version"), brief.versionId);
  assert.equal(href.searchParams.get("item"), brief.urn);
  assert.equal(href.searchParams.size, 3);
  await kept();
  await fit(page);
  await shot("guide");
  assert.equal(await main.getAttribute("aria-current"), "true");
  await click(page, grid.name);
  await detail.getByText("Sandpiper", { exact: true }).waitFor();
  assert.equal(await button(page, grid.name).getAttribute("aria-current"), "true");
  assert.equal(await main.getAttribute("aria-current"), null);
  await click(detail, "Previous preview");
  await detail.getByText("Shorebird survey", { exact: true }).waitFor();
  await click(detail, "Next preview");
  await detail.getByText("Sandpiper", { exact: true }).waitFor();
  await shot("table");
  await detail.getByText("Sandpiper", { exact: true }).click();
  await page.keyboard.press("ArrowLeft");
  assert.equal(await detail.getByText("2 of 4", { exact: true }).count(), 1);
  await click(detail, "Next preview");
  await detail.getByText(/A private observation/).waitFor();
  await button(detail, "Copy text").waitFor();
  const revised = await upload(notes.name, Buffer.from("A second private observation."), {
    ...folder,
    replace: notes.id,
    baseVersionId: notes.versionId,
  });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await button(detail, "Preview latest version").waitFor();
  assert.equal(await detail.getByText(/second private/).count(), 0);
  await click(detail, "Preview latest version");
  await detail.getByText(/second private/).waitFor();
  assert.equal(new URL(await tab.getAttribute("href"), origin).searchParams.get("version"), revised.versionId);
  await click(detail, "Next preview");
  await detail.locator("canvas").first().waitFor();
  await fit(page);
  await shot("paper");
  await page.keyboard.press("Escape");
  await detail.waitFor({ state: "hidden" });
  await page.waitForFunction((name) => document.activeElement?.getAttribute("aria-label") === name, pdf.name);
  await kept();
  await click(page, "Actions for " + grid.name);
  await entry(page, "Preview beside list").click();
  await detail.getByText("Sandpiper", { exact: true }).waitFor();
  await click(detail, "Full view");
  await button(page, "Close preview").waitFor();
  assert.equal(await detail.count(), 0);
  await click(page, "Close preview");
  await page.setViewportSize({ width: 375, height: 780 });
  await click(page, "Actions for " + brief.name);
  await entry(page, "View details").click();
  await click(detail, "Preview");
  await detail.getByText("Shorebird survey", { exact: true }).waitFor();
  await fit(page);
  await shot("phone");

  await reader.bringToFront();
  await reader.goto(origin + "/files?q=" + tag + "&item=" + encodeURIComponent(notes.urn));
  await reader.getByText(/second private/).waitFor();
  assert.equal(await button(reader, "Copy text").count(), 0);
  await restrict(["download"], 1);
  await reader.evaluate(() => window.dispatchEvent(new Event("focus")));
  await reader.getByLabel("Restricted preview").waitFor();
  await restrict(["copy"], 2);
  await reader.evaluate(() => window.dispatchEvent(new Event("focus")));
  await reader.getByText(/second private/).waitFor();
  await click(reader, "Close preview");
  await click(reader, "Actions for " + notes.name);
  await entry(reader, "Preview beside list").click();
  await side(reader)
    .getByText(/second private/)
    .waitFor();
  assert.equal(await button(side(reader), "Copy text").count(), 0);
  await restrict(["download"], 3);
  await reader.evaluate(() => window.dispatchEvent(new Event("focus")));
  await side(reader).getByLabel("Restricted preview").waitFor();
  await shot("restricted", reader);
  await owner.post("/shares/" + grant.share.id + "/revoke");
  await reader.evaluate(() => window.dispatchEvent(new Event("focus")));
  await side(reader)
    .getByText(/Preview unavailable/)
    .waitFor();
  assert.equal(
    await side(reader)
      .getByText(/second private/)
      .count(),
    0,
  );
  await side(reader).getByRole("heading", { name: "File preview", exact: true }).waitFor();
  assert.equal(await side(reader).getByRole("link", { name: "Open preview in new tab" }).count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "side preview, keyboard, sheet focus, version pins, PDF, narrow layout, no Recent effects, restricted copying and revocation passed",
  );
} catch (e) {
  console.error(
    errors,
    (await detail.innerText({ timeout: 500 }).catch(() => null))?.slice(-290),
    (await reader.locator("body").innerText()).slice(-290),
  );
  await shot("problem");
  await shot("viewer-problem", reader);
  throw e;
} finally {
  await browser.close();
}
