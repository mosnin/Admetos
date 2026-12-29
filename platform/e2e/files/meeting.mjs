import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
const tag = randomUUID().slice(0, 6);
const owner = as("owner"),
  member = as("member");
const folder = await owner.post("/folders", { name: "Fieldwork " + tag, space: "private" });
const file = await upload("Survey " + tag + ".txt", Buffer.from("Task checklist"), { folder: folder.id });
await owner.post("/items/" + folder.id + "/shares", { role: "viewer", to: { kind: "person", id: "usr_lena" } });
const calendar = Buffer.from(
  [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "DTSTART:20261117T130000Z",
    "SUMMARY:Fieldwork review · " + tag,
    "ORGANIZER:mailto:robin@example.test",
    'ATTENDEE;CN="Not Lena":mailto:lena@example.test',
    "ATTENDEE;PARTSTAT=ACCEPTED:mailto:Lena@example.test",
    "ATTENDEE:mailto:eli@example.test",
    "ATTENDEE;PARTSTAT=DECLINED:mailto:somebody@example.net",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n"),
);
const invitation = await upload("Fieldwork " + tag + ".ics", calendar, { space: "private" });
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({ viewport: { width: 1366, height: 950 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(15500);
const btn = (name) => page.getByRole("button", { name, exact: true });
const click = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) console.log(name);
  await btn(name).click();
};
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png", animations: "disabled" });
};
const meeting = page.getByRole("dialog", { name: "Meeting attendees" });
const box = (email) => meeting.getByRole("checkbox", { name: "Select " + email + "@example.test" });
const invitations = () => owner.post("/actions", { op: "invitations", id: file.id });
const access = () => member.post("/actions", { op: "access", id: file.id });
try {
  await page.goto(origin + "/files?folder=" + folder.id);
  await click("Actions for " + file.name);
  await page.getByRole("menuitem", { name: "Share", exact: true }).click();
  const field = page.getByLabel("Find a person");
  await page.getByText("Recently shared with").waitFor();
  assert.equal(await field.inputValue(), "");
  await field.fill("lena@exa");
  await field.press("ArrowDown");
  await field.press("Enter");
  await page.getByText(/Current access/).waitFor();
  await page.locator(".files-permission-tree summary").first().click();
  const location = page.getByRole("link", { name: "Open " + folder.name });
  await location.waitFor();
  assert.equal(new URL(await location.getAttribute("href"), origin).searchParams.get("folder"), folder.id);
  await snap("permissions");
  await click("Share with meeting attendees");
  await meeting.getByLabel("Calendar invitation").setInputFiles({ name: "Meeting.ics", buffer: calendar, mimeType: "text/calendar" });
  await box("lena").waitFor();
  assert.ok(await box("robin").isDisabled());
  assert.equal(await box("lena").count(), 1);
  assert.equal(await meeting.getByRole("checkbox", { checked: true }).count(), 0);
  assert.equal(await meeting.getByText(/somebody|Not Lena/).count(), 0);
  await meeting.getByRole("button", { name: "Cancel" }).click();
  assert.equal((await invitations()).length, 0);
  assert.deepEqual((await owner.get("/files/" + file.id)).shares, []);
  await click("Share with meeting attendees");
  await click("From Files");
  assert.equal(await page.getByLabel("Look in").inputValue(), "matching");
  const input = page.locator('input[aria-label="Choose files on device"]');
  assert.equal(await input.getAttribute("accept"), ".ics");
  assert.equal(await input.getAttribute("multiple"), null);
  await input.setInputFiles({ name: "Notes.txt", buffer: calendar, mimeType: "text/calendar" });
  const reviewDevice = page.getByRole("dialog", { name: "Upload to Files", exact: true });
  await reviewDevice.getByRole("alert").filter({ hasText: ".ics" }).waitFor();
  assert(await reviewDevice.getByRole("button", { name: "Upload privately" }).isDisabled());
  await reviewDevice.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByLabel("Find in Files").fill(tag);
  await page.getByText("Search results", { exact: true }).waitFor();
  const select = page.getByRole("button", { name: "Select " + invitation.name, exact: true });
  await select.waitFor();
  assert.equal(await page.getByRole("button", { name: "Select " + file.name, exact: true }).count(), 0);
  await snap("meeting-invitations");
  await select.click();
  await click("Read 1 file");
  await box("lena").check();
  await box("eli").check();
  await meeting.getByLabel("Role for lena@example.test").selectOption("commenter");
  await meeting.getByLabel("Message for each person").fill("Please review the route.");
  await snap("meeting");
  await click("Review access (2)");
  await meeting.getByText(/outside the directory/).waitFor();
  await page.setViewportSize({ width: 400, height: 850 });
  await meeting.getByText(/After sharing/).waitFor();
  await snap("meeting-phone");
  assert.equal((await invitations()).length, 0);
  assert.equal((await access()).role, "viewer");
  await click("Share with 2");
  await meeting.getByText("2 active of 2 requested").waitFor();
  assert.equal((await access()).role, "commenter");
  assert.equal((await invitations())[0].state, "pending");
  assert.equal((await invitations())[0].email, "eli@example.test");
  await meeting.getByRole("button", { name: "Revoke" }).first().click();
  await meeting.getByText("1 active of 2 requested").waitFor();
  await meeting.getByRole("button", { name: "Revoke" }).last().click();
  await meeting.getByText("0 active of 2 requested").waitFor();
  assert.equal((await access()).role, "viewer");
  assert.ok(!(await invitations()).some((i) => i.state === "pending"));
  assert.deepEqual(errors, []);
  console.log("Recent contacts, parent disclosure, local and stored calendar review, skip, verify, invite and revoke passed");
} catch (e) {
  console.error((await page.locator("body").innerText()).slice(-1000), errors);
  await snap("meeting-failed");
  throw e;
} finally {
  await browser.close();
}
