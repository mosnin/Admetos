import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium";
const member = as("member"),
  owner = as("owner");
const team = "tem_0123456789abcdefghijklmnop",
  area = "team:" + team;
const headers = { "x-fixture-person": "owner", "x-fixture-team": "design" };
assert.ok((await fetch(origin + "/api/test-only/team", { method: "POST", headers })).ok);
const budget = async () => (await owner.post("/actions", { op: "storageBudgets" })).items.find((b) => b.area === area);
const before = await budget();
const space = "private";
const tag = randomUUID().slice(0, 7);
const name = "Sprint " + tag;
const root = await member.post("/folders", { space, name });
const sub = await member.post("/folders", { space, name: "Documents", parent: root.id });
const first = Buffer.from("Proposal " + tag),
  second = Buffer.from("Revised " + tag);
const options = { space, folder: sub.id };
const original = await upload("Plan.txt", first, options, member);
const file = await upload(original.name, second, { ...options, replace: original.id, baseVersionId: original.versionId }, member);
await member.post("/items/" + file.id + "/shares", { to: { kind: "link", days: 7 }, role: "viewer" });
const cost = await member.get("/usage");
await owner.request("/files/" + file.id, undefined, 404);
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const p = await browser.newPage({
  viewport: { width: 1280, height: 900 },
  reducedMotion: "reduce",
  extraHTTPHeaders: { ...headers, "x-fixture-person": "member" },
});
const issues = [];
p.setDefaultTimeout(17000);
p.on("pageerror", (e) => issues.push(e.message));
const btn = (name) => p.getByRole("button", { name, exact: true });
const action = (name) => p.getByRole("menuitem", { name, exact: true });
const modal = p.getByRole("dialog", { name: "Move to team library", exact: true });
const confirm = modal.getByRole("button", { name: "Move to team", exact: true });
const agree = modal.getByRole("checkbox");
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/transfer-" + engine + "-" + name + ".png", animations: "disabled" });
};
try {
  await p.goto(origin + "/files?space=private&folder=" + root.id);
  await btn("Documents").waitFor();
  const open = async () => {
    await btn("Folder actions").click();
    await action("Move to team library…").click();
    await modal.getByText(/2 versions/).waitFor();
    assert.equal(await modal.getByRole("combobox", { name: "Team library" }).inputValue(), team);
    assert.equal(await confirm.isDisabled(), true);
    assert.ok((await modal.innerText()).includes("1 link or upload request"));
  };
  await open();
  await snap("review");
  await btn("Cancel").click();
  await modal.waitFor({ state: "hidden" });
  assert.equal((await member.get("/files/" + file.id)).shares.length, 1);
  await open();
  await agree.check();
  // The preflight is tied to every active direct grant in the tree.
  await member.post("/items/" + file.id + "/shares", { to: { kind: "person", id: "usr_robin" }, role: "viewer" });
  await confirm.click();
  await modal.getByRole("alert").waitFor();
  await btn("Review again").click();
  await modal.getByText(/1 direct grant/).waitFor();
  assert.equal(await agree.isChecked(), false);
  await p.setViewportSize({ width: 320, height: 680 });
  await agree.check();
  assert.ok(await modal.evaluate((d) => d.scrollWidth <= d.clientWidth + 1 && d.getBoundingClientRect().bottom <= innerHeight + 1));
  await snap("phone");
  await confirm.click();
  await modal.waitFor({ state: "hidden" });
  await btn(name).waitFor();
  assert.equal(new URL(p.url()).searchParams.get("space"), area);
  await btn(name).click();
  await btn("Documents").click();
  await btn(file.name).waitFor();
  const moved = await owner.get("/files/" + file.id);
  assert.equal(moved.item.versionId, file.versionId);
  assert.equal(moved.item.space, area);
  assert.equal(moved.versions.length, 2);
  assert.equal(moved.shares.length, 0);
  assert.equal((await member.get("/usage")).bytes, cost.bytes);
  assert.equal((await budget()).used - before.used, first.length + second.length);
  assert.deepEqual(issues, []);
  console.log(
    engine,
    "reviewed and canceled, refused a new grant, re-reviewed at 320px, transferred a folder and versions, preserved account usage and charged only the destination",
  );
} catch (e) {
  await snap("error");
  console.error(p.url(), (await p.locator("body").innerText()).slice(-950), issues);
  throw e;
} finally {
  await browser.close();
}
