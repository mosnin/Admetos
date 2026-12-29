// Active local identities only. No external invitations, mail or push services.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { chromium, firefox, webkit } from "playwright-core";
import { origin, as, upload } from "./local-client.mjs";
assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");

const engine = process.env.FILES_ENGINE ?? "chromium";
const owner = as("owner"),
  member = as("member"),
  lee = as("reviewer");
const tag = randomUUID().slice(0, 7);
const root = await owner.post("/folders", { space: "private", name: "Survey " + tag });
const data = Buffer.from("The workshop starts at the pier.");
const file = await upload("Travel notes " + tag + ".md", data, { space: "private", folder: root.id });
const url = origin + "/files?space=private&folder=" + root.id;
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({
  extraHTTPHeaders: { "x-fixture-cases": "enabled" },
  timezoneId: "UTC",
  reducedMotion: "reduce",
  viewport: { width: 1280, height: 828 },
});
page.setDefaultTimeout(16500);
const errors = [],
  remote = [];
let scans = 0;
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  if (/^https?:/.test(r.url()) && new URL(r.url()).origin !== origin) remote.push(new URL(r.url()).hostname);
});
const dialog = (name) => page.getByRole("dialog", { name, exact: true });
const parent = dialog("Share " + file.name),
  choose = dialog("Share with people"),
  review = dialog("Review access"),
  done = dialog("Access updated");
const button = (name, scope = page) => scope.getByRole("button", { name, exact: true });
const click = (name, scope) => button(name, scope).click();
const entry = choose.getByRole("combobox", { name: "Find a person" });
const paste = async (text) =>
  entry.evaluate((el, text) => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { getData: () => text } });
    el.dispatchEvent(event);
  }, text);
const shares = async () => (await owner.get("/files/" + file.id)).shares;
const inspect = async (name, scope) => {
  await scope.waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.waitForTimeout(180);
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/people-" + engine + "-" + name + ".png", animations: "disabled" });
  const fits = await scope.evaluate(
    (d) =>
      [d, d.querySelector(".files-many")].every((n) => n.scrollWidth <= n.clientWidth + 1) &&
      d.getBoundingClientRect().right <= innerWidth + 1,
  );
  assert(fits, name + " overflow");
  if (engine === "chromium") {
    const problems = await scope.evaluate(async (el) =>
      (
        await axe.run(el, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          resultTypes: ["violations"],
        })
      ).violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
    );
    assert.deepEqual(problems, []);
    scans++;
  }
};
let step = "open";
try {
  if (engine === "chromium") await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  await page.goto(url);
  await click("Actions for " + file.name);
  await page.getByRole("menuitem", { name: "Share", exact: true }).click();
  await click("Share with several people", parent);
  await entry.waitFor();
  await paste("lena@example.test, missing@example.test");
  await choose.getByText(/No one was added/).waitFor();
  assert.equal(await choose.locator(".files-many-list li").count(), 0);
  await paste("lena@example.test; LEE@example.test\n lena@example.test");
  await choose.getByText("2 people selected").waitFor();
  await click("Remove Lee", choose);
  await click("Remove Lena", choose);
  assert.equal(await button("Review access", choose).isDisabled(), true);
  await click("Cancel", choose);
  assert.deepEqual(await shares(), []);
  step = "existing choice";
  await parent.getByLabel("Find a person").fill("Lena");
  await parent.getByRole("option", { name: /Lena/ }).click();
  await click("Add another person", parent);
  await choose.getByText("1 person selected").waitFor();
  await entry.fill("Lee");
  await entry.press("ArrowDown");
  await entry.press("Enter");
  await choose.getByText("2 people selected").waitFor();
  const all = choose.getByLabel("Access for everyone selected");
  await choose.getByLabel("Access for Lena").selectOption("editor");
  assert.equal(await all.inputValue(), "");
  await choose.getByLabel("Access for Lee").selectOption("editor");
  assert.equal(await all.inputValue(), "editor");
  await all.selectOption("commenter");
  await choose.getByLabel("Access for Lee").selectOption("editor");
  const year = new Date().getUTCFullYear() + 1;
  const until = year + "-05-12T16:30";
  const note = "Bring the maps " + tag;
  await choose.getByLabel("Grant expiry").fill(until);
  await choose.getByLabel("Notify new recipients").check();
  await choose.getByLabel("Message (optional)").fill(note);
  await inspect("selected", choose);
  step = "reject stale";
  await click("Review access", choose);
  await review.getByText("No access → Can comment").waitFor();
  await review.getByText("No access → Can edit").waitFor();
  await inspect("review", review);
  const now = Date.now();
  await page.clock.setFixedTime(now + 11 * 60000);
  await click("Back", review);
  await click("Review access", choose);
  await review.getByText(/This review has expired/).waitFor();
  assert(await button("Share with 2 people", review).isDisabled());
  await page.clock.setFixedTime(Date.now());
  await click("Back", review);
  await click("Review access", choose);
  await review.getByText("No access → Can edit").waitFor();
  await owner.post("/actions", { op: "sharing", id: root.id, editorsCanShare: false });
  await click("Share with 2 people", review);
  await choose.getByText(/Nothing was shared/).waitFor();
  assert.deepEqual(await shares(), []);
  assert.equal(
    (await member.post("/actions", { op: "inbox" })).notices.some((n) => n.note === note),
    false,
  );
  step = "confirm on phone";
  await page.setViewportSize({ width: 320, height: 720 });
  await inspect("phone", choose);
  await click("Review access", choose);
  await review.getByText(note).waitFor();
  await inspect("phone-review", review);
  await click("Share with 2 people", review);
  await done.getByText("Shared with 2 people").waitFor();
  await inspect("complete", done);
  await click("Done", done);
  await page.setViewportSize({ width: 1280, height: 828 });
  await parent.locator(".files-grant").filter({ hasText: "Lee" }).waitFor();
  const current = await shares();
  assert.equal(current.length, 2);
  for (const [account, ref, role] of [
    [member, "usr_lena", "commenter"],
    [lee, "usr_lee", "editor"],
  ]) {
    const g = current.find((s) => s.ref === ref);
    assert.equal(g.role, role);
    assert.equal(g.expiresAt, until + ":00.000Z");
    assert.equal((await account.post("/actions", { op: "access", id: file.id })).role, role);
    assert.equal((await account.post("/actions", { op: "inbox" })).notices.filter((n) => n.note === note).length, 1);
    assert.deepEqual(Buffer.from(await (await account.request("/files/" + file.id + "/content")).arrayBuffer()), data);
  }
  step = "existing grants";
  await click("Share with several people", parent);
  await paste("LEE@example.test,lena@example.test");
  await click("Review access", choose);
  await review.getByText("No new grants needed").waitFor();
  assert.equal(await button("Share with 2 people", review).count(), 0);
  await click("Done", review);
  assert.deepEqual(await shares(), current);
  for (const g of current) await owner.post("/shares/" + g.id + "/revoke");
  await member.request("/files/" + file.id, undefined, 404);
  assert.deepEqual(errors, []);
  assert.deepEqual(remote, []);
  console.log(
    engine,
    "member paste, keyboard selection, individual rights, expiry, renewed review, two inboxes, 320px controls, preserved grants and revocation passed",
    scans ? scans + " accessibility checks" : "",
  );
} catch (error) {
  console.error(step, errors, (await page.locator("body").innerText()).slice(-830));
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/people-" + engine + "-failure.png" });
  throw error;
} finally {
  await browser.close();
}
