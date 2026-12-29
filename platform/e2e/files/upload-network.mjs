// Simulate a lost *reply* after the Worker really opened an R2 multipart.
// Then drop the network after one acknowledged part and reconnect twice.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin } from "./local-client.mjs";

const engine = process.env.FILES_ENGINE || "chromium";
const tag = randomUUID().slice(0, 6),
  owner = as("owner");
const initial = await owner.get("/usage");
const folder = await owner.post("/folders", { name: "Offline transfer " + tag, space: "private" });
const name = ".Été 東京 " + tag + ".bin";
const bytes = Buffer.alloc(8 * 1024 * 1024 + 32768, 43);
bytes.fill(72, 8 * 1024 * 1024);
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const p = await browser.newPage({ viewport: { width: 370, height: 820 }, reducedMotion: "reduce" });
p.setDefaultTimeout(30000);
const directory = await mkdtemp(join(tmpdir(), "files-network-"));
const tray = p.getByRole("complementary", { name: "Uploads" });
const button = (n) => tray.getByRole("button", { name: n, exact: true });
const starts = [],
  errors = [],
  parts = [],
  saved = [];
p.on("pageerror", (e) => errors.push(e.message));
const wait = Promise.withResolvers();
const snap = async (n) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, "network-" + engine + "-" + n + ".png"), animations: "disabled" });
};
const pending = async () => (await owner.get("/transfers")).items.filter((t) => t.name === name);
try {
  await p.route("**/api/drive/uploads", async (r) => {
    const body = r.request().postDataJSON();
    starts.push(body.startIntent);
    if (starts.length !== 1) return r.continue();
    const response = await r.fetch();
    saved.push(response.status());
    await r.abort("connectionreset");
  });
  await p.route("**/api/drive/uploads/*/parts/*", async (r) => {
    const n = Number(new URL(r.request().url()).pathname.split("/").at(-1));
    parts.push(n);
    if (n !== 2 || parts.filter((s) => s === 2).length > 1) return r.continue();
    await wait.promise;
    await r.abort("internetdisconnected");
  });
  await p.goto(origin + "/files?space=private&folder=" + folder.id, { waitUntil: "domcontentloaded" });
  await p.getByText(folder.name, { exact: true }).first().waitFor();
  await p
    .getByText(/Up to 5 GiB per file/)
    .first()
    .waitFor();
  await writeFile(join(directory, name), bytes);
  await p.getByLabel("Upload files", { exact: true }).setInputFiles(join(directory, name));
  const preflight = p.getByRole("dialog", { name: "Before you upload" });
  await preflight.waitFor();
  assert.equal(starts.length, 0);
  await Promise.all([
    p.waitForResponse((r) => r.url().endsWith("/parts/1") && r.status() === 200),
    p.waitForRequest((r) => r.url().endsWith("/parts/2")),
    preflight.getByRole("button", { name: "Continue" }).click(),
  ]);
  // Wait for the browser to acknowledge the response body as well as
  // receiving headers. A network cut between those events is ambiguous.
  await p.waitForFunction(() => document.querySelector(".files-transfers progress")?.value === 8 * 1024 * 1024);
  assert.deepEqual(saved, [201]);
  assert.equal(starts.length, 2);
  assert(starts[0] && starts[0] === starts[1]);
  await p.context().setOffline(true);
  await p.waitForFunction(() => navigator.onLine === false);
  wait.resolve();
  await tray.getByText("Resumes when online").waitFor();
  await tray.getByText(/32 KiB remaining/).waitFor();
  const current = await pending();
  assert.equal(current.length, 1);
  assert.deepEqual(current[0].received, [1]);
  assert.equal(await tray.locator("time").getAttribute("datetime"), current[0].expiresAt);
  assert.equal((await owner.get("/usage")).reservedBytes, initial.reservedBytes + bytes.length);
  assert(await tray.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await snap("offline");
  await button("Pause").click();
  await p.context().setOffline(false);
  await p.waitForFunction(() => navigator.onLine === true);
  await button("Resume").waitFor();
  assert.equal(parts.length, 2);
  await snap("paused");
  await p.context().setOffline(true);
  await p.waitForFunction(() => navigator.onLine === false);
  await button("Resume").click();
  await tray.getByText("Resumes when online").waitFor();
  await p.context().setOffline(false);
  await tray.getByText("1 file uploaded", { exact: true }).waitFor();
  assert.deepEqual(parts.sort(), [1, 2, 2]);
  assert.equal(starts.length, 2);
  const entries = (await owner.get("?folder=" + folder.id)).items;
  assert.equal(entries.length, 1);
  assert.equal(entries[0].name, name);
  const resource = "/files/" + entries[0].id + "/content";
  assert.deepEqual(Buffer.from(await (await owner.request(resource)).arrayBuffer()), bytes);
  await as("member").request(resource, undefined, 404);
  assert.equal((await pending()).length, 0);
  assert.equal((await owner.get("/usage")).reservedBytes, initial.reservedBytes);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "One reservation after lost response, offline followed by explicit pause, auto-resume of missing part only, Unicode and byte checks passed.",
  );
} catch (e) {
  console.error((await p.locator("body").innerText()).slice(-480), errors, starts.length, parts, saved);
  await snap("failed");
  throw e;
} finally {
  wait.resolve();
  await browser.close();
  await rm(directory, { recursive: true, force: true });
}
