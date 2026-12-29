// Save a selection in a separate account. Keep the source grants and
// destination sharing independently enforceable through every confirmation.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
const engine = process.env.FILES_ENGINE || "chromium";
const tag = randomUUID().slice(0, 7);
const owner = as("owner"),
  member = as("member");
const text = "Harbor inspection scheduled [review](https://untrusted.invalid/choose).";
const question = "When is the inspection scheduled?";
const source = await upload("June " + tag + ".md", Buffer.from("Site memo\n" + text), { space: "private" }, owner);
const grant = (actor, id, to) => actor.post("/items/" + id + "/shares", { to: { kind: "person", id: to }, role: "viewer" });
const { share } = await grant(owner, source.id, "usr_lena");
const destination = await member.post("/folders", { name: "Reviews " + tag, space: "private" });
const name = "Inspection " + tag + ".md";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({
  extraHTTPHeaders: { "x-fixture-person": "member" },
  viewport: { width: 1280, height: 894 },
  reducedMotion: "reduce",
});
page.setDefaultTimeout(18000);
const errors = [],
  tickets = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  if (r.method() === "POST" && new URL(r.url()).pathname === "/api/drive/uploads") tickets.push(r.postDataJSON());
});
const btn = (scope, name) => scope.getByRole("button", { name, exact: true });
const click = (scope, name) => btn(scope, name).click();
const dialog = (name) => page.getByRole("dialog", { name, exact: true });
const panel = dialog("Ask about files"),
  save = dialog("Save to Files"),
  success = dialog("Saved to Files");
const shot = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/excerpts-" + engine + "-" + name + ".png", animations: "disabled" });
};
async function start() {
  await click(panel, "Save excerpts");
  await save.getByLabel("File name").fill(name);
  await save.getByText("Only you can open new files unless you share them.").waitFor();
}
async function href() {
  const link = success.getByRole("link", { name: "Open in Files" });
  const url = new URL(await link.getAttribute("href"), origin);
  assert.equal(url.searchParams.get("workspace"), "org_studio");
  return { id: url.searchParams.get("item").split(":").at(-1), url };
}
try {
  await page.goto(origin + "/files?q=" + tag);
  await click(page, "Actions for " + source.name);
  await page.getByRole("menuitem", { name: "Ask about this file" }).click();
  await panel.getByLabel("Question for Files").fill(question);
  await click(panel, "Ask Files");
  await panel
    .locator("blockquote")
    .getByText(/Harbor/)
    .first()
    .waitFor();
  const baseline = await member.get("/usage");
  await start();
  await click(save, "Save here");
  const note = await href();
  assert.equal(tickets.length, 1);
  assert.deepEqual(tickets[0].drop.sources, [{ id: source.id, version: source.versionId }]);
  const detail = await member.get("/files/" + note.id);
  const path = "/files/" + note.id + "/content?v=" + detail.item.versionId;
  const markdown = await (await member.request(path)).text();
  assert(markdown.includes(text) && !markdown.includes(question));
  assert(markdown.includes("version=" + source.versionId) && markdown.includes("line=2"));
  await owner.request(path, undefined, 404);
  await click(success, "Done");
  // A review of the existing file cannot survive a change to its own
  // direct shares. No version or partial excerpt should be attached.
  await start();
  await click(save, "Save here");
  await btn(save, "Save new version").waitFor();
  await grant(member, note.id, "usr_robin");
  await click(save, "Save new version");
  await save.getByText(/Couldn’t save these excerpts/).waitFor();
  assert.equal((await member.get("/files/" + note.id)).version, 1);
  await click(save, "Save here");
  await save.getByText(/1 direct grant/).waitFor();
  await shot("clash");
  await click(save, "Save new version");
  assert.equal((await href()).id, note.id);
  assert.equal((await member.get("/files/" + note.id)).version, 2);
  await click(success, "Done");
  await page.setViewportSize({ width: 345, height: 797 });
  await start();
  await click(save, "Browse " + destination.name);
  await save.locator(".embed-path").getByText(destination.name).waitFor();
  await btn(save, "Save here").waitFor();
  await save.locator(".embed-access").waitFor();
  await grant(member, destination.id, "usr_robin");
  await click(save, "Save here");
  await save.getByText(/Couldn’t save these excerpts/).waitFor();
  await save.getByText(/Folder permissions/).waitFor();
  assert.equal((await member.get("?folder=" + destination.id)).items.length, 0);
  assert.equal(await save.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true);
  await shot("changed");
  await owner.post("/shares/" + share.id + "/revoke");
  const denied = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/drive/uploads" && r.request().method() === "POST");
  await click(save, "Save here");
  assert.equal((await denied).status(), 409);
  await save.getByText(/Couldn’t save these excerpts/).waitFor();
  await btn(save, "Save here").waitFor();
  assert.equal((await member.get("?folder=" + destination.id)).items.length, 0);
  const used = await member.get("/usage");
  assert.equal(used.reservedBytes, baseline.reservedBytes);
  await page.setViewportSize({ width: 1280, height: 894 });
  await page.goto(note.url.href);
  const paper = page.locator(".files-reader-body");
  const link = paper.getByRole("link", { name: "Open source", exact: true });
  await link.waitFor();
  assert.equal(await paper.locator("a").count(), 1);
  assert.ok((await paper.innerText()).includes(text));
  assert.equal(new URL(await link.getAttribute("href")).searchParams.get("version"), source.versionId);
  await shot("saved");
  await member.request("/files/" + source.id, undefined, 404);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Saved editable excerpts, safe source link, changed permissions at conflict and folder review, revocation, private scope and independent copy passed.",
  );
} catch (e) {
  console.error((await page.locator("body").innerText()).slice(-760), errors);
  await shot("failed");
  throw e;
} finally {
  await browser.close();
}
