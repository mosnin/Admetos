// A lost browser holds no tokens. The file handle belongs to the same
// signed-in person and can be reclaimed only after checking its saved parts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { as, origin } from "./local-client.mjs";

const owner = as("personal");
const actor = { person: "usr_robin", workspace: "org_personal" };
const run = randomUUID().slice(0, 8);
const name = "Recovery " + run + ".bin";
const bytes = Buffer.alloc(8 * 1024 ** 2 + 3, 75);
const initial = await owner.get("/usage");
const path = "/uploads";
const interrupted = await owner.post(path, { actor, name, bytes: bytes.length });
await owner.part(interrupted.handle, 2, bytes.subarray(interrupted.partBytes));
const pending = async () => (await owner.get("/transfers")).items;
const job = (await pending()).find((transfer) => transfer.name === name);
assert.deepEqual(job.received, [2]);
assert.equal(job.receivedBytes, 3);
assert(!JSON.stringify(job).includes("token"));
assert(!(await as("owner").get("/transfers")).items.some((t) => t.id === job.id));
await as("owner").request("/transfers/discard", { id: job.id, revision: job.revision }, 404);

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const context = await browser.newContext({ extraHTTPHeaders: { "x-fixture-person": "personal" }, reducedMotion: "reduce" });
const page = await context.newPage();
page.setDefaultTimeout(20000);
const errors = [];
const parts = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  const n = /\/parts\/(\d+)$/.exec(r.url())?.[1];
  if (n) parts.push(Number(n));
});
const button = (scope, title) => scope.getByRole("button", { name: title, exact: true });
const row = (title) => page.getByRole("region", {name:"Unfinished uploads",exact:true}).locator("li").filter({ hasText: title });
try {
  await page.goto(origin + "/files", { waitUntil: "domcontentloaded" });
  await button(page, "Review uploads").click();
  await row(name).getByText(/8 MiB remaining/).waitFor();
  assert.equal(await row(name).locator("time").getAttribute("datetime"),job.expiresAt);
  const choose = (buffer) =>
    page.getByLabel("Resume " + name, { exact: true }).setInputFiles({ name, mimeType: "application/octet-stream", buffer });
  const other = Buffer.from(bytes);
  other[other.length - 1] = 13;
  await choose(other);
  await page.getByRole("alert").filter({ hasText: "saved parts must match" }).waitFor();
  assert.deepEqual(parts, []);
  await choose(bytes);
  await page
    .getByRole("complementary", { name: "Uploads" })
    .getByText(/Uploaded ·/)
    .waitFor();
  assert.deepEqual(parts, [1]);
  await owner.request(path + "/" + interrupted.handle, undefined, 404);
  const saved = (await owner.get()).items.find((file) => file.name === name);
  assert.equal(saved.sizeBytes, bytes.length);
  const response = await owner.request("/files/" + saved.id + "/content");
  assert(Buffer.from(await response.arrayBuffer()).equals(bytes));
  assert(!(await pending()).some((t) => t.id === job.id));
  assert.equal((await owner.get("/usage")).reservedBytes, initial.reservedBytes);

  const release = "Not needed " + run + ".txt";
  await owner.post(path, { actor, name: release, bytes: 16 });
  await page.reload({ waitUntil: "domcontentloaded" });
  await button(row(release), "Discard").click();
  const dialog = page.getByRole("dialog", { name: "Discard upload?" });
  await button(dialog, "Keep upload").click();
  assert.equal((await owner.get("/usage")).reservedBytes, initial.reservedBytes + 16);
  await button(row(release), "Discard").click();
  await button(dialog, "Discard upload").click();
  await row(release).waitFor({ state: "detached" });
  assert.equal((await owner.get("/usage")).reservedBytes, initial.reservedBytes);
  assert.deepEqual(errors, []);
  console.log("Fresh browser session, private outstanding transfers, wrong-file rejection, missing-part-only resume and discard passed");
} finally {
  await browser.close();
}
