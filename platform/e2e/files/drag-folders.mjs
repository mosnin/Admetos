import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium";
const owner = as("owner"),
  tag = randomUUID().slice(0, 6);
const add = (label, parent) => owner.post("/folders", { name: label + " " + tag, space: "private", parent: parent?.id });
const root = await add("0000 Library"),
  from = await add("Inbox", root),
  child = await add("In progress", from);
const to = await add("Archive", root),
  seasons = await add("Seasons", to);
const spring = await add("Spring", seasons),
  march = await add("March", spring),
  final = await add("Final", march);
const put = (name) =>
  upload(name + " " + tag + ".txt", Buffer.from("Reviewed field notes."), { mediaType: "text/plain", folder: from.id, space: "private" });
const a = await put("Raven"),
  b = await put("Oriole"),
  c = await put("Heron");
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({ viewport: { width: 1420, height: 970 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(16000);
const display = await owner.get("/display");
const { settings } = await owner.post("/actions", { op: "profile" });
const btn = (name, el = page) => el.getByRole("button", { name, exact: true });
const nav = page.locator("nav.files-nav");
const crumb = page.locator(".files-path");
const row = (item) => page.locator(".files-entry").filter({ has: btn(item.name) });
const place = (item) => btn("Go to " + item.name, nav);
const open = (item) => btn("Expand " + item.name, nav).click();
const contents = async (folder) => (await owner.get("?folder=" + folder.id)).items.map((i) => i.id).sort();
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/move-" + engine + "-" + name + ".png" });
};
const modal = page.getByRole("dialog").last();
async function review(name, action, count, confirm) {
  await modal.getByText("Destination · " + name, { exact: true }).waitFor();
  await btn(action + " " + count, modal).waitFor();
  await snap(action.toLowerCase() + "-" + count);
  if (confirm) {
    await btn(action + " " + count, modal).click();
    await modal.getByText(new RegExp(count + " completed")).waitFor();
    await btn("Done", modal).click();
  } else await btn("Cancel", modal).click();
  await modal.waitFor({ state: "hidden" });
}
const goto = async () => {
  await page.goto(origin + "/files?space=private&folder=" + from.id);
  await btn(a.name).waitFor();
  await page.evaluate(() => {
    window.traces = [];
    document.addEventListener("dragstart", (event) => {
      const dt = event.dataTransfer;
      window.traces.push([dt.getData("application/x-admetos-files"), dt.getData("text/plain"), dt.getData("text/uri-list")]);
    });
  });
};
const start = async (item) => {
  const r = await row(item).boundingBox();
  assert(r);
  await page.mouse.move(r.x + r.width * 0.43, r.y + r.height / 2);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width * 0.43 - 60, r.y + r.height / 2, { steps: 8 });
};
const over = async (el) => {
  await el.waitFor();
  const r = await el.boundingBox();
  assert(r);
  await page.mouse.move(r.x + r.width * 0.6, r.y + r.height / 2, { steps: 9 });
  await page.mouse.move(r.x + r.width * 0.6 + 1, r.y + r.height / 2);
};
const release = async () => {
  await page.mouse.up();
  const history = await page.evaluate(() => window.traces);
  assert(history.length);
  const [token, text, uri] = history.at(-1);
  assert.match(token, /^[0-9a-f-]{36}$/);
  assert.equal(text + uri, "");
};
let step = "open";
try {
  await owner.post("/display", { layout: "list", sort: "name", ascending: true });
  if (!settings.rail) await owner.post("/actions", { op: "profile", settings: { ...settings, rail: true } });
  await goto();
  step = "ignore outside data";
  await row(child).evaluate((el, id) => {
    const dt = new DataTransfer();
    dt.setData("application/x-admetos-files", JSON.stringify([id]));
    el.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, a.id);
  assert.equal(await modal.count(), 0);
  assert.deepEqual(await contents(child), []);
  step = "sibling";
  await start(a);
  await over(row(child));
  await release();
  await review(child.name, "Move", 1, false);
  assert.deepEqual(await contents(child), []);
  step = "breadcrumb";
  await start(a);
  await over(btn(root.name, crumb));
  await release();
  await review(root.name, "Move", 1, true);
  assert((await contents(root)).includes(a.id));
  await row(a).waitFor({ state: "hidden" });
  step = "across spaces";
  await start(b);
  await over(btn("Studio workspace", nav));
  await release();
  await review("Studio workspace", "Copy", 1, false);
  assert((await contents(from)).includes(b.id));
  await as("member").request("/files/" + b.id, undefined, 404);
  step = "tree";
  await btn("Expand Only me", nav).click();
  await open(root);
  await open(to);
  await open(seasons);
  await open(spring);
  await place(march).waitFor();
  for (const item of [b, c]) await page.getByRole("checkbox", { name: "Select " + item.name, exact: true }).check();
  await page.getByText("2 selected", { exact: true }).waitFor();
  await start(b);
  await over(place(march));
  await place(final).waitFor();
  await over(place(final));
  await page.locator('[data-files-drop="move"]').waitFor();
  await snap("tree");
  await release();
  await review(final.name, "Move", 2, true);
  assert.deepEqual(await contents(final), [b.id, c.id].sort());
  assert.deepEqual(await contents(from), [child.id]);
  await row(b).waitFor({ state: "hidden" });
  await btn("Undo").click();
  await row(b).waitFor();
  assert.deepEqual(await contents(final), []);
  assert.deepEqual(await contents(from), [b.id, c.id, child.id].sort());
  step = "new inherited audience";
  const share = await owner.post("/items/" + child.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  await start(b);
  await over(row(child));
  await release();
  await modal.getByText(/Will inherit/).waitFor();
  await modal.getByText(/1 × person \(viewer\)/).waitFor();
  await snap("gains");
  await owner.post("/shares/" + share.share.id + "/revoke");
  await btn("Move 1", modal).click();
  await modal.getByText(/item or access changed/).waitFor();
  await btn("Done", modal).click();
  await modal.waitFor({ state: "hidden" });
  assert.deepEqual(await contents(child), []);
  assert((await contents(from)).includes(b.id));
  step = "folder copy";
  const note = await upload("Summer " + tag + ".txt", Buffer.from("Fresh copy"), {
    space: "private",
    folder: child.id,
    mediaType: "text/plain",
  });
  await start(child);
  await over(btn("Studio workspace", nav));
  await release();
  await modal.getByText(/1 files? · 1 folders?/).waitFor();
  await review("Studio workspace", "Copy", 1, true);
  const copies = (await as("member").get("?view=search&q=" + tag)).items;
  const copy = copies.find((item) => item.name === note.name);
  assert.ok(copy && copy.id !== note.id);
  assert.equal(await (await as("member").request("/files/" + copy.id + "/content")).text(), "Fresh copy");
  await as("member").request("/files/" + note.id, undefined, 404);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "row, parent, cross-space copy, nested tree, hover expansion, multi-move, undo, inherited grant review and stale approval passed. No item data in native drag.",
  );
} catch (error) {
  console.error(
    step,
    errors,
    await page.evaluate(() => [window.traces, document.querySelector("[data-files-drop]")?.dataset.filesDrop]),
    (await modal.allTextContents()).join("").slice(0, 250),
  );
  await snap("error");
  throw error;
} finally {
  await browser.close();
  await owner.post("/display", display);
  if (!settings.rail) await owner.post("/actions", { op: "profile", settings });
}
