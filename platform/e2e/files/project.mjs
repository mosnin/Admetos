import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
const tag = randomUUID().slice(0, 6),
  owner = as("owner"),
  member = as("member");
const note = await upload("Confidential " + tag + ".txt", Buffer.from("Original " + tag), { space: "private" });
const copy = await upload("Agenda " + tag + ".md", Buffer.from("# Plans " + tag), { space: "private" });
const third = await upload("Travel " + tag + ".txt", Buffer.from("Day 1"), { space: "workspace" });
const name = "Project " + tag;
const ref = origin + "/files?workspace=org_studio&item=urn:admetos:drive:file:" + note.id;
const bytes = Buffer.from(
  [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "DTSTART:20270218T130000Z",
    "SUMMARY:" + name,
    "ATTENDEE:mailto:lena@example.test",
    "ATTENDEE:mailto:elsewhere@example.test",
    "ATTACH:" + ref,
    "ATTACH:" + ref + "&space=private",
    "ATTACH:https://outside.invalid/missing",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n"),
);
const invitation = await upload("Planning " + tag + ".ics", bytes, { space: "private" });
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const errors = [],
  outside = [];
const snap = async (page, title) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + title + ".png", animations: "disabled" });
};
const windowFor = async (who, phone) => {
  const p = await browser.newPage({
    viewport: phone ? { width: 394, height: 860 } : { width: 1366, height: 935 },
    extraHTTPHeaders: { "x-fixture-person": who },
    reducedMotion: "reduce",
  });
  p.setDefaultTimeout(13500);
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("request", (r) => {
    if (r.url().includes("outside.invalid")) outside.push(r.url());
  });
  return p;
};
const page = await windowFor("owner", false);
const button = (name) => page.getByRole("button", { name, exact: true });
const click = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) console.log(name);
  await button(name).click();
};
try {
  await page.goto(origin + "/files?space=private");
  await click("New");
  await page.getByRole("menuitem", { name: "Meeting folder", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "New meeting folder" });
  await modal.getByLabel("Meeting invitation").setInputFiles({ name: "Event.ics", buffer: bytes, mimeType: "text/calendar" });
  await modal.getByText(/Skipped 1 attachment/).waitFor();
  assert.equal(await modal.getByLabel("Folder name").inputValue(), name);
  assert.equal(await modal.getByText(/From calendar/).count(), 1);
  await modal.getByLabel("Folder name").fill("Another title");
  await click("Calendar file in Files");
  assert.equal(await page.getByLabel("Look in").inputValue(), "matching");
  await page.getByLabel("Find in Files").fill(invitation.name);
  await click("Select " + invitation.name);
  await click("Read 1 file");
  await modal.getByText(/Skipped 1 attachment/).waitFor();
  await page.waitForFunction((value) => [...document.querySelectorAll("dialog[open] input")].some((input) => input.value === value), name);
  assert.equal(await modal.getByLabel("Folder name").inputValue(), name);
  assert.equal(await modal.getByText(/From calendar/).count(), 1);
  await click("Choose files");
  await page.getByLabel("Find in Files").fill(copy.name);
  await click("Select " + copy.name);
  await click("Include 2 files");
  await modal.getByLabel("Include " + copy.name + " as").selectOption("copy");
  await click("Add Lena");
  await modal.getByLabel("Role for Lena").selectOption("commenter");
  await click("Review folder");
  await page.getByText("Can’t open this link · Lena").waitFor();
  await snap(page, "meeting-project");
  assert.equal((await owner.get("/files/" + note.id)).shares.length, 0);
  await page.setViewportSize({ width: 390, height: 828 });
  assert.ok(await page.locator("dialog[open]").evaluate((d) => d.scrollWidth <= d.clientWidth + 2));
  await snap(page, "meeting-project-phone");
  await click("Create meeting folder");
  await page.getByText("Meeting files · 2027-02-18").waitFor();
  const folder = new URL(page.url()).searchParams.get("folder");
  assert.ok(folder);
  const access = await member.post("/actions", { op: "access", id: folder });
  assert.equal(access.role, "commenter");
  const theirs = await member.post("/actions", { op: "projectLinks", folder });
  assert.equal(theirs.items.length, 1);
  assert.deepEqual(Object.keys(theirs.items[0]), ["link"]);
  const list = await member.get("?folder=" + folder);
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].name, copy.name);
  assert.notEqual(list.items[0].id, copy.id);
  await page.setViewportSize({ width: 1366, height: 935 });
  await click("Add links");
  await page.getByLabel("Find in Files").fill(third.name);
  await click("Select " + third.name);
  await click("Link 1 file");
  await page.getByText(/Added 1 link/).waitFor();
  await snap(page, "project-folder");
  const other = await windowFor("member", true);
  await other.goto(origin + "/files?folder=" + folder);
  await other.getByText("Link unavailable", { exact: true }).waitFor();
  const links = other.getByRole("region", { name: "Meeting files" });
  await links.getByText(third.name).waitFor();
  assert.equal(await other.getByText(note.name).count(), 0);
  assert.equal(await links.getByRole("button", { name: "Add links" }).count(), 0);
  await snap(other, "project-recipient");
  await links.getByText(third.name).click();
  await other.getByText("Day 1", { exact: true }).first().waitFor();
  await click("Remove link to " + third.name);
  await page.getByText("Link removed. The original is unchanged.").waitFor();
  assert.equal((await member.get("/files/" + third.id)).item.name, third.name);
  assert.deepEqual(outside, []);
  assert.deepEqual(errors, []);
  console.log("Calendar and manual meeting files, deduplication, private links, explicit copies, role and mobile access passed");
} catch (e) {
  console.error((await page.locator("body").innerText()).slice(-1100), errors);
  await snap(page, "project-failed");
  throw e;
} finally {
  await browser.close();
}
