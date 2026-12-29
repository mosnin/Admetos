// Real Files, Web and Collab workers with two loopback-only accounts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

const engine = process.env.FILES_ENGINE || "chromium";
const owner = as("owner");
const member = as("member");
const stamp = randomUUID().slice(0, 8);
const options = { space: "private" };
const subject = await upload("Field review " + stamp + ".txt", Buffer.from("Meeting notes"), options);
const privateName = "Research " + stamp + ".txt";
const otherName = "Reference " + stamp + ".txt";
const doc = await upload(privateName, Buffer.from("First draft"), options);
const other = await upload(otherName, Buffer.from("Private file"), options);
await owner.post("/items/" + subject.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "commenter" });
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const errors = [];
const tab = async (person, phone = false) => {
  const p = await browser.newPage({
    viewport: phone ? { width: 360, height: 820 } : { width: 1330, height: 900 },
    reducedMotion: "reduce",
    extraHTTPHeaders: { "x-fixture-person": person },
  });
  p.setDefaultTimeout(23000);
  p.on("pageerror", (e) => errors.push(e.message));
  return p;
};
const a = await tab("owner");
const b = await tab("member", true);
const button = (p, name) => p.getByRole("button", { name, exact: true });
const click = (p, name) => button(p, name).click();
const dialog = (p, name = "Review file links") => p.getByRole("dialog", { name, exact: true });
const section = (p) => p.locator(".disc > .disc-compose");
const snap = async (p, name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({
      path: join(process.env.FILES_CAPTURE_DIR, "comment-links-" + engine + "-" + name + ".png"),
      animations: "disabled",
    });
};
const link = origin + "/files?item=" + encodeURIComponent(subject.urn) + "&details=1";
async function choose(p, form, names) {
  await click(form, "Attach from Files");
  const pick = dialog(p, "Choose from Files");
  await pick.getByLabel("Look in").selectOption("private");
  for (const name of names) {
    await pick.getByLabel("Find in Files").fill(name);
    await click(pick, "Select " + name);
  }
  await click(pick, "Attach " + names.length + (names.length === 1 ? " file" : " files"));
}
const readable = (r) => r.getByText("Can open this file", { exact: true });
try {
  await a.goto(link);
  const box = section(a);
  const input = box.locator("textarea");
  await input.fill("Compare these @Len");
  const option = box.getByRole("option", { name: "Lena" });
  await option.click();
  await choose(a, box, [privateName, otherName]);
  await click(box, "Send");
  const d = dialog(a);
  await d.getByText("Needs file access", { exact: true }).nth(1).waitFor();
  await d.getByRole("checkbox", { name: "Link this version of " + privateName }).check();
  await snap(a, "review");
  await click(d, "Review sharing " + privateName + " with Lena");
  const sharing = dialog(a, "Share " + privateName);
  const [r] = await Promise.all([
    a.waitForResponse((r) => r.url().endsWith("/" + doc.id + "/shares") && r.request().method() === "POST"),
    click(sharing, "Share"),
  ]);
  assert(r.ok());
  const { share } = await r.json();
  await click(sharing, "Done");
  await readable(d).waitFor();
  await d.getByText("Needs file access", { exact: true }).waitFor();
  assert.equal(await d.getByRole("checkbox", { name: "Link this version of " + privateName }).isChecked(), true);
  await snap(a, "audience");
  await click(d, "Post links anyway");
  const thread = a.locator("[data-file-thread]").filter({ hasText: "Compare these" });
  await thread.waitFor();
  const id = await thread.getAttribute("data-file-thread");
  const path = link + "&thread=" + id;
  const current = await upload(privateName, Buffer.from("Newer draft"), { ...options, replace: doc.id, baseVersionId: doc.versionId });
  const lookup = () => b.locator("[data-file-thread]").filter({ hasText: "Compare these" });
  await b.goto(origin + "/files?view=inbox");
  await b.getByRole("button", { name: /^Comments( |$)/ }).click();
  const note = b.locator(".files-comment-alerts ul>li").filter({ hasText: subject.name }).first();
  await note.locator(".files-activity-head").click();
  await note.getByText("Access needed", { exact: true }).waitFor();
  await note.getByText(privateName, { exact: true }).waitFor();
  assert(!(await note.innerText()).includes(otherName));
  await snap(b, "inbox");
  await note.getByRole("link", { name: /Open in Files/ }).click();
  assert.equal(new URL(b.url()).searchParams.get("thread"), id);
  const visible = lookup().locator(".embed-card").filter({ hasText: privateName });
  await visible.getByText(/newer available/).waitFor();
  const open = visible.getByRole("link", { name: "Open", exact: true });
  const href = new URL(await open.getAttribute("href"), origin);
  assert.equal(href.searchParams.get("version"), doc.versionId);
  assert.notEqual(href.searchParams.get("version"), current.versionId);
  await lookup().getByText("Access needed", { exact: true }).waitFor();
  assert(!(await b.locator("body").innerText()).includes(otherName));
  assert(await lookup().evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await open.waitFor();
  assert(await open.evaluate((el) => el.getBoundingClientRect().bottom <= window.innerHeight));
  await snap(b, "mobile");
  await member.request("/files/" + other.id, undefined, 404);
  // A commenter can discuss an attachment without knowing other members' rights.
  await click(lookup(), "Reply");
  const reply = lookup().locator(".disc-compose");
  const feedback = await upload("Notes " + stamp + ".txt", Buffer.from("Recheck"), options, member);
  await reply.locator("textarea").fill("Check @Rob");
  await reply.getByRole("option", { name: "Robin" }).click();
  await choose(b, reply, [feedback.name]);
  await click(reply, "Send");
  const rd = dialog(b);
  await rd.getByText("Discussion access unknown", { exact: true }).waitFor();
  await snap(b, "reply");
  assert(await rd.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await click(rd, "Post links anyway");
  await lookup().locator(".embed-card").filter({ hasText: feedback.name }).waitFor();
  await owner.post("/shares/" + share.id + "/revoke");
  await b.goto(path);
  await lookup().getByText("Access needed", { exact: true }).nth(1).waitFor();
  assert(!(await b.locator("body").innerText()).includes(privateName));
  await snap(b, "revoked");
  // A stale link cannot be submitted without fresh review.
  await choose(a, box, [otherName]);
  await click(box, "Send");
  await click(d, "Back");
  assert((await button(box, "Remove " + otherName).count()) === 1);
  await click(box, "Send");
  const publish = button(d, "Post with links");
  // Wait until the first review has actually completed. A visible
  // button is disabled while access checks are still in flight.
  await publish.and(d.locator("button:enabled")).waitFor();
  await upload(otherName, Buffer.from("Updated"), { ...options, replace: other.id, baseVersionId: other.versionId });
  await publish.click();
  await d.getByText(/changed during review/).waitFor();
  assert(await publish.isDisabled());
  // A second review must also refuse the now outdated selection.
  await click(d, "Back");
  await click(box, "Send");
  await d.getByText(/changed during review/).waitFor();
  assert(await publish.isDisabled());
  await click(d, "Back");
  await click(box, "Remove " + otherName);
  assert.equal(await a.locator("[data-file-thread]").count(), 1);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Two-person Collab attachments, explicit single-file grant, second private file, phone reply, restricted checks, prior revision, revocation and stale send passed",
  );
} catch (e) {
  for (const [p, label] of [
    [a, "author"],
    [b, "reader"],
  ]) {
    console.error(label, (await p.locator("body").innerText()).slice(-730), errors);
    await snap(p, label + "-failed");
  }
  throw e;
} finally {
  await browser.close();
}
