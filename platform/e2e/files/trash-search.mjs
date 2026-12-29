import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium";
const tag = "R" + randomUUID().slice(0, 7);
const owner = as("owner"),
  member = as("member");
const add = (prefix, space = "private", client = owner) =>
  upload(prefix + " " + tag + ".txt", Buffer.from("Memo " + tag), { space }, client);
const saved = await add("Saved");
const first = await add("Personal");
const next = await add("Team", "workspace");
const other = await add("Unrelated", "private", member);
await member.post("/items/" + other.id + "/shares", { to: { kind: "person", id: "usr_robin" }, role: "editor" });
for (const item of [first, next, other]) await (item === other ? member : owner).post("/items/" + item.id + "/trash");
const address =
  "?" + new URLSearchParams({ view: "search", q: tag + " in:trash", browse: JSON.stringify({ sort: "name", ascending: true }) });
const fixed = await owner.post("/selection" + address, { op: "start" });
assert.equal(fixed.selection.total, 2);
assert.equal(fixed.selection.trash, true);
const id = fixed.selection.id;
const pageOf = async () => owner.post("/selection", { op: "page", id, page: 0 });
const check = async () => {
  const listed = await pageOf();
  assert.deepEqual(
    listed.items.map((d) => d.id),
    [first.id, next.id],
  );
  assert.ok(listed.items.every((d) => !!d.trashedAt && !d.sample));
};
await check();
await owner.post("/selection", { op: "confirm", id, count: 2, exclude: [] });
await check();
await owner.post("/selection", { op: "discard", id });
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const p = await browser.newPage({ viewport: { width: 1320, height: 900 }, reducedMotion: "reduce" });
const problems = [];
p.setDefaultTimeout(15000);
p.on("pageerror", (e) => problems.push(e.message));
const btn = (name) => p.getByRole("button", { name, exact: true });
const search = p.getByRole("searchbox", { name: "Search in Files" });
const shot = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/trash-find-" + engine + "-" + name + ".png" });
};
try {
  await p.goto(origin + "/files?view=trash&space=private");
  await btn("Search all Trash").click();
  await p.getByPlaceholder("Search names in Trash").waitFor();
  await search.fill(tag + " type:document");
  await btn("Remove Documents").waitFor();
  await btn(first.name).waitFor();
  await btn(next.name).waitFor();
  assert.equal(await btn(saved.name).count(), 0);
  assert.equal(await btn(other.name).count(), 0);
  await shot("search");
  await btn("Actions for " + first.name).click();
  assert.equal(await p.getByRole("menuitem", { name: "Preview" }).count(), 0);
  await p.getByRole("menuitem", { name: "Restore", exact: true }).click();
  await btn(first.name).waitFor({ state: "hidden" });
  await btn(next.name).waitFor();
  assert.equal(await btn(first.name).count(), 0);
  await p.setViewportSize({ width: 320, height: 680 });
  await btn(next.name).click();
  await btn("Restore").waitFor();
  await btn("Undo").waitFor();
  const notice = await btn("Undo").locator("..").boundingBox();
  const toolbar = await p.getByRole("group", { name: "Selection actions" }).boundingBox();
  assert.ok(notice && toolbar && notice.y + notice.height <= toolbar.y, "Undo must leave the selection actions usable");
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await shot("phone");
  await btn("Restore").click();
  await p.getByText("No matches", { exact: true }).waitFor();
  await btn("Remove Trash").click();
  for (const doc of [first, next, saved]) await btn(doc.name).waitFor();
  assert.equal(await btn(other.name).count(), 0);
  await member.post("/items/" + other.id + "/restore");
  assert.deepEqual(problems, []);
  console.log(engine, "verified named Trash search, mixed selection receipts, restore across spaces and hidden private items");
} catch (e) {
  await shot("error");
  console.error(p.url(), (await p.locator("body").innerText()).slice(-700), problems);
  throw e;
} finally {
  await browser.close();
}
