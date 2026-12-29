import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { origin, as, upload } from "./local-client.mjs";
const o = as("owner"),
  m = as("member"),
  name = "Handbook " + randomUUID().slice(0, 6);
const parent = await o.post("/folders", { name: name + " source", space: "private" });
const root = await o.post("/folders", { name, space: "private", parent: parent.id });
const child = await o.post("/folders", { name: "Editorial", parent: root.id });
const initial = await upload("Feedback.txt", Buffer.from("One"), { folder: child.id });
const file = await upload(initial.name, Buffer.from("Two"), { replace: initial.id, baseVersionId: initial.versionId, folder: child.id });
const quota = await o.get("/usage");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const errors = [];
async function actor(user) {
  const page = await browser.newPage({
    extraHTTPHeaders: { "x-fixture-person": user },
    viewport: { width: 1300, height: 895 },
    reducedMotion: "reduce",
  });
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(11000);
  return page;
}
const owner = await actor("owner"),
  member = await actor("member");
const snap = async (p, s) => {
  if (process.env.FILES_CAPTURE_DIR) await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + s + ".png" });
};
const btn = (p, name) => p.getByRole("button", { name, exact: true });
const click = (p, name) => btn(p, name).click();
try {
  await owner.goto(origin + "/files?space=private&folder=" + parent.id);
  await click(owner, "Actions for " + name);
  await owner.getByRole("menuitem", { name: "Hand over management" }).click();
  await owner.getByLabel("New manager").selectOption("usr_lena");
  await owner.getByLabel("Keep access after acceptance").selectOption("viewer");
  await owner.getByRole("checkbox", { name: /reviewed who/ }).check();
  await snap(owner, "handoff-send");
  await click(owner, "Send handoff");
  await btn(owner, "Send handoff").waitFor({ state: "detached" });
  await m.request("/files/" + file.id, undefined, 404);
  await member.goto(origin + "/files?view=inbox");
  await member.locator(".handoff-list article").filter({ hasText: name }).getByRole("button", { name: "Review handoff" }).click();
  await member.getByText(/Previous manager · Viewer/).waitFor();
  await snap(member, "handoff-review");
  await click(member, "Accept handoff");
  await member.getByRole("link", { name: "Open " + name }).click();
  await click(member, "Editorial");
  await btn(member, "Feedback.txt").waitFor();
  const inspect = async (page, expected) => {
    await click(page, "Actions for Feedback.txt");
    await page.getByRole("menuitem", { name: "View details", exact: true }).click();
    const panel = page.locator(".files-inspector");
    await panel.getByText("Managed by", { exact: true }).waitFor();
    assert.equal(await panel.locator("dt").filter({ hasText: "Managed by" }).locator("+ dd").textContent(), expected);
    await snap(page, "handoff-inspect-" + expected);
    await click(page, "Close details");
  };
  await inspect(member, "You");
  const fresh = await m.get("/files/" + file.id),
    prior = await o.get("/files/" + file.id);
  assert.equal(fresh.versions.length, 2);
  assert.ok(!fresh.item.readOnly);
  assert.equal(prior.item.readOnly, true);
  assert.equal(prior.item.versionId, file.versionId);
  assert.equal((await o.get("/usage")).bytes, quota.bytes);
  await owner.goto(origin + "/files?folder=" + child.id);
  await inspect(owner, "Lena");
  await owner.goto(origin + "/files?space=private&folder=" + parent.id);
  await owner.locator(".files-browser").waitFor();
  assert.equal(await btn(owner, name).count(), 0);
  await click(owner, "Files settings");
  await owner.getByRole("menuitem", { name: "Member and team departures" }).click();
  await owner.getByText("No departures to review.").waitFor();
  assert.deepEqual(errors, []);
  console.log("Manager handoff, Inbox acceptance, retained viewer, private tree, previous versions and unchanged quota passed");
} catch (e) {
  for (const [p, title] of [
    [owner, "sender"],
    [member, "recipient"],
  ]) {
    console.error((await p.locator("body").innerText()).slice(-530));
    await snap(p, "handoff-" + title + "-error");
  }
  console.error(errors);
  throw e;
} finally {
  await browser.close();
}
