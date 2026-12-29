import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const tag = randomUUID().slice(0, 7),
  owner = as("owner"),
  member = as("member");
const folder = await owner.post("/folders", { name: "Meetings " + tag, space: "private" });
const file = await upload("Review " + tag + ".txt", Buffer.from("Research goals"), { folder: folder.id });
const page = await browser.newPage({ viewport: { width: 1320, height: 897 }, reducedMotion: "reduce", timezoneId: "America/New_York" });
page.setDefaultTimeout(14000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const ids = Array.from({ length: 4 }, (_, n) => "con_" + String(n).padStart(26, "0"));
const calls = [];
let stale = false;
const event = { title: "Tide and harbor review", start: "2026-03-08T14:00:00Z", ref: "e".repeat(64), count: 2 };
const account = (n, owner, status, toolkit = "googlecalendar") => ({
  id: ids[n],
  owner,
  toolkit,
  account: "person" + n + "@example.test",
  grants: [],
  status,
  connectedAt: "2026-02-01T00:00:00Z",
  label: "Calendar",
  provider: "composio",
});
// Substitute only the read-only calendar responses. The shell, directory,
// file, per-person grants, verification, access and revoke path are real.
await page.route("**/api/connections", (r) =>
  r.fulfill({
    json: [account(0, "me", "active"), account(1, "workspace", "active"), account(2, "me", "revoked"), account(3, "me", "active", "gmail")],
  }),
);
await page.route("**/api/drive/meetings", async (route) => {
  const req = route.request();
  const value = req.postDataJSON();
  calls.push({ ...value, context: !!req.headers()["x-files-context"] });
  if (value.day.pick && stale) return route.fulfill({ status: 409, json: { error: "conflict" } });
  await route.fulfill({
    json: value.day.pick
      ? { kind: "attendees", meeting: event, ignored: 1, attendees: ["lena@example.test", "outside@example.test"] }
      : { kind: "meetings", meetings: [event], skipped: 1, truncated: false },
  });
});
const dialog = page.getByRole("dialog", { name: "Meeting attendees", exact: true });
const picker = page.getByRole("dialog", { name: "Choose a calendar meeting", exact: true });
const click = (name, at = dialog) => at.getByRole("button", { name, exact: true }).click();
const snap = async (label) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + label + ".png" });
};
const none = async () => {
  await member.request("/files/" + file.id, undefined, 404);
  assert.deepEqual((await owner.get("/files/" + file.id)).shares, []);
  assert.deepEqual(await owner.post("/actions", { op: "invitations", id: file.id }), []);
};
const pickMeeting = async (at) => {
  const n = calls.length;
  await click("Linked calendar", at);
  const select = picker.getByLabel("Google Calendar");
  await select.waitFor();
  assert.equal(await select.locator("option").count(), 1);
  assert.equal(await select.inputValue(), ids[0]);
  await picker.getByLabel("Meeting date").fill("2026-03-08");
  assert.equal(calls.length, n);
  await click("Find meetings", picker);
  await picker.getByText(event.title).waitFor();
  const current = calls.at(-1);
  assert.equal(current.day.from, "2026-03-08T05:00:00.000Z");
  assert.equal(current.day.until, "2026-03-09T04:00:00.000Z");
  assert.equal(current.context, true);
  assert(!(await picker.innerText()).includes("outside@example.test"));
  if (at === dialog) await snap(n ? "meeting-calendar-mobile" : "meeting-calendar");
  assert(await picker.evaluate((el) => el.scrollWidth <= el.clientWidth + 2));
  await picker.getByRole("button", { name: /Tide and harbor review/ }).click();
  await picker.waitFor({ state: "detached" });
  assert.equal(calls.length, n + 2);
  assert.equal(calls.at(-1).day.pick, event.ref);
};
const choose = async () => {
  await pickMeeting(dialog);
  const lena = dialog.getByLabel("Select lena@example.test");
  await lena.waitFor();
  assert.equal(await dialog.getByRole("checkbox", { checked: true }).count(), 0);
  await dialog.getByText(/Outside the verified directory/).waitFor();
  await lena.check();
  await dialog.getByLabel("Role for lena@example.test").selectOption("commenter");
  await click("Review access (1)");
  await dialog.getByText(/again before sharing/).waitFor();
  await none();
};
try {
  await page.goto(origin + "/files?folder=" + folder.id);
  await click("Actions for " + file.name, page);
  await page.getByRole("menuitem", { name: "Share", exact: true }).click();
  await click("Share with meeting attendees", page);
  await choose();
  stale = true;
  await click("Share with 1");
  await dialog.getByText(/No access was granted/).waitFor();
  assert.equal(await dialog.getByRole("checkbox").count(), 0);
  await none();
  stale = false;
  await page.setViewportSize({ width: 393, height: 830 });
  await choose();
  await click("Share with 1");
  await dialog.getByText("1 active of 1 requested").waitFor();
  assert.equal(calls.length, 6);
  assert.deepEqual(calls[4], calls[5]);
  assert.equal((await member.post("/actions", { op: "access", id: file.id })).role, "commenter");
  assert.deepEqual(await owner.post("/actions", { op: "invitations", id: file.id }), []);
  await click("Revoke");
  await dialog.getByText("0 active of 1 requested").waitFor();
  await none();
  await page.goto(origin + "/files?space=private");
  await page.setViewportSize({ width: 1180, height: 880 });
  await click("New", page);
  await page.getByRole("menuitem", { name: "Meeting folder", exact: true }).click();
  const project = page.getByRole("dialog", { name: "New meeting folder" });
  const review = page.getByRole("dialog", { name: "Review meeting folder" });
  const creates = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/drive/actions") && r.method() === "POST" && r.postDataJSON()?.op === "createProject")
      creates.push(r.postDataJSON());
  });
  const prepare = async (first) => {
    await pickMeeting(project);
    assert.equal(await project.getByLabel("Folder name").inputValue(), event.title);
    assert.equal(await project.locator("input[type=date]").inputValue(), "2026-03-08");
    await project.getByText(/1 other workspace member matches/).waitFor();
    await project.getByText("People · 0 of 12").waitFor();
    if (first) {
      await click("Choose files", project);
      await page.getByLabel("Find in Files").fill(file.name);
      await click("Select " + file.name, page);
      await click("Include 1 file", page);
    }
    await click("Add Lena", project);
    await click("Review folder", project);
    await review.getByText(/check the guest list again/).waitFor();
    await review.getByText(/Can’t open this link/).waitFor();
  };
  await prepare(true);
  stale = true;
  await click("Create meeting folder", review);
  await project.getByText(/No folder was created/).waitFor();
  assert.equal(creates.length, 0);
  stale = false;
  await prepare(false);
  await snap("meeting-calendar-project");
  await click("Create meeting folder", review);
  await page.getByText("Meeting files · 2026-03-08").waitFor();
  assert.equal(creates.length, 1);
  assert.equal(JSON.stringify(creates).includes("outside@example.test"), false);
  const projectId = new URL(page.url()).searchParams.get("folder");
  const receipt = await member.post("/actions", { op: "access", id: projectId });
  assert.equal(receipt.role, "viewer");
  await none();
  assert.equal(calls.length, 12);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Personal calendar, DST, meeting selection, changed guest list, grants, mobile revoke and reviewed project folder passed",
  );
} catch (error) {
  console.error((await page.locator("body").innerText()).slice(-700), errors.slice(-3));
  await snap("meeting-linked-failed-" + engine);
  throw error;
} finally {
  await browser.close();
}
