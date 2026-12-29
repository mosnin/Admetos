// Requires the optional private detector and local, non-personal fixtures.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, firefox, webkit } from "playwright-core";
import { as, upload, origin } from "./local-client.mjs";

const path = process.env.FILES_VISION_DIR;
assert(path, "Run vision-fixtures.sh first");
const engine = process.env.FILES_ENGINE || "chromium";
const owner = as("owner");
const member = as("member");
const options = { space: "private" };
const status = await owner.post("/actions", { op: "visualInfo" });
assert.equal(status.objects, true);
const limited = process.env.FILES_VISION_CHECK_EXHAUSTED === "1";
assert.equal(status.budget.limit, 12);
assert(
  limited ? status.budget.remaining === 0 : status.budget.remaining >= 3,
  "Use a fresh test session or wait for the hourly budget to reset",
);
const tag = "Scene" + randomUUID().slice(0, 7);
const still = await upload(tag + " view.png", await readFile(join(path, "scene.png")), options);
const clip = await upload(tag + " clip.webm", await readFile(join(path, "clip.webm")), options);
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const context = await browser.newContext({ viewport: { width: 1280, height: 876 }, reducedMotion: "reduce" });
const errors = [],
  queries = [];
context.on("page", (p) => p.on("pageerror", (e) => errors.push(e.name + " " + e.message.slice(0, 90))));
context.on("request", (req) => {
  if (req.url() !== origin + "/api/drive/actions" || req.method() !== "POST") return;
  const a = req.postDataJSON();
  if (a.op === "evidence") queries.push(a);
});
const page = await context.newPage();
context.setDefaultTimeout(25000);
const ask = page.locator(".files-inquiry");
const result = page.locator(".files-evidence");
const click = async (name) => page.getByRole("button", { name, exact: true }).click();
const snap = async (p, name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, "objects-" + engine + "-" + name + ".png"), animations: "disabled" });
};
try {
  for (const file of [still, clip]) {
    const movie = file.id === clip.id;
    if (movie) await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(origin + "/files?q=" + tag);
    await click("Actions for " + file.name);
    await page.getByRole("menuitem", { name: "Ask about this file" }).click();
    await page.getByLabel("Question for Files").fill(movie ? "When is a bicycle visible?" : "Where is the truck?");
    const text = page.getByRole("button", { name: "Read visible text", exact: true });
    const box = ask.getByRole("checkbox", { name: new RegExp(file.name) });
    assert.equal(await box.isChecked(), false);
    if (limited) {
      assert.equal(await box.isDisabled(), true);
      await ask.getByText(/Media limit reached.*Resets at/).waitFor();
      await click("Ask Files");
      await result.getByText("No supporting passage found").waitFor();
      assert.equal(queries.at(-1).visual, undefined);
      await snap(page, "hourly");
      break;
    }
    await ask.getByText(/of 12 media checks left this hour.*Resets at/).waitFor();
    // Changing the processor cannot transfer a previous approval.
    if ((await owner.post("/actions", { op: "visualInfo" })).available) {
      await text.waitFor();
      await box.check();
      await click("Find objects");
      assert.equal(await box.isChecked(), false);
    }
    await click("Ask Files");
    await result.getByText("No supporting passage found").waitFor();
    assert.equal(queries.at(-1).visual, undefined);
    await box.check();
    await click("Ask Files");
    const target = result.locator("blockquote").first();
    await target.getByText(movie ? /Possible bicycle/ : /Possible truck/).waitFor({ timeout: 110000 });
    await target.getByText(/Detector score/).waitFor();
    assert.equal(queries.at(-1).visual.objects, true);
    assert.equal(queries.at(-1).visual.version, file.versionId);
    assert.equal(await box.isChecked(), false);
    assert.equal(await ask.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true);
    await page.waitForFunction(() => {
      const entry = document.querySelector(".files-inquiry blockquote");
      const rect = entry?.getBoundingClientRect(),
        d = entry?.closest(".files-inquiry")?.getBoundingClientRect(),
        footer = document.querySelector(".files-inquiry ~ div:last-child")?.getBoundingClientRect();
      return rect && d && rect.top >= d.top - 1 && rect.bottom <= d.bottom + 1 && footer && footer.bottom < window.innerHeight;
    });
    await snap(page, movie ? "timed" : "photo");
    const ref = new URL(await target.locator("a").getAttribute("href"), origin);
    const params = ref.searchParams;
    assert.equal(params.get("version"), file.versionId);
    assert.equal(params.get("item"), file.urn);
    assert.match(params.get("area"), /^\d+\.\d+\.\d+\.\d+$/);
    assert.doesNotMatch(ref.href, /bicycle|truck|where|visible|score|detector/i);
    if (movie) assert(["2000", "3000"].includes(params.get("time")));
    await member.request("/files/" + file.id + "/content?v=" + file.versionId, undefined, 404);
    const viewer = await context.newPage();
    await viewer.goto(ref.href);
    const mark = viewer.getByRole("img", { name: "Cited region" });
    await mark.waitFor();
    assert(await mark.evaluate((el) => el.getBoundingClientRect().width > 45));
    if (movie)
      await viewer.waitForFunction(
        (t) => Math.abs(document.querySelector("video")?.currentTime - t) < 0.15,
        Number(params.get("time")) / 1000,
      );
    await snap(viewer, movie ? "frame" : "area");
    await viewer.close();
    await page.bringToFront();
  }
  if (limited) {
    assert.deepEqual(errors, []);
    console.log(engine, "Exhausted budget disables optional checks while leaving ordinary questions available.");
  } else {
    const missing = await owner.post("/actions", {
      op: "evidence",
      mode: "question",
      question: "Is there a giraffe?",
      visual: { id: still.id, version: still.versionId, objects: true, workspace: "org_studio", person: "usr_robin", consent: true },
      files: [{ id: still.id, version: still.versionId }],
    });
    assert.equal(missing.sources[0].visual.objects, true);
    assert.equal(missing.sources[0].visual.unavailable, undefined);
    assert.deepEqual(missing.sources[0].passages, []);
    assert.deepEqual(errors, []);
    console.log(
      engine,
      "Private object detection, fresh consent, spatial and timed version links, mobile, denied reads and no-match passed.",
    );
  }
} catch (e) {
  await snap(page, "failed");
  console.error((await page.locator("body").innerText()).slice(-520), errors);
  throw e;
} finally {
  await browser.close();
}
