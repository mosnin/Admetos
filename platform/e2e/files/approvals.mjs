import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { as, upload, origin } from "./local-client.mjs";
const owner = as("owner"),
  member = as("member"),
  label = "Station agreement " + randomUUID().slice(0, 6) + ".txt";
const file = await upload(label, Buffer.from("Report for approval"), { space: "workspace" });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const errors = [];
const user = async (who) => {
  const page = await browser.newPage({
    viewport: { width: 1370, height: 920 },
    reducedMotion: "reduce",
  });
  await page.context().addCookies([{ name: "fixture-person", value: who, url: origin, httpOnly: true, sameSite: "Lax" }]);
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(9800);
  return page;
};
const request = await user("owner"),
  reviewer = await user("member");
const btn = (page, name) => page.getByRole("button", { name, exact: true });
const click = (page, name) => btn(page, name).click();
const snap = async (page, name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
const panel = (page) => page.getByRole("region", { name: "Approvals and locks" });
const url = origin + "/files?details=1&item=" + encodeURIComponent(file.urn);
const state = () => owner.post("/actions", { op: "approvals", id: file.id });
try {
  await request.goto(url);
  await click(request, "Request approval");
  await request.getByRole("checkbox", { name: "Lena" }).check();
  await request.getByLabel("Message", { exact: true }).fill("Check the project dates before release.");
  await snap(request, "request-approval");
  await click(request, "Send request");
  await panel(request).getByText("Waiting · v1").waitFor();
  const pending = (await state()).requests[0];
  assert.equal(pending.state, "pending");
  assert.equal(pending.reviewers[0].user, "usr_lena");
  // Force the host panel to mount before the account request resolves.
  const session = Promise.withResolvers();
  await reviewer.route("**/api/session", async (route) => {
    await session.promise;
    await route.continue();
  });
  try {
    await reviewer.goto(origin + "/governance", { waitUntil: "domcontentloaded" });
    await reviewer.getByText("Held calls", { exact: true }).first().waitFor();
    assert.equal(await reviewer.getByRole("region", { name: "File approvals" }).count(), 0);
  } finally {
    session.resolve();
  }
  await reviewer.getByRole("region", { name: "File approvals" }).getByRole("link").filter({ hasText: label }).waitFor();
  await reviewer.goto(origin + "/files?view=inbox");
  const queue = reviewer.getByRole("region", { name: "File approvals" });
  await queue.getByRole("link").filter({ hasText: label }).click();
  await reviewer.getByLabel("Review comment").fill("Dates verified.");
  await snap(reviewer, "review-decision");
  await click(reviewer, "Approve v1");
  await panel(reviewer).getByText("Approved · v1").waitFor();
  assert.equal((await state()).requests[0].state, "approved");
  await request.reload();
  await panel(request).getByText("Approved · v1").waitFor();
  await click(request, "Lock file");
  await request.getByLabel("Reason visible to readers").fill("Approved for release");
  await click(request, "Confirm lock");
  await panel(request).getByText("Approved for release").waitFor();
  await reviewer.reload();
  await panel(reviewer).getByText("Approved for release").waitFor();
  assert.equal(await btn(reviewer, "Edit file").count(), 0);
  assert.equal(await btn(reviewer, "New version").count(), 0);
  await snap(reviewer, "review-locked");
  await click(request, "Unlock file");
  await click(request, "Confirm release");
  await btn(request, "Check out").waitFor();
  await reviewer.reload();
  await click(reviewer, "Check out");
  await reviewer.getByLabel("Reason visible to readers").fill("Local edits for next term");
  await click(reviewer, "Confirm check-out");
  await btn(reviewer, "Check in new version").waitFor();
  const download = reviewer.waitForEvent("download");
  await reviewer.getByRole("link", { name: "Download checked-out version" }).click();
  const copy = await download;
  assert.equal(copy.suggestedFilename(), label);
  assert.equal(await readFile(await copy.path(), "utf8"), "Report for approval");
  await reviewer.getByLabel("Choose a new version").evaluate((input, name) => {
    const data = new DataTransfer();
    data.items.add(new File(["Older edit"], name, { type: "text/plain", lastModified: 1 }));
    input.files = data.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, label);
  const check = reviewer.getByRole("dialog", { name: "Review check-in" });
  await check.getByText(/local file is older/i).waitFor();
  await check.getByRole("button", { name: "Save a separate copy" }).waitFor();
  await snap(reviewer, "older-check-in");
  await check.getByRole("button", { name: "Cancel" }).click();
  assert.equal((await state()).version, pending.version);
  await reviewer
    .getByLabel("Choose a new version")
    .setInputFiles({ name: label, mimeType: "text/plain", buffer: Buffer.from("Project next term") });
  await click(reviewer, "Check in changes");
  await reviewer.getByText(/Version 2 · Current/).waitFor();
  const after = await state();
  assert.equal(after.lock, undefined);
  assert.notEqual(after.version, pending.version);
  assert.equal(after.requests[0].version, pending.version);
  assert.equal(after.requests[0].state, "approved");
  assert.deepEqual(
    (await member.post("/actions", { op: "approvalQueue", view: "mine" })).items.filter((r) => r.file === file.id),
    [],
  );
  assert.deepEqual(errors, []);
  console.log("Approval queue, two browser sessions, pinned vote, freeze, unlock, download and guarded check-in passed");
} catch (e) {
  for (const [page, name] of [
    [request, "request"],
    [reviewer, "review"],
  ]) {
    await snap(page, "error-" + name);
    console.error((await page.locator("body").innerText()).slice(-1500));
  }
  throw e;
} finally {
  await browser.close();
}
