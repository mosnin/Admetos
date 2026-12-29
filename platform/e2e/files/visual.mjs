import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { as, upload, origin } from "./local-client.mjs";

const path = process.env.FILES_OFFICE_DIR;
assert(path, "Run office-fixtures.py into FILES_OFFICE_DIR first");
const owner = as("owner");
assert.deepEqual(await owner.post("/actions", { op: "visualInfo" }), { available: true });
const tag = "Harbor" + randomUUID().slice(0, 6);
const image = await upload(tag + " receipt.png", await readFile(join(path, "Station receipt.png")), { space: "private" });
const movie = await upload(tag + " presentation.mp4", await readFile(join(path, "Receipt.mp4")), { space: "private" });
const source = await upload(tag + " source.md", Buffer.from("# Receipt\r\n" + "Details\r\n".repeat(100) + "Bring an umbrella.\r\n"), {
  space: "private",
});
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const context = await browser.newContext({ viewport: { width: 1320, height: 890 }, reducedMotion: "reduce" });
const page = await context.newPage();
context.setDefaultTimeout(22000);
const errors = [],
  queries = [];
context.on("page", (p) => p.on("pageerror", (e) => errors.push(e.message)));
page.on("pageerror", (e) => errors.push(e.message));
context.on("request", (r) => {
  if (r.url() !== origin + "/api/drive/actions" || r.method() !== "POST") return;
  const a = r.postDataJSON();
  if (a.op === "evidence") queries.push(a);
});
const snap = async (p, name) => {
  if (process.env.FILES_CAPTURE_DIR) await p.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, "ask-" + name + ".png") });
};
const ask = page.locator(".files-inquiry");
const result = ask.locator(".files-evidence");
const click = (name) => page.getByRole("button", { name, exact: true }).click();
const choose = async (file, q) => {
  await page.goto(origin + "/files?q=" + tag);
  await click("Actions for " + file.name);
  await page.getByRole("menuitem", { name: "Ask about this file" }).click();
  await page.getByLabel("Question for Files").fill(q);
};
async function open(file, query) {
  const link = result.locator("blockquote a").first();
  const href = await link.getAttribute("href"),
    params = new URL(href, origin).searchParams;
  assert.equal(params.get("version"), file.versionId);
  assert.equal(params.get("item"), file.urn);
  for (const [key, value] of Object.entries(query)) assert.equal(params.get(key), value);
  assert.doesNotMatch(href, /86\.00|HELIOTROPE|umbrella|receipt|amount|total/i);
  const fresh = await context.newPage();
  await fresh.goto(new URL(href, origin).href);
  await fresh.locator(".files-viewer").waitFor();
  return fresh;
}
try {
  await choose(source, "umbrella");
  await click("Ask Files");
  await result.locator("blockquote").waitFor();
  const text = await open(source, { line: "102" });
  const line = text.locator(".files-text mark");
  assert.equal(await line.innerText(), "Bring an umbrella.");
  const bounds = await line.boundingBox();
  assert.ok(bounds.y > 0 && bounds.y < 880);
  await text.close();
  await page.bringToFront();
  for (const file of [image, movie]) {
    const video = file === movie;
    if (video) await page.setViewportSize({ width: 375, height: 812 });
    await choose(file, video ? "HELIOTROPE" : "What is the total?");
    const opt = ask.getByRole("checkbox", { name: new RegExp(file.name) });
    assert.equal(await opt.isChecked(), false);
    if (video) {
      await click("Ask Files");
      await result.getByText("No supporting passage found").waitFor();
      assert.equal(queries.at(-1).visual, undefined);
    }
    await opt.check();
    await click("Ask Files");
    const quote = result.locator("blockquote span").first();
    await quote.waitFor({ timeout: 105000 });
    assert.match(await quote.innerText(), video ? /Reference HELIOTROPE/ : /Total \$86\.00/);
    assert.deepEqual(queries.at(-1).visual, {
      id: file.id,
      version: file.versionId,
      workspace: "org_studio",
      person: "usr_robin",
      consent: true,
    });
    assert.equal(await opt.isChecked(), false);
    assert.ok(await ask.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
    await page.waitForFunction(() => {
      const quote = document.querySelector(".files-inquiry blockquote")?.getBoundingClientRect();
      const dialog = document.querySelector(".files-inquiry")?.closest("dialog").getBoundingClientRect();
      return quote && dialog && quote.top >= dialog.top && quote.bottom <= dialog.bottom;
    });
    await snap(page, video ? "video-phone" : "receipt");
    const viewed = await open(file, video ? { time: "2000" } : {});
    const mark = viewed.getByRole("img", { name: "Cited region" });
    await mark.waitFor();
    if (video) {
      await viewed.waitForFunction(() => Math.abs(document.querySelector("video").currentTime - 2) < 0.15);
      assert.ok(await mark.evaluate((el) => el.getBoundingClientRect().width > 110));
      await snap(viewed, "frame");
      await viewed.locator("video").evaluate((el) => {
        el.currentTime = 4;
      });
      await mark.waitFor({ state: "hidden" });
    } else {
      await viewed.waitForFunction(() => document.querySelector(".files-picture img")?.naturalWidth > 0);
      const { x, y } = await mark.evaluate((el) => {
        const r = el.getBoundingClientRect(),
          p = el.parentElement.getBoundingClientRect();
        return { x: (r.left - p.left) / p.width, y: (r.top - p.top) / p.height };
      });
      assert.ok(x > 0.02 && x < 0.09 && y > 0.72 && y < 0.8);
      await snap(viewed, "region");
      await viewed.getByRole("button", { name: "Rotate", exact: true }).click();
      await mark.waitFor({ state: "hidden" });
    }
    await viewed.close();
    await page.bringToFront();
  }
  assert.deepEqual(errors, []);
  console.log(
    "Private OCR image regions, sampled video seek, no consent by default, no question in URLs, narrow inquiry and Markdown line jump passed",
  );
} catch (e) {
  console.error(errors, (await page.locator("body").innerText()).slice(-850));
  await snap(page, "error");
  throw e;
} finally {
  await browser.close();
}
