import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { as, origin, upload } from "./local-client.mjs";

const owner = as("owner"),
  member = as("member");
const file = await upload("Design handoff " + randomUUID().slice(0, 7) + ".md", Buffer.from("New packaging"), { space: "private" });
const second = await upload("Material lists " + randomUUID().slice(0, 7) + ".txt", Buffer.from("Materials"), { space: "private" });
const digest = () => member.post("/actions", { op: "digest", open: true });
const prev = await digest();
if (prev.revision) await member.post("/actions", { op: "digestSettings", revision: prev.revision, settings: null });
const send = async (f) =>
  (
    await owner.post("/items/" + f.id + "/shares", {
      to: { kind: "person", id: "usr_lena" },
      role: "viewer",
      message: "Please review the handoff",
    })
  ).share.id;
const one = await send(file),
  two = await send(second);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({
  extraHTTPHeaders: { "x-fixture-person": "member" },
  reducedMotion: "reduce",
  viewport: { width: 1330, height: 905 },
});
page.setDefaultTimeout(13000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const button = (name) => page.getByRole("button", { name, exact: true });
const bell = () => page.getByRole("button", { name: /^Inbox(,|$)/ }).click();
const shot = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png", animations: "disabled" });
};
const card = page.locator(".file-digest");
try {
  await page.goto(origin + "/files?view=inbox");
  await button("Notifications").click();
  await page.getByLabel(/Group updates/).check();
  await page.getByLabel("Frequency", { exact: true }).selectOption("hourly");
  await page.getByLabel(/Pause delivery/).uncheck();
  await shot("digest-preferences");
  await button("Save notifications").click();
  await button("Save notifications").waitFor({ state: "detached" });
  const first = await digest();
  assert.ok(first.delivery);
  await bell();
  await card.getByText(file.name, { exact: true }).waitFor();
  await card.getByText(second.name, { exact: true }).waitFor();
  await shot("digest-bell");
  await page.keyboard.press("Escape");
  await owner.post("/shares/" + one + "/revoke");
  await page.setViewportSize({ width: 382, height: 801 });
  await bell();
  await card.getByText(second.name, { exact: true }).waitFor();
  assert.equal(await card.getByText(file.name, { exact: true }).count(), 0);
  await shot("digest-phone");
  await button("Mark digest read").click();
  await card.waitFor({ state: "detached" });
  assert.equal((await digest()).unread, 0);
  assert.ok((await member.post("/actions", { op: "inbox" })).notices.some((t) => t.target.name === second.name));
  await page.keyboard.press("Escape");
  await button("Notifications").click();
  await page.getByLabel(/Pause delivery/).check();
  await shot("digest-hours");
  await page.getByLabel(/Group updates/).uncheck();
  await button("Save notifications").click();
  await button("Save notifications").waitFor({ state: "detached" });
  assert.equal((await digest()).settings, null);
  await owner.post("/shares/" + two + "/revoke");
  assert.deepEqual(errors, []);
  console.log("Quiet hours, grouped delivery, fresh mobile check after revocation and acknowledgement in the Admetos bell passed");
} catch (e) {
  console.error(errors, (await page.locator("body").innerText()).slice(-700));
  await shot("digest-failed");
  throw e;
} finally {
  await browser.close();
}
