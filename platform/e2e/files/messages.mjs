import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { zip } from "./fixtures.mjs";
assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium";
const tag = randomUUID().slice(0, 6),
  owner = as("owner"),
  member = as("member");
const root = await owner.post("/folders", { space: "private", name: "Correspondence " + tag });
const attachment = "Routes " + tag + ".txt";
const excerpt = "Estuary path\nFerry at 10\nLunch at the lookout · 雨\n";
const part = (name, text) => [
  "--field",
  "Content-Type: application/octet-stream",
  'Content-Disposition: attachment; filename="' + name + '"',
  "Content-Transfer-Encoding: base64",
  "",
  Buffer.from(text).toString("base64"),
];
const eml = Buffer.from(
  [
    "From: =?UTF-8?Q?Ren=C3=A9e_White?= <renee@example.test>",
    "To: Field team <studio@example.test>",
    "Cc: Maria <maria@example.test>",
    "Reply-To: field@example.test",
    "Date: Tue, 15 Sep 2026 13:50:22 +0100",
    "Subject: Coast survey =?UTF-8?Q?=C2=B7?= itinerary",
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="field"',
    "",
    "--field",
    "Content-Type: text/html; charset=utf-8",
    "",
    "<p>Hello team,</p><p>The morning ferry leaves at ten. Bring a raincoat and a field notebook.</p>",
    '<p>See you on the <a href="https://tracking.invalid/route">estuary path</a>.</p><p>Renée</p>',
    '<script>fetch("https://tracking.invalid/script")</script><img src="https://tracking.invalid/open.gif"><iframe src="https://tracking.invalid/visit"></iframe>',
    ...part(attachment, excerpt),
    ...part("Gear.csv", "Item,Count\nCamera,3\nBatteries,12\n"),
    ...part("../forbidden", "renamed"),
    "--field--",
    "",
  ].join("\r\n"),
);
const file = await upload("Itinerary " + tag + ".eml", eml, { folder: root.id, space: "private" });
const archive = await upload("Mail export " + tag + ".zip", Buffer.from(await zip({ "Trip.eml": eml })), {
  folder: root.id,
  space: "private",
});
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({ viewport: { width: 1300, height: 890 }, reducedMotion: "reduce" });
const context = page.context(),
  errors = [],
  unexpected = [],
  uploads = [];
page.setDefaultTimeout(19000);
page.on("pageerror", (err) => errors.push(err.message));
page.on("request", (r) => {
  const u = new URL(r.url());
  if (u.hostname === "tracking.invalid") unexpected.push(u.pathname);
  if (u.pathname === "/api/drive/uploads" && r.method() === "POST") uploads.push(u.pathname);
});
await context.route("https://tracking.invalid/**", (r) => r.abort());
const view = page.locator(".files-message-view").first(),
  body = view.locator(".files-message-body");
const btn = (name, root = page) => root.getByRole("button", { name, exact: true });
const click = (name, root) => btn(name, root).click();
const open = async (item) => page.goto(origin + "/files?item=" + encodeURIComponent(item.urn));
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/mail-" + engine + "-" + name + ".png", animations: "disabled" });
};
const check = async (name) => {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await snap(name);
  const overflow = await view.evaluate((root) =>
    [root, ...root.querySelectorAll(".files-reader-body,article,.files-message-bar,.files-message-meta,.files-message-body,.files-zip-bar")]
      .filter((e) => e.scrollWidth > e.clientWidth + 1)
      .map((e) => [e.className, e.clientWidth, e.scrollWidth]),
  );
  assert.deepEqual(overflow, [], name);
  if (engine === "chromium") {
    const fails = await view.evaluate(async (el) =>
      (
        await axe.run(el, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          resultTypes: ["violations"],
        })
      ).violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
    );
    assert.deepEqual(fails, [], name);
  }
};
const entry = (name) => view.locator("li").filter({ hasText: name }).first();
const browse = async () => {
  await click("3 attachments", view);
  await view.locator(".files-zip").waitFor();
};
try {
  if (engine === "chromium") await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  await open(file);
  await body.waitFor();
  assert.match(await view.innerText(), /Renée White <renee@example\.test>/);
  assert.match(await body.innerText(), /estuary path/);
  assert.equal(await view.locator("iframe,a,img,script,object,video").count(), 0);
  assert.equal(await view.getByText(/tracking.invalid|forbidden/).count(), 0);
  await view.getByText("More headers").click();
  await view.getByText("field@example.test", { exact: true }).waitFor();
  await check("open");
  await click("Find in file", view);
  const q = view.getByLabel("Find text in file");
  await q.fill("ferry");
  await q.press("Enter");
  await view.locator("mark").filter({ hasText: "ferry" }).waitFor();
  await click("Close find");
  await page.setViewportSize({ width: 320, height: 780 });
  await check("phone");
  await browse();
  await entry("Attachment 3.bin").waitFor();
  await check("attachments-phone");
  await page.setViewportSize({ width: 1300, height: 890 });
  await view.locator('[data-archive-path="' + attachment + '"]').click();
  await view.locator(".files-text").filter({ hasText: "Ferry at 10" }).waitFor();
  await click("‹ Back to Attachments", view);
  await check("attachments");
  await click("Save to Files", entry(attachment));
  await click("Save copy");
  await page.getByText(new RegExp("Saved Routes " + tag)).waitFor();
  const saved = (await owner.get("?view=search&q=" + tag)).items.find((x) => x.name === attachment);
  assert.ok(saved);
  assert.equal(await (await owner.request("/files/" + saved.id + "/content")).text(), excerpt);
  await member.request("/files/" + saved.id, undefined, 404);
  await open(archive);
  await page.locator('[data-archive-path="Trip.eml"]').click();
  await body.waitFor();
  assert.match(await body.innerText(), /ferry/);
  assert.equal(await btn("3 attachments", view).count(), 0);
  await view.getByText(/Open the message as its own file/).waitFor();
  {
    await page.goto(origin + "/files?folder=" + root.id);
    await click("Actions for " + file.name);
    await page.getByRole("menuitem", { name: "Make available offline", exact: true }).click();
    await click("Save in this tab");
    await page.getByText("Available offline in this tab.", { exact: true }).waitFor();
    await click("Done");
    await context.setOffline(true);
    await click("Open offline files");
    await page.locator(".files-offline-name").filter({ hasText: file.name }).click();
    await body.waitFor();
    assert.match(await body.innerText(), /morning ferry/);
    await browse();
    assert.equal(await btn("Save to Files", view).count(), 0);
    await view.locator('[data-archive-path="' + attachment + '"]').click();
    await view.locator(".files-text").filter({ hasText: "Ferry at 10" }).waitFor();
    await click("‹ Back to Attachments", view);
    await view.locator('[data-archive-path="Gear.csv"]').click();
    await view.locator(".files-sheet").getByText("Camera", { exact: true }).first().waitFor();
    await click("Close offline preview");
    await context.setOffline(false);
  }
  const grant = await owner.post("/items/" + file.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  await page.setExtraHTTPHeaders({ "x-fixture-person": "member" });
  await open(file);
  await browse();
  const before = uploads.length;
  const dialog = page.getByRole("dialog", { name: "Save a copy" });
  const stale = async () => {
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await dialog
      .getByRole("alert")
      .filter({ hasText: /source or your access changed/i })
      .waitFor();
    assert.equal(await btn("Save copy", dialog).isDisabled(), true);
    await click("Cancel", dialog);
    assert.equal(uploads.length, before);
  };
  await click("Save to Files", entry(attachment));
  await dialog.waitFor();
  await upload(file.name, Buffer.from(eml.toString().replace("morning ferry", "second ferry")), {
    folder: root.id,
    space: "private",
    replace: file.id,
    baseVersionId: file.versionId,
  });
  await stale();
  await body.filter({ hasText: "second ferry" }).waitFor();
  await browse();
  await click("Save to Files", entry(attachment));
  await dialog.waitFor();
  await owner.post("/actions", { op: "delivery", id: file.id, set: { actions: ["copy"], scope: "readers", revision: 0 } });
  await stale();
  await open(file);
  await browse();
  assert.equal(await btn("Save to Files", view).count(), 0);
  await owner.post("/shares/" + grant.share.id + "/revoke");
  await view.locator('[data-archive-path="' + attachment + '"]').click();
  await page
    .getByText(/Access to this message has changed|no longer have access|no longer available|can’t open this file/i)
    .first()
    .waitFor();
  assert.equal(await view.count(), 0);
  assert.equal(uploads.length, before);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "saved email with inert text, private attachment bytes, archive entry, find, small screens, changed source, restricted copying and revocation passed" +
      (engine === "chromium" ? " including offline and four accessibility checks" : " including offline"),
  );
} catch (error) {
  await snap("error");
  console.error((await page.locator("body").innerText()).slice(-920));
  throw error;
} finally {
  await browser.close();
}
