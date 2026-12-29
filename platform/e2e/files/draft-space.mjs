import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, upload, origin } from "./local-client.mjs";
const owner = as("owner"),
  member = as("member");
const storage = (actor) => actor.post("/actions", { op: "draftStorage" });
const reserved = async () => (await member.get("/usage")).reservedBytes;
const id = "drf_" + randomUUID().replaceAll("-", "");
const name = "Review " + id.slice(-8) + ".md";
const doc = await upload(name, Buffer.from("Walkway draft"), { space: "private" });
const grant = (await owner.post("/items/" + doc.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "editor" })).share.id;
const before = await reserved(),
  text = "Private notes 🔑 " + randomUUID();
const size = Buffer.byteLength(text);
const saved = await member.post("/drafts", {
  op: "saveDraft",
  actor: { workspace: "org_studio", person: "usr_lena" },
  draft: { id, revision: 0, name, mode: "markdown", source: { file: doc.id, version: doc.versionId }, space: "private", folder: null },
  text,
});
assert.equal(saved.bytes, size);
assert.equal(await reserved(), before + size);
assert.ok((await storage(member)).available.some((r) => r.id === id));
await owner.post("/shares/" + grant + "/revoke");
const stats = await storage(member);
const index = stats.unavailable.findIndex((r) => r.id === id);
assert(index >= 0);
assert.deepEqual(Object.keys(stats.unavailable[index]).sort(), ["bytes", "expires", "id", "revision", "updated"]);
for (const value of [doc.id, doc.versionId, name, text]) assert(!JSON.stringify(stats).includes(value));
assert(!JSON.stringify(await storage(owner)).includes(id));
await member.request("/actions", { op: "readDraft", id, revision: 1 }, 404);
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({
  viewport: { width: 410, height: 870 },
  extraHTTPHeaders: { "x-fixture-person": "member" },
  reducedMotion: "reduce",
});
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(14000);
const snap = async (label) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + label + ".png" });
};
try {
  await page.goto(origin + "/files");
  await page.getByRole("button", { name: "Files settings" }).click();
  await page.getByRole("menuitem", { name: "Private drafts", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Private drafts" });
  const row = dialog.locator("section").filter({ has: page.getByText("Unavailable draft " + (index + 1), { exact: true }) });
  await row.waitFor();
  assert(!(await dialog.innerText()).includes(name));
  assert.equal(await row.getByRole("button", { name: "Resume editing" }).count(), 0);
  const meter = dialog.getByRole("meter", { name: "Private draft storage" });
  assert.equal(
    Number(await meter.getAttribute("value")),
    [...stats.available, ...stats.unavailable].reduce((s, r) => s + r.bytes, 0),
  );
  const click = (name) => row.getByRole("button", { name, exact: true }).click();
  await click("Discard");
  await snap("unavailable-draft");
  assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 2));
  await click("Cancel");
  assert.equal(await reserved(), before + size);
  await click("Discard");
  await click("Discard permanently");
  const left = [...stats.available, ...stats.unavailable].reduce((n, r) => n + r.bytes, 0) - size;
  if (stats.available.length + stats.unavailable.length === 1) await dialog.waitFor({ state: "hidden" });
  else await page.locator('.files-draft-usage meter[value="' + left + '"]').waitFor();
  assert(!JSON.stringify(await storage(member)).includes(id));
  assert.equal(await reserved(), before);
  assert.deepEqual(errors, []);
  console.log(engine, "Private recovery, name redaction, exact UTF-8 meter, cancelled discard and released reservation passed");
} catch (error) {
  console.error((await page.locator("body").innerText()).slice(-655), errors.slice(-2));
  await snap("draft-space-failure-" + engine);
  throw error;
} finally {
  await browser.close();
}
