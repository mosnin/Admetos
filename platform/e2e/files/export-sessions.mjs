import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const errors = [];
const actor = async (user) => {
  const page = await browser.newPage({
    extraHTTPHeaders: { "x-fixture-person": user },
    viewport: user === "member" ? { width: 390, height: 850 } : { width: 1366, height: 920 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(16000);
  page.on("pageerror", (e) => errors.push(e.message));
  return page;
};
const admin = await actor("owner"),
  staff = await actor("member");
const owner = as("owner"),
  member = as("member");
const state = () => owner.post("/actions", { op: "deviceStatus" });
const initial = (await state()).policy;
const file = await upload("Policy " + randomUUID() + ".txt", Buffer.from("Timing of access"), { space: "workspace" });
const path = "/files/" + file.id + "/content?v=" + file.versionId;
const snap = async (p, n) => {
  if (process.env.FILES_CAPTURE_DIR) await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + n + ".png" });
};
const btn = (p, name) => p.getByRole("button", { name, exact: true });
const click = (p, name) => btn(p, name).click();
const open = async (p) => {
  await p.goto(origin + "/files");
  await click(p, "Files settings");
  await p.getByRole("menuitem", { name: "Devices and transfers", exact: true }).click();
  await p.getByText("This session", { exact: true }).waitFor();
};
try {
  await open(admin);
  await admin.getByText("Workspace export policy", { exact: true }).click();
  await admin.getByLabel("Access to originals").selectOption("approved");
  await admin.getByLabel(/Apply to everyone/).check();
  await snap(admin, "session-policy");
  await click(admin, "Save export policy");
  await admin.getByText(/Workspace policy updated/).waitFor();
  await member.request(path, undefined, 403);
  await open(staff);
  await staff.getByLabel("Device name").fill("Team laptop");
  await click(staff, "Request session approval");
  const code = await staff.locator(".files-device-code strong").innerText();
  await snap(staff, "session-phone");
  await click(admin, "Refresh access");
  await admin.getByText("Team laptop").waitFor();
  assert.ok(!(await admin.locator("body").innerText()).includes(code));
  await click(admin, "Review");
  await admin.getByLabel("Confirmation code").fill(code);
  await admin.getByLabel("Approve for").selectOption("1");
  await snap(admin, "session-review");
  await click(admin, "Approve session");
  await admin.getByText("Session approved.", { exact: true }).waitFor();
  await member.request(path, undefined, 200);
  await member.request(path + "&offline=1", undefined, 200);
  await member.request(path, undefined, 403, { "x-fixture-session": "second" });
  await owner.request(path, undefined, 403);
  await click(staff, "Refresh access");
  await staff
    .getByText(/Approved until /)
    .first()
    .waitFor();
  await click(admin, "Revoke");
  await admin.getByText(/Session approval revoked/).waitFor();
  await member.request(path, undefined, 403);
  await member.request(path + "&offline=1", undefined, 403);
  assert.deepEqual(errors, []);
  console.log("Scoped session policy, private code, approval, two sessions of one account, independent admin and revocation passed");
} catch (e) {
  await snap(admin, "session-error");
  await snap(staff, "session-error-phone");
  throw e;
} finally {
  await browser.close();
  const now = (await state()).policy;
  if (now.revision !== initial.revision)
    await owner.post("/actions", {
      op: "devicePolicy",
      ...initial,
      revision: now.revision,
      actor: { person: "usr_robin", workspace: "org_studio" },
    });
}
