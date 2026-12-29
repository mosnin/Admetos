// A picker can be several dialogs deep. Run this with the real Files
// store. Device selection and a private upload are not a send or a grant.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, webkit, firefox } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const tag = randomUUID().slice(0, 6);
const owner = as("owner"),
  member = as("member");
const page = await browser.newPage({ viewport: { width: 1240, height: 840 }, reducedMotion: "reduce" });
const button = (where, name) => where.getByRole("button", { name, exact: true });
const dialog = (name) => page.locator('dialog[open][aria-label="' + name + '"]');
const pick = dialog("Choose from Files");
const review = dialog("Upload to Files");
const job = dialog("Uploads in Only me");
const chat = dialog("Ask Files in Chat");
const errors = [],
  starts = [],
  sent = [],
  completed = [];
page.setDefaultTimeout(18000);
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  if (r.method() !== "POST") return;
  const path = new URL(r.url()).pathname;
  if (path === "/api/drive/uploads") starts.push(r.postDataJSON());
  if (path.startsWith("/api/chat") || path.endsWith("/shares")) sent.push(path);
});
page.on("response", (r) => {
  if (r.ok() && new URL(r.url()).pathname.endsWith("/complete")) completed.push(r);
});
const snap = async (id) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/pick-" + engine + "-" + id + ".png", animations: "disabled" });
};
const device = async (...names) => {
  const choose = page.waitForEvent("filechooser");
  await button(pick, "Upload from device").click();
  await (
    await choose
  ).setFiles(names.map((name) => ({ name, mimeType: "text/plain", buffer: Buffer.from("Launch day is April 12 in Iceland.") })));
  await review.waitFor();
};
const drop = async (name) =>
  pick.locator(".embed-results").evaluate((node, name) => {
    const dt = new DataTransfer();
    dt.items.add(new File(["Drawn on the tablet."], name, { type: "text/plain" }));
    for (const type of ["dragover", "drop"]) {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, "dataTransfer", { value: dt });
      node.dispatchEvent(ev);
      if (!ev.defaultPrevented) throw Error("File drop escaped the picker");
    }
  }, name);
async function open() {
  await page.goto(origin + "/chat");
  await button(page, "Ask Files").click();
  await button(chat, "Choose sources").click();
  await button(pick, "Upload from device").waitFor();
}
async function fits(scope) {
  assert(
    await scope.evaluate((d) => d.scrollWidth <= d.clientWidth + 1 && d.getBoundingClientRect().bottom <= innerHeight + 1),
    "Upload dialog escaped the viewport",
  );
}
try {
  const same = "Field notes " + tag + ".txt",
    kept = "Field notes " + tag + " (2).txt";
  const original = await upload(same, Buffer.from("Shared edition"), { space: "private" });
  await owner.post("/items/" + original.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  await open();
  await device("Cancel.txt");
  await button(review, "Cancel").click();
  await review.waitFor({ state: "detached" });
  assert.equal(starts.length, 0);
  await device(same, "Skip me.txt", "Changing " + tag + ".txt");
  await button(review, "Remove Skip me.txt").click();
  await review.getByText("Keeping both as", { exact: false }).waitFor();
  assert((await review.innerText()).includes(kept));
  await fits(review);
  await snap("review");
  await button(review, "Upload privately").click();
  await button(job, "Select 2 uploads").waitFor();
  assert.equal(starts.length, 2);
  assert(starts.every((r) => r.space === "private" && r.drop?.root === null && !r.replace && r.actor?.workspace === "org_studio"));
  const results = await Promise.all(completed.map((r) => r.json()));
  const first = results.find((f) => f.name === kept),
    changed = results.find((f) => f.name.startsWith("Changing "));
  assert(first && changed && first.id !== original.id);
  assert.equal((await owner.get("/files/" + first.id)).shares.length, 0);
  assert.equal(await (await member.request("/files/" + original.id + "/content")).text(), "Shared edition");
  await member.request("/files/" + first.id + "/content", undefined, 404);
  await upload(changed.name, Buffer.from("Another draft"), { space: "private", replace: changed.id, baseVersionId: changed.versionId });
  await button(job, "Select 2 uploads").click();
  await job.waitFor({ state: "detached" });
  await pick.getByText(/Some uploads changed/).waitFor();
  await button(pick, "Remove " + kept).waitFor();
  assert.equal(await button(pick, "Remove " + changed.name).count(), 0);
  assert.equal(await chat.locator(".files-inquiry .embed-chips").first().locator("button").count(), 0);
  await button(pick, "Use 1 file").click();
  await button(chat, "Remove source " + kept).waitFor();
  await button(chat, "Highlights").click();
  await button(chat, "Get highlights").click();
  await chat.locator("blockquote").filter({ hasText: "Iceland" }).first().waitFor();
  await snap("selected");
  await button(chat, "Choose sources").click();
  const phone = { width: 320, height: 694 };
  await page.setViewportSize(phone);
  const drawn = "Sketch " + tag + ".txt";
  await drop(drawn);
  await review.locator(".embed-access").waitFor();
  await fits(review);
  await snap("phone");
  await button(review, "Upload privately").click();
  await button(job, "Select 1 upload").waitFor();
  await fits(job);
  await button(job, "Select 1 upload").click();
  await button(pick, "Use 2 files").waitFor();
  await fits(pick);
  await snap("chips");
  await button(pick, "Cancel").click();
  await button(chat, "Remove source " + kept).waitFor();
  assert.equal(await button(chat, "Remove source " + drawn).count(), 0);
  assert.equal(starts.length, 3);
  await button(chat, "Choose sources").click();
  const later = "Background " + tag + ".txt";
  let part, release;
  const received = new Promise((r) => (part = r)),
    held = new Promise((r) => (release = r));
  await page.route(
    "**/api/drive/uploads/*/parts/*",
    async (route) => {
      part();
      await held;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    await device(later);
    await button(review, "Upload privately").click();
    await button(job, "Pause").waitFor();
    await Promise.race([received, new Promise((_, reject) => setTimeout(() => reject(Error("Upload part never arrived")), 14000).unref())]);
    await button(job, "Pause").click();
    await button(job, "Continue in background").click();
    await button(pick, "Cancel").click();
    await button(chat, "Done").click();
  } finally {
    release();
  }
  const tray = page.getByRole("complementary", { name: "Uploads" });
  await button(tray, "Resume").click();
  // A transferred file that changed and a background upload remain in the tray.
  await tray.getByText("2 files uploaded", { exact: true }).waitFor();
  assert.equal(await tray.getByText(kept, { exact: true }).count(), 0);
  await tray.getByText(later, { exact: true }).waitFor();
  assert.equal(starts.length, 4);
  assert.deepEqual(sent, []);
  await page.setExtraHTTPHeaders({ "x-fixture-person": "personal" });
  await open();
  assert.equal(await pick.locator('option[value="private"]').count(), 0);
  const personal = "Solo " + tag + ".txt";
  await device(personal);
  await review.getByText(/agents with Files access/).waitFor();
  await fits(review);
  await button(review, "Upload to My files").click();
  await button(dialog("Uploads in My files"), "Select 1 upload").click();
  await button(pick, "Remove " + personal).waitFor();
  assert.equal(await pick.getByLabel("Look in").inputValue(), "workspace");
  await button(pick, "Use 1 file").click();
  await button(chat, "Remove source " + personal).waitFor();
  assert.equal(starts.length, 5);
  assert.equal(starts.at(-1).space, "workspace");
  assert.equal(starts.at(-1).actor.workspace, "org_personal");
  assert.deepEqual(errors, []);
  assert.deepEqual(sent, []);
  console.log(
    engine,
    "Device picker passed review, separate copy, changed version, citation, drag in, 320px, background resume and personal scope",
  );
} catch (e) {
  await snap("error");
  console.log(
    await page
      .locator("dialog[open]")
      .last()
      .innerText({ timeout: 1200 })
      .then((t) => t.slice(-510))
      .catch(() => "No dialog"),
    errors,
  );
  throw e;
} finally {
  await browser.close();
}
