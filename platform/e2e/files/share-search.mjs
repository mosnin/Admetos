import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium";
const owner = as("owner"),
  member = as("member");
const tag = randomUUID().slice(0, 8);
const folder = (name, parent) => owner.post("/folders", { name: name + " " + tag, space: "private", parent });
const root = await folder("Projects");
const child = await folder("Team", root.id);
const other = await folder("Grant", root.id);
const add = (name, f) => upload(name + " " + tag + ".txt", Buffer.from("Planning " + tag), { space: "private", folder: f.id });
const note = await add("Notes", child);
const nested = await add("Expenses", other);
const outside = await add("Outside", await folder("Unrelated"));
const grant = async (file) =>
  (await owner.post("/items/" + file.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" })).share.id;
const direct = await grant(note);
const inherited = await grant(other);
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const problems = [];
const tab = async (identity) => {
  const page = await browser.newPage({
    viewport: { width: 1320, height: 900 },
    reducedMotion: "reduce",
    extraHTTPHeaders: { "x-fixture-person": identity },
  });
  page.setDefaultTimeout(12500);
  page.on("pageerror", (e) => problems.push(e.message));
  return page;
};
let p = await tab("owner");
const btn = (name) => p.getByRole("button", { name, exact: true });
const row = (file) => btn(file.name);
const search = () => p.getByRole("searchbox", { name: "Search in Files" });
const shot = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/search-" + engine + "-" + name + ".png" });
};
try {
  await p.goto(origin + "/files?space=private&folder=" + root.id);
  await row(child).waitFor();
  await btn("Folder actions").click();
  await p.getByRole("menuitem", { name: "Search in folder", exact: true }).click();
  await btn("Remove In " + root.name + " and subfolders").waitFor();
  await search().fill(tag + " type:document");
  await btn("Remove Documents").waitFor();
  await row(nested).waitFor();
  await row(note).waitFor();
  assert.equal(await row(outside).count(), 0);
  await shot("scope");
  await btn("Search whole workspace").click();
  await row(outside).waitFor();
  const current = () => new URL(p.url()).searchParams.get("q");
  assert.equal(current(), tag + " type:document");
  await btn("Filters for advanced search").click();
  const modal = p.getByRole("dialog", { name: "Advanced search" });
  await modal.getByText("Sharing", { exact: true }).click();
  const field = (name) => modal.getByRole("combobox", { name, exact: true });
  await field("Shared by").selectOption("usr_robin");
  await field("Shared with").selectOption("usr_lena");
  await field("Sharing path").selectOption("folder");
  await shot("advanced");
  await p.getByRole("dialog", { name: "Advanced search" }).getByRole("button", { name: "Search", exact: true }).click();
  await btn("Remove Through a folder").waitFor();
  await row(note).waitFor({ state: "hidden" });
  await row(nested).waitFor();
  assert.equal(await row(outside).count(), 0);
  assert.equal(current(), tag + " type:document to:usr_lena sharedby:usr_robin via:folder");
  await btn("Remove Through a folder").click();
  await row(note).waitFor();
  assert.equal(await row(nested).count(), 0);
  await btn("Remove Shared directly with Lena").click();
  await row(nested).waitFor({ state: "hidden" });
  await p.goto(origin + "/files?q=" + tag);
  await row(nested).waitFor();
  await p.close();
  p = await tab("member");
  await p.goto(origin + "/files?view=shared");
  await row(note).waitFor();
  await search().fill(tag + " type:document sharedby:ro");
  await p.getByRole("option", { name: /Shared by Robin/ }).click();
  await row(nested).waitFor();
  await row(note).waitFor();
  assert.equal(await row(outside).count(), 0);
  await btn("Remove Shared with me by Robin").waitFor();
  await p.setViewportSize({ width: 320, height: 680 });
  await btn("Filters for advanced search").click();
  await p.getByRole("combobox", { name: "Sharing path" }).selectOption("either");
  assert.ok(
    await p
      .getByRole("dialog")
      .evaluate((d) => d.scrollWidth <= d.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1),
  );
  await p.getByRole("combobox", { name: "Sharing path" }).scrollIntoViewIfNeeded();
  await shot("phone");
  await p.getByRole("dialog", { name: "Advanced search" }).getByRole("button", { name: "Search", exact: true }).click();
  await btn("Remove Direct or through a folder").waitFor();
  await row(note).waitFor();
  const address = p.url();
  await owner.post("/shares/" + direct + "/revoke");
  await p.goto(address);
  await row(nested).waitFor();
  assert.equal(await row(note).count(), 0);
  await owner.post("/shares/" + inherited + "/revoke");
  await p.goto(address);
  await p.getByText("No matches", { exact: true }).waitFor();
  const absent = await member.get("?view=search&q=" + encodeURIComponent(current()));
  assert.equal(absent.items.length, 0);
  assert.deepEqual(problems, []);
  console.log(engine, "retained folder scope and compound filters, found named and inherited grants, then lost each result on revocation");
} catch (e) {
  await shot("error");
  console.error(p.url(), (await p.locator("body").innerText()).slice(-900), problems);
  throw e;
} finally {
  await browser.close();
}
