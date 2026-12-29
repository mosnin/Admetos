// Optional service test with the generated, sideways documents in
// ocr-fixtures.py. Use only the local store and isolated OCR container.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

const dir = process.env.FILES_OCR_DIR;
assert.ok(dir, "Set FILES_OCR_DIR to the generated, synthetic OCR fixtures");
const actor = as("owner"),
  other = as("member");
const tag = randomUUID().slice(0, 8);
const actions = (values) => actor.post("/actions", values);
const policy = () => actions({ op: "recognition" });
const initial = await policy();
assert.ok(initial.available);
const file = async (name) => {
  const data = await readFile(join(dir, name));
  // Distinct bytes avoid reusing a preview from an earlier test run.
  return upload(tag + " " + name, Buffer.concat([data, Buffer.from("\n%" + tag + "\n")]), { space: "private" });
};
const status = async (f) => {
  const end = Date.now() + 75000;
  let v;
  do {
    v = await actions({ op: "index", id: f.id });
    if (v.status !== "pending") return v;
    await pause(450);
  } while (Date.now() < end);
  throw Error("Index did not finish: " + JSON.stringify(v));
};
const find = async (f, q, who = actor) => (await who.get("?view=search&q=" + encodeURIComponent(q))).items.find((hit) => hit.id === f.id);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1370, height: 896 }, reducedMotion: "reduce" });
const btn = (name) => page.getByRole("button", { name, exact: true });
const click = (name) => btn(name).click();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
const snap = async (n) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, "ocr-" + n + ".png"), animations: "disabled" });
};
page.setDefaultTimeout(18000);
try {
  if (initial.automatic) await actions({ op: "recognition", set: { automatic: false, revision: initial.revision } });
  const scan = await file("Wetlands.pdf");
  const info = await status(scan);
  assert.ok(info.canRecognize, JSON.stringify(info));
  assert.equal(await find(scan, "Kingfisher"), undefined);
  console.log("Recognition off by default", info);
  await page.goto(origin + "/files?q=" + tag);
  await btn(scan.name).hover();
  await click("Inspect " + scan.name);
  await click("Recognize text");
  await btn("Start recognition").waitFor();
  await snap("review");
  await page.getByRole("dialog").last().getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal((await status(scan)).recognizedPages, undefined);
  await click("Recognize text");
  await click("Start recognition");
  await page.getByText("Recognized text on 4 pages", { exact: true }).waitFor({ timeout: 85000 });
  await snap("details");
  const cases = [
    ["Kingfisher", 2],
    ["Cormorant", 3],
    ["Sandpiper", 4],
    ["Turnstone", 5],
  ];
  const check = async (f) => {
    for (const [term, n] of cases) {
      const result = await find(f, term);
      assert.equal(result?.textLocation?.number, n, term + " " + JSON.stringify(result));
      assert.equal(await find(f, term, other), undefined);
    }
  };
  await check(scan);
  console.log("Scanned PDF preserved empty first page and found all orientations");
  await page.goto(origin + "/files?q=Cormorant");
  await click(scan.name);
  await page.locator('.pdf-surface[data-loaded=true] canvas[aria-label="Page 3"]').waitFor();
  await click("Rotate page clockwise");
  await click("Rotate page clockwise");
  await page.locator('.pdf-surface[data-loaded=true][data-turn="180"] canvas[aria-label="Page 3"]').waitFor();
  await snap("page");
  await click("Find");
  await page.getByLabel("Find in PDF", { exact: true }).fill("Sandpiper");
  await click(/^Page 4 · \d+ match/);
  await page.locator('.pdf-surface[data-loaded=true][data-turn="0"] canvas[aria-label="Page 4"]').waitFor();
  await click("Text");
  await page.locator(".files-text mark").filter({ hasText: "Sandpiper" }).first().waitFor();
  await snap("words");
  await click("Page");
  await click("Previous page");
  await page.locator('.pdf-surface[data-loaded=true][data-turn="180"] canvas[aria-label="Page 3"]').waitFor();
  await page.goto(origin + "/files?q=" + tag);
  await btn(scan.name).waitFor();
  await click("Files settings");
  await page.getByRole("menuitem", { name: "Text recognition", exact: true }).click();
  await page.setViewportSize({ width: 350, height: 792 });
  const accept = page.getByRole("checkbox", { name: /Automatically recognize/ });
  assert.equal(await accept.isChecked(), false);
  await accept.check();
  await snap("settings");
  await click("Save setting");
  await accept.waitFor({ state: "hidden" });
  assert.equal((await policy()).automatic, true);
  const mixed = await file("Mixed.pdf");
  const result = await status(mixed);
  console.log("Mixed PDF", result);
  assert.equal(result.recognizedPages, 4);
  assert.equal((await find(mixed, "Birdwatchers"))?.textLocation?.number, 1);
  await check(mixed);
  const photo = await file("Coast.png");
  const details = await status(photo);
  console.log("Rotated image", details);
  assert.equal(details.recognizedPages, 1);
  assert.equal((await find(photo, "Wagtail"))?.id, photo.id);
  await page.goto(origin + "/files?q=" + tag);
  await click(photo.name);
  await click("Read text");
  await page.locator("pre.files-text").filter({ hasText: "Wagtail" }).waitFor();
  await snap("photo");
  await click("Image");
  await page.locator(".files-picture img").waitFor();
  assert.deepEqual(errors, []);
  console.log(
    "Recognition opt-in, cancellation, private storage, four orientations, PDF deep link, mobile policy, mixed PDF, rotated image, per-page rotation and recognized text in Find and Text passed",
  );
} catch (e) {
  await snap("error");
  console.error((await page.locator("body").innerText()).slice(-690), errors);
  throw e;
} finally {
  const after = await policy();
  if (after.automatic !== initial.automatic)
    await actions({ op: "recognition", set: { revision: after.revision, automatic: initial.automatic } });
  await browser.close();
}
