import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
const sender = as("personal"),
  guest = as("other");
const tag = randomUUID().slice(0, 8),
  note = "Please review " + tag;
const file = await upload("Budget " + tag + ".md", Buffer.from("# Budget\n\nQuarterly forecast"), {}, sender);
const id = file.id,
  path = "/files/" + id;
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const problems = [];
const actor = async (person, tz, viewport) => {
  const p = await browser.newPage({
    timezoneId: tz,
    locale: "en-US",
    viewport,
    reducedMotion: "reduce",
    extraHTTPHeaders: { "x-fixture-person": person },
  });
  p.setDefaultTimeout(17000);
  p.on("pageerror", (e) => problems.push(e.message));
  return p;
};
const a = await actor("personal", "Asia/Kathmandu", { width: 1340, height: 890 }),
  b = await actor("other", "America/Chicago", { width: 375, height: 812 });
const btn = (loc, name) => loc.getByRole("button", { name, exact: true });
const preview = async (loc) => {
  await loc.goto(origin + "/files?item=" + encodeURIComponent(file.urn));
};
const inbox = async (loc) => {
  await loc.goto(origin + "/files?view=inbox");
  await loc.getByRole("heading", { name: "Files inbox" }).waitFor();
};
const row = (loc, text = file.name) => loc.locator(".files-inbox-list li").filter({ hasText: text });
const snap = async (p, n) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/invitation-" + engine + "-" + n + ".png", animations: "disabled" });
};
const invite = async () => (await sender.post("/actions", { op: "invitations", id }))[0];
const mutation = (p, op) =>
  p.waitForResponse(
    (r) => r.url().endsWith("/api/drive/actions") && r.request().method() === "POST" && r.request().postDataJSON()?.op === op,
  );
const doAndCheck = async (p, op, button) => {
  const [r] = await Promise.all([mutation(p, op), button.click()]);
  assert.equal(r.ok(), true, op + " was refused " + r.status());
};
try {
  await a.goto(origin + "/files?q=" + tag);
  await btn(a, "Actions for " + file.name).click();
  await a.getByRole("menuitem", { name: "Share", exact: true }).click();
  const modal = a.getByRole("dialog", { name: "Share " + file.name, exact: true });
  await btn(modal, "Invite an Admetos account by email").click();
  await modal.getByLabel("Admetos account email").fill("eli@example.test");
  await modal.getByLabel("Invitation message").fill(note);
  await btn(modal, "Review invitation").click();
  await modal
    .getByText(/Kathmandu|Katmandu/)
    .first()
    .waitFor();
  await snap(a, "review");
  await btn(modal, "Invite account").click();
  await modal.getByText(/Invitation saved for/).waitFor();
  const pending = await invite();
  assert.equal(pending.state, "pending");
  await btn(modal, "Change access").click();
  await modal.getByLabel("New invitation role").selectOption("commenter");
  await doAndCheck(a, "inviteUpdate", btn(modal, "Save access"));
  const updated = await invite();
  assert.equal(updated.role, "commenter");
  assert.equal(updated.expiresAt, pending.expiresAt);
  await guest.request(path, undefined, 404);
  await inbox(b);
  const incoming = row(b, note);
  await incoming.getByText("Show message").click();
  await snap(b, "receive");
  const quarantine = async (invitation, accepted) => {
    await btn(invitation, "Spam or block").click();
    const dialog = b.getByRole("dialog", { name: "Unwanted invitation" });
    if (accepted) await dialog.getByText(/end your access/).waitFor();
    await snap(b, accepted ? "quarantine-accepted" : "quarantine");
    await btn(dialog, "Cancel").click();
    await btn(invitation, "Spam or block").click();
    await doAndCheck(b, "inviteDecision", btn(dialog, "Move to spam"));
    await invitation.waitFor({ state: "hidden" });
    await guest.request(path, undefined, 404);
    const active = await guest.post("/actions", { op: "inbox" });
    assert.equal(
      active.incoming.some((item) => item.id === pending.id),
      false,
    );
    await btn(b, "View spam").click();
    const area = b.getByRole("region", { name: "Spam invitations" });
    const first = area.locator("li").first();
    await first.getByText("robin@example.test").waitFor();
    assert.equal((await area.textContent()).includes(file.name), false);
    assert.equal((await area.textContent()).includes(note), false);
    assert.equal(await b.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await snap(b, "spam");
    await doAndCheck(b, "inviteDecision", btn(first, "Restore to inbox"));
    await btn(b, "Review invitations").click();
    await btn(incoming, "Accept").waitFor();
    await guest.request(path, undefined, 404);
    await doAndCheck(b, "inviteDecision", btn(incoming, "Accept"));
    await btn(row(b), "Open").waitFor();
  };
  await quarantine(incoming, false);
  await quarantine(row(b), true);
  await btn(row(b), "Open").click();
  await b.getByLabel("Review note").fill("Check Q2");
  await btn(b, "Post note").click();
  await b.getByText("Check Q2", { exact: true }).waitFor();
  await snap(b, "guest-review");
  assert.equal((await guest.get(path)).item.name, file.name);
  await inbox(a);
  await btn(row(a), "Read notes").click();
  await a.getByText("Check Q2", { exact: true }).waitFor();
  await a.getByLabel("Review note").fill("Moved to Q3");
  await btn(a, "Post note").click();
  await a.getByText("Moved to Q3", { exact: true }).waitFor();
  assert.equal((await guest.post("/actions", { op: "inbox" })).conversations.find((x) => x.file === id).unread, 1);
  await btn(a, "Sent").click();
  await doAndCheck(a, "inviteDecision", btn(row(a), "Revoke"));
  await guest.request(path, undefined, 404);
  assert.equal((await sender.post("/actions", { op: "inbox" })).outgoing.find((x) => x.id === pending.id).state, "revoked");
  await preview(b);
  await btn(b, "Request access").click();
  await b.getByText(/If the item/).waitFor();
  await inbox(a);
  await doAndCheck(a, "decideAccess", btn(row(a), "Approve"));
  assert.equal((await guest.get(path)).external.role, "viewer");
  assert.deepEqual(problems, []);
  console.log(
    engine,
    "verified personal account invitation, time-preserving update, quarantine before and after acceptance, guest review on phone, threaded reply, revoke, request and reduced role passed",
  );
} catch (e) {
  for (const [p, name] of [
    [a, "a"],
    [b, "b"],
  ]) {
    await snap(p, "error-" + name);
    console.error(p.url(), (await p.locator("body").innerText()).slice(-850));
  }
  console.error(problems);
  throw e;
} finally {
  await browser.close();
}
