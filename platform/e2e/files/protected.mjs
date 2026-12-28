// Synthetic, known-password files from protected-fixtures.py. No live credentials.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { origin, as } from "./local-client.mjs";

const source = process.env.FILES_OFFICE_DIR;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1320, height: 930 }, reducedMotion: "reduce" });
page.setDefaultTimeout(35000);
const btn = (name) => page.getByRole("button", { name, exact: true });
const click = (name) => btn(name).click();
const field = (name) => page.getByLabel(name, { exact: true });
const shot = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, name + ".png") });
};
const pass = "correct fixture password",
  password = field("Office password");
let uploads = 0,
  leaks = 0,
  isolation = 0;
const exceptions = [];
page.on("pageerror", (e) => exceptions.push(e.message));
page.on("request", (request) => {
  const body = request.postDataBuffer() ?? Buffer.alloc(0);
  if (
    [pass, "Protected Field report", "Protected Harbor", "Protected Visitor totals", "Summer field report", "At the harbor"].some(
      (s) => body.includes(s) || request.url().includes(encodeURIComponent(s)),
    )
  )
    leaks++;
  if (request.method() === "POST" && new URL(request.url()).pathname === "/api/drive/uploads") uploads++;
});
page.on("response", (res) => {
  if (res.url().includes("/api/drive/calculation/unlock.worker-") && res.headers()["content-security-policy"]?.includes("connect-src 'none'"))
    isolation++;
});
const open = async (name) => {
  await click("New");
  await page.getByRole("menuitem", { name: "Open protected Office file" }).click();
  await field("Protected file").setInputFiles(join(source, "Protected " + name));
  await password.fill(pass);
  await click("Open locally");
};
try {
  await page.goto(origin + "/files");
  await open("Field report.docx");
  await page.locator(".files-protected").getByText("Opening on this device…").waitFor();
  await page.locator("dialog:has(.files-protected)").getByRole("button", { name: "Cancel" }).click();
  await page.locator(".files-protected").waitFor({ state: "detached" });
  for (const [name, text] of [
    ["Field report.docx", "Summer field report"],
    ["Harbor.pptx", "At the harbor"],
    ["Visitor totals.xlsx", "April"],
  ]) {
    const original = await readFile(join(source, "Protected " + name));
    if (name === "Harbor.pptx") await page.setViewportSize({ width: 390, height: 844 });
    else await page.setViewportSize({ width: 1320, height: 930 });
    await open(name);
    const preview = page.locator(".files-protected-reader");
    await preview.getByText(text, { exact: false }).first().waitFor();
    assert.equal(await preview.evaluate((el) => el.parentElement.scrollWidth - el.parentElement.clientWidth), 0);
    assert.equal(uploads, 0);
    assert.equal(leaks, 0);
    assert.equal(await page.evaluate((marker) => JSON.stringify([sessionStorage, localStorage]).includes(marker), pass), false);
    assert.deepEqual(original, await readFile(join(source, "Protected " + name)));
    if (name !== "Visitor totals.xlsx") {
      await shot(name.endsWith(".docx") ? "protected" : "protected-phone");
      await click("Close preview");
    }
  }
  assert.ok(isolation > 0);
  await click("Save a copy");
  const id = randomUUID().slice(0, 7);
  await field("File name").fill("Separate " + id + ".xlsx");
  await click("Review save");
  const save = btn("Save unprotected copy");
  await save.waitFor();
  assert.ok(await save.isDisabled());
  assert.equal(uploads, 0);
  assert.equal(leaks, 0);
  await shot("protected-save");
  await page.getByRole("checkbox", { name: /without password protection/ }).check();
  await save.click();
  const href = await page.getByRole("link", { name: "Open in Files", exact: true }).getAttribute("href");
  const fileId = new URL(href, origin).searchParams.get("item").split(":").at(-1);
  const owner = as("owner"),
    saved = (await owner.get("/files/" + fileId)).item;
  assert.equal(saved.name, "Separate " + id + ".xlsx");
  assert.equal(saved.space, "private");
  const bytes = await (await owner.request("/files/" + fileId + "/content?v=" + saved.versionId + "&download=1")).arrayBuffer();
  assert.deepEqual(Buffer.from(bytes), await readFile(join(source, "Visitor totals.xlsx")));
  assert.equal(uploads, 1);
  assert.deepEqual(exceptions, []);
  console.log(
    "Local protected Word, Excel and PowerPoint reading, worker isolation, close, cancel, file integrity and explicit copy consent passed",
  );
} catch (e) {
  await shot("protected-error");
  console.error((await page.locator(".files-protected [role=alert]").allTextContents()).join(" "));
  throw e;
} finally {
  await browser.close();
}
