import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
const owner = as("owner"),
  member = as("member");
const team = "tem_0123456789abcdefghijklmnop",
  space = "team:" + team;
const headers = { "x-fixture-person": "owner", "x-fixture-team": "design" };
const setup = await fetch(origin + "/api/test-only/team", { method: "POST", headers });
assert.ok(setup.ok);
const list = () => owner.post("/actions", { op: "libraryRoles", team });
const roster = await list();
assert.deepEqual(
  roster.items.map((m) => m.user),
  ["usr_lena"],
);
if (roster.items[0].role !== "editor") await owner.post("/actions", { op: "setLibraryRole", team, ...roster.items[0], role: "editor" });
const tag = randomUUID().slice(0, 7);
const name = "Studio plans " + tag + ".txt";
const file = await upload(name, Buffer.from("Visit on Monday"), { space });
const root = await owner.post("/folders",{name:"Studio plans "+tag,space});
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const errors = [];
const context = async (extra) => {
  const p = await browser.newPage({
    viewport: { width: 1370, height: 910 },
    extraHTTPHeaders: { ...headers, ...extra },
    reducedMotion: "reduce",
  });
  p.setDefaultTimeout(11500);
  p.on("pageerror", (e) => errors.push(e.message));
  return p;
};
const a = await context({}),
  b = await context({ "x-fixture-person": "member" });
const click = async (p, name) => {
  if (process.env.FILES_CAPTURE_DIR) console.log(name);
  await p.getByRole("button", { name, exact: true }).click();
};
const snap = async (p, name) => {
  if (process.env.FILES_CAPTURE_DIR) await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png", animations: "disabled" });
};
const url = origin + "/files?space=" + encodeURIComponent(space);
const role = a.getByLabel("Role for Lena");
const set = async (next) => {
  await role.selectOption(next);
  await click(a, "Save role");
  await a.getByText("Lena is now a " + next + ".", { exact: true }).waitFor();
  assert.equal((await list()).items[0].role, next);
};
const item = async (p) => {
  await p.goto(url + "&q=" + tag);
  await click(p, "Actions for " + name);
  return p.getByRole("menu");
};
try {
  await a.goto(origin + "/files?space=workspace");
  await click(a, "Files settings");
  await a.getByRole("menuitem", { name: "Preferences" }).click();
  await click(a, "Team library roles");
  await role.selectOption("contributor");
  await snap(a, "roles-change");
  await click(a, "Save role");
  await a.getByText("Lena is now a contributor.", { exact: true }).waitFor();
  const menu = await item(b);
  await menu.getByText("Preview", { exact: true }).waitFor();
  for (const t of ["Share", "Move to trash", "Rename", "Move to…"]) assert.equal(await menu.getByRole("menuitem",{ name:t, exact: true }).count(), 0);
  await b.goto(url+"&folder="+root.id);
  await click(b,"Folder actions");
  await b.getByRole("menuitem",{name:"View details"}).waitFor();
  assert.equal(await b.getByRole("menuitem",{name:"Share",exact:true}).count(),0);
  await member.request("/items/" + file.id + "/trash", {}, 403);
  const edit = await upload(name, Buffer.from("Visit on Tuesday"), { space, replace: file.id, baseVersionId: file.versionId }, member);
  assert.equal(edit.id, file.id);
  await set("commenter");
  await b.setViewportSize({ width: 390, height: 844 });
  await b.goto(url);
  await click(b, "Team roles");
  const modal = b.getByRole("dialog", { name: "Team library roles" });
  await modal.locator(".files-role-matrix dt").getByText("Commenter", { exact: true }).waitFor();
  assert.ok(await modal.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
  await snap(b, "roles-mobile");
  await click(b, "Done");
  await member.request("/uploads", { name: "Skipped.txt", bytes: 11, space }, 403);
  const current = (await list()).items[0];
  await member.request("/actions", { op: "setLibraryRole", team, ...current, role: "librarian" }, 403);
  await set("librarian");
  const elevated = await item(b);
  await elevated.getByRole("menuitem",{ name:"Share", exact:true }).waitFor();
  await elevated.getByText("Rename", { exact: true }).waitFor();
  await b.goto(url+"&folder="+root.id);
  await click(b,"Folder actions");
  await b.getByRole("menuitem",{name:"Share",exact:true}).waitFor();
  await set("editor");
  assert.deepEqual(errors, []);
  console.log(
    "Roles compared, admin assignment, contributor update, blocked trash/upload, mobile explanation, denied promotion and librarian access passed",
  );
} catch (e) {
  await snap(a, "roles-fail-admin");
  await snap(b, "roles-fail-member");
  console.error(errors);
  throw e;
} finally {
  await browser.close();
}
