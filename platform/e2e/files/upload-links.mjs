import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

const engine = process.env.FILES_ENGINE ?? "chromium";
const owner = as("owner"),
  member = as("member");
const tag = randomUUID().slice(0, 7);
const parent = await owner.post("/folders", { name: "Invoices " + tag, space: "private" });
const root = await owner.post("/folders", { name: "Travel expenses " + tag, space: "private", parent: parent.id });
const controls = { space: "private", folder: root.id };
const hidden = "Internal budget " + tag + ".txt";
await upload(hidden, Buffer.from("Managers only"), controls);
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const manager = await browser.newPage({ viewport: { width: 1340, height: 902 }, reducedMotion: "reduce" });
const sender = await browser.newPage({
  viewport: { width: 365, height: 783 },
  reducedMotion: "reduce",
  extraHTTPHeaders: { "x-fixture-person": "guest" },
});
const errors = [];
for (const p of [manager, sender]) {
  p.setDefaultTimeout(18000);
  p.on("pageerror", (e) => errors.push(e.message));
}
sender.on("request", (r) => {
  const u = new URL(r.url());
  if (u.pathname.startsWith("/api/") && !u.pathname.startsWith("/api/requests/")) errors.push("Attempted authenticated route");
});
const btn = (scope, name) => scope.getByRole("button", { name, exact: true });
const click = (scope, name) => btn(scope, name).click();
const pane = manager.getByRole("dialog", { name: "Share " + root.name });
const history = manager.getByRole("dialog", { name: "Upload history", exact: true });
const label = (name) => pane.getByLabel(name, { exact: true });
const snap = async (p, name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/intake-" + engine + "-" + name + ".png", animations: "disabled" });
};
try {
  await manager.goto(origin + "/files?folder=" + parent.id + "&space=private");
  await click(manager, "Actions for " + root.name);
  await manager.getByRole("menuitem", { name: "Share", exact: true }).click();
  await pane.getByRole("tab", { name: "Link", exact: true }).click();
  await pane.getByRole("tab", { name: "Upload link" }).click();
  await label("Maximum files").fill("1001");
  await pane.getByText(/Choose 1–1,000/).waitFor();
  assert.equal(await btn(pane, "Share").isDisabled(), true);
  await label("Maximum files").fill("2");
  await label("Total upload limit in MiB").fill("1");
  await label("Note").fill("Send your two train receipts");
  await snap(manager, "caps");
  await click(pane, "Share");
  const url = await label("Link").inputValue();
  assert.equal(new URL(url).origin, origin);
  assert.ok(/^\/r\/dfr_[A-Za-z0-9]+$/.test(new URL(url).pathname));
  const links = () => owner.post("/actions", { op: "uploadLinks", folder: root.id });
  const request = (await links()).items[0];
  assert.equal(request.state, "open");
  assert.equal(request.maxFiles, 2);
  assert.equal(request.maxBytes, 1024 ** 2);
  await member.request("/actions", { op: "uploadLinks", folder: root.id }, 404);
  await sender.goto(url);
  await sender.getByText("Send your two train receipts").waitFor();
  assert.equal(await sender.getByText(hidden).count(), 0);
  const file = "Rail ticket " + tag + ".txt";
  const send = async (name, size) =>
    sender.locator("input[type=file]").setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.alloc(size, 65) });
  await send(file, 512 * 1024);
  await sender
    .getByText(/^Sent · /)
    .first()
    .waitFor();
  await snap(sender, "sender");
  await click(pane, "Upload history");
  await history.getByText("1 of 2 files left").waitFor();
  await history.getByText("512 KiB of 1 MiB left").waitFor();
  await snap(manager, "capacity");
  await click(history, "View receipts");
  const stored = history.getByRole("link", { name: file });
  await stored.waitFor();
  assert.ok((await stored.getAttribute("href")).includes("workspace=org_studio"));
  await send("Return.txt", 32);
  await sender
    .getByText(/^Sent · /)
    .nth(1)
    .waitFor();
  await send("Extra.txt", 16);
  await sender.getByText("This link takes no more files.").waitFor();
  await click(history, "Refresh");
  await history.getByText("Limit reached").waitFor();
  await history.getByRole("link", { name: "Return.txt" }).waitFor();
  await snap(manager, "receipts");
  const loaded = manager.context().waitForEvent("page");
  await history.getByRole("link", { name: "Return.txt" }).click();
  const preview = await loaded;
  await preview
    .locator(".files-stage .files-text")
    .filter({ hasText: "A".repeat(32) })
    .first()
    .waitFor();
  await preview.close();
  await manager.bringToFront();
  await manager.setViewportSize({ width: 362, height: 810 });
  await click(history, "Close upload link");
  await click(history, "Keep open");
  assert.equal((await links()).items[0].state, "full");
  await click(history, "Close upload link");
  assert.equal(await history.evaluate((d) => d.scrollWidth > d.clientWidth + 2), false);
  await snap(manager, "close");
  await click(history, "Close link");
  await history.getByText("Upload link closed.").waitFor();
  await stored.waitFor();
  await sender.reload();
  await sender.getByText("This link no longer works").waitFor();
  const inside = (await owner.get("?folder=" + root.id)).items;
  assert.equal(inside.length, 3);
  assert.equal(inside.find((e) => e.name === file).sizeBytes, 512 * 1024);
  assert.equal((await links()).items[0].state, "closed");
  await click(history, "Done");
  assert.equal(await label("Link").count(), 0);
  await click(pane, "Upload history");
  await history.getByText("Closed", { exact: true }).waitFor();
  await click(history, "View receipts");
  await stored.waitFor();
  await snap(manager, "closed");
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Reviewed custom link caps, anonymous submissions, remaining capacity, quota refusal, private receipts, cancellation, close and phone history passed",
  );
} catch (e) {
  // Never include capability URLs or upload handles in test diagnostics.
  console.error((await manager.locator("body").innerText()).replace(/dfr_\w+/g, "[link]").slice(-640));
  console.error((await sender.locator("body").innerText()).slice(-300));
  console.error(errors);
  throw e;
} finally {
  await browser.close();
}
