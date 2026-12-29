import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium";
const owner = as("owner"),
  saved = await owner.get("/display");
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const errors = [];
const prepare = async (other = false) => {
  const page = await browser.newPage({
    viewport: { width: 1250, height: 846 },
    reducedMotion: "reduce",
    ...(other ? { extraHTTPHeaders: { "x-fixture-person": "member" } } : {}),
  });
  if (engine === "chromium") await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(17500);
  return page;
};
const page = await prepare();
const tag = "P" + randomUUID().slice(0, 7);
const folder = await owner.post("/folders", { name: "Postcards " + tag, space: "private" });
const target = { folder: folder.id, space: "private" };
const gallery = origin + "/files?space=private&folder=" + folder.id;
const generated = async (index) =>
  Buffer.from(
    await page.evaluate((i) => {
      const canvas = document.createElement("canvas");
      canvas.width = i === 1 ? 480 : 960;
      canvas.height = i === 1 ? 720 : 600;
      const c = canvas.getContext("2d");
      const [sky, sun, hill, sea] = [
        ["#f5c79e", "#ffefc1", "#894646", "#284758"],
        ["#a7d1de", "#fffadd", "#33455f", "#518f86"],
        ["#c1b6ec", "#ffe3d1", "#564170", "#332549"],
        ["#b4d3c4", "#fdf5db", "#11564a", "#1c3a43"],
      ][i];
      const w = canvas.width,
        h = canvas.height;
      c.fillStyle = sky;
      c.fillRect(0, 0, w, h);
      c.fillStyle = sun;
      c.beginPath();
      c.arc(w * 0.64, h * 0.38, w * 0.117, 0, 2 * Math.PI);
      c.fill();
      for (const [j, color] of [hill, sea].entries()) {
        c.fillStyle = color;
        c.beginPath();
        c.moveTo(-1, h);
        c.lineTo(-1, h * (j ? 0.66 : 0.48));
        c.bezierCurveTo(w * 0.4, h * (j ? 1 : 0.27), w * 0.67, h * (j ? 0.39 : 0.96), w + 1, h * (j ? 0.76 : 0.43));
        c.lineTo(w + 1, h);
        c.fill();
      }
      return canvas.toDataURL("image/png").split(",")[1];
    }, index),
    "base64",
  );
const btn = (p, name) => p.getByRole("button", { name, exact: true });
const show = (p) => p.getByRole("dialog", { name: "Photo slideshow", exact: true });
const active = (p, file) => show(p).getByRole("img", { name: file.name, exact: true }).waitFor();
let scans = 0;
const check = async (p, label, root = show(p)) => {
  await root.waitFor();
  await p.waitForFunction(({ width, height }) => {
    const bounds = document.querySelector(".files-photos")?.getBoundingClientRect();
    return bounds && Math.abs(bounds.width - width) < 2 && Math.abs(bounds.height - height) < 2;
  }, p.viewportSize());
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/photos-" + engine + "-" + label + ".png", animations: "disabled" });
  const layout = await root.evaluate((el) => {
    const out = [];
    for (const btn of el.querySelectorAll("button,select,h2")) {
      const box = btn.getBoundingClientRect();
      if (box.width && (box.left < -1 || box.right > innerWidth + 1 || box.top < -1 || box.bottom > innerHeight + 1 || box.width < 24))
        out.push([btn.getAttribute("aria-label") ?? btn.tagName, box.x, box.y, box.width]);
    }
    return { out, overflow: el.scrollWidth > el.clientWidth + 1 };
  });
  assert.deepEqual(layout, { out: [], overflow: false }, label + JSON.stringify(layout));
  if (engine === "chromium") {
    const violations = await root.evaluate(async (el) =>
      (
        await window.axe.run(el, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          resultTypes: ["violations"],
        })
      ).violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
    );
    assert.deepEqual(violations, [], label + JSON.stringify(violations));
    scans++;
  }
};
try {
  await owner.post("/display", { layout: "list", sort: "name", ascending: true });
  const items = [];
  for (const [i, title] of ["A sunset", "C mountains", "D bay"].entries()) {
    items.push(await upload(title + " " + tag + ".png", await generated(i), { ...target, mediaType: "image/png" }));
  }
  await upload("B notes " + tag + ".txt", Buffer.from("Not a photo."), target);
  const [a, b, c] = items;
  const nav = [];
  page.on("request", (r) => {
    if (r.isNavigationRequest()) nav.push(new URL(r.url()).pathname);
  });
  // Complete the cold route load before releasing the signed-in identity.
  // The first navigation must preserve this exact panel and its neighbors.
  const gate = Promise.withResolvers();
  await page.route("**/api/session", async (route) => {
    await gate.promise;
    await route.continue();
  });
  await page.goto(gallery, { waitUntil: "domcontentloaded" });
  try {
    await page.getByText("Checking your Admetos account…", { exact: true }).waitFor();
  } finally {
    gate.resolve();
  }
  await btn(page, c.name).waitFor();
  await page.unroute("**/api/session");
  const panel = await page.locator(".files-panel").first().elementHandle();
  await btn(page, a.name).click();
  await page.locator(".files-start-show").waitFor();
  assert(await panel.evaluate((e) => e.isConnected), "Lost folder state on the first open");
  await btn(page, "Start slideshow").click();
  const s = show(page);
  const click = (name) => btn(s, name).click();
  await active(page, a);
  await click("Pause slideshow");
  assert.deepEqual(nav, ["/files"]);
  await check(page, "start");
  await click("Next photo");
  await active(page, b);
  await click("Zoom in");
  await s.getByText("150%").waitFor();
  await click("Rotate photo");
  await s.getByText("100%").waitFor();
  await click("Photo strip");
  await check(page, "rotate");
  await page.keyboard.press("End");
  await active(page, c);
  await click("Go to photo 1");
  await active(page, a);
  await click("Photo strip");
  if (engine === "chromium" && (await btn(s, "Full screen").isVisible())) {
    await click("Full screen");
    await btn(s, "Exit full screen").waitFor();
    await click("Exit full screen");
    await btn(s, "Full screen").waitFor();
  }
  await s.getByLabel("Time per photo").selectOption("2");
  await click("Play slideshow");
  await active(page, b);
  await click("Pause slideshow");
  await click("Loop slideshow");
  await click("Previous photo");
  await active(page, a);
  await click("Previous photo");
  await active(page, c);
  await page.setViewportSize({ width: 320, height: 690 });
  await click("Photo strip");
  await check(page, "phone");
  const stage = s.locator(".files-photo-stage");
  const box = await stage.boundingBox();
  const x = box.x + box.width * 0.25,
    y = box.y + box.height * 0.5;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + box.width * 0.56, y + 3, { steps: 8 });
  await page.mouse.up();
  await active(page, b);
  await page.setViewportSize({ width: 690, height: 320 });
  await check(page, "landscape");
  await page.keyboard.press("Escape");
  await s.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Start slideshow");
  await page.setViewportSize({ width: 1340, height: 860 });
  await btn(page, "Start slideshow").click();
  await active(page, a);
  await click("Pause slideshow");
  const replacement = await upload(b.name, await generated(3), {
    ...target,
    replace: b.id,
    baseVersionId: b.versionId,
    mediaType: "image/png",
  });
  await click("Next photo");
  await s.getByText(/This photo changed/).waitFor();
  assert.equal(await s.locator("img").count(), 0);
  await check(page, "changed");
  await click("Show current version");
  await active(page, b);
  assert((await s.locator(".files-photo-stage img").getAttribute("src")).includes(replacement.versionId));
  await click("Open file");
  await s.waitFor({ state: "detached" });
  await page.locator(".files-picture img").first().waitFor();
  await page.waitForFunction((n) => document.querySelector(".files-picture img")?.alt === n, b.name);
  assert.equal(new URL(page.url()).searchParams.get("item"), b.urn);
  await btn(page, "Close preview").click();

  // A deep link does not acquire neighboring files from the active folder.
  const deep = await prepare();
  await deep.bringToFront();
  await deep.goto(origin + "/files?item=" + encodeURIComponent(a.urn));
  await btn(deep, "Expand photo").click();
  const single = deep.getByRole("dialog", { name: "Photo viewer", exact: true });
  const picture = single.getByRole("img", { name: a.name, exact: true });
  await picture.waitFor();
  assert.equal(await btn(single, "Next photo").count(), 0);
  await single.getByText("960 × 600").waitFor();
  await single.locator(".files-photo-stage").dblclick();
  await single.getByText("200%").waitFor();
  const left = (await picture.boundingBox()).x;
  await btn(single, "Zoom out").focus();
  await deep.keyboard.press("ArrowRight");
  await deep.waitForFunction((x) => document.querySelector(".files-photo-stage img")?.getBoundingClientRect().x < x - 10, left);
  await deep.keyboard.press("0");
  await single.getByText("100%").waitFor();
  await check(deep, "one", single);
  await btn(single, "Back to preview").click();
  await single.waitFor({ state: "detached" });
  await deep.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Expand photo");
  const grants = [];
  for (const f of items)
    grants.push((await owner.post("/items/" + f.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" })).share.id);
  const reader = await prepare(true);
  await reader.bringToFront();
  await reader.goto(origin + "/files?view=search&q=" + tag);
  const entries = reader.locator(".files-entry .files-name-cell");
  await entries.nth(2).waitFor();
  const names = await entries.allTextContents();
  const sequence = names.map((n) => items.find((i) => i.name === n)).filter(Boolean);
  assert.equal(sequence.length, 3);
  const [start, restricted, removed] = sequence;
  await btn(reader, start.name).click();
  await btn(reader, "Start slideshow").click();
  await active(reader, start);
  const r = show(reader);
  await btn(r, "Pause slideshow").click();
  await owner.post("/actions", { op: "delivery", id: restricted.id, set: { actions: ["download"], scope: "readers", revision: 0 } });
  let reads = 0;
  reader.on("request", (req) => {
    if (req.url().includes(restricted.id + "/content")) reads++;
  });
  await btn(r, "Next photo").click();
  await r.getByText(/This photo is unavailable/).waitFor();
  assert(!(await r.innerText()).includes(restricted.name));
  assert.equal(reads, 0);
  await check(reader, "restricted");
  await btn(r, "Next photo").click();
  await active(reader, removed);
  await btn(r, "Photo strip").click();
  await owner.post("/shares/" + grants[items.indexOf(removed)] + "/revoke");
  await reader.evaluate(() => window.dispatchEvent(new Event("focus")));
  await r.getByText(/This photo is unavailable/).waitFor();
  assert.equal(await r.locator("img").count(), 0);
  assert(!(await r.innerText()).includes(removed.name));
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Photo playback, single-photo zoom and pan, skip documents, manual and timed steps, rotation, zoom, wrap, focus, phone, changed revision, restricted original and revoked access passed.",
    scans,
    "accessibility checks.",
  );
} catch (error) {
  console.error((await page.locator("body").innerText()).slice(-1000), errors);
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/photos-" + engine + "-failed.png" });
  throw error;
} finally {
  await browser.close();
  await owner.post("/display", saved);
}
