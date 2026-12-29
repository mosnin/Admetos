import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, firefox, webkit } from "playwright-core";
import { as, upload, origin } from "./local-client.mjs";
import { pdf } from "./fixtures.mjs";

const engine = process.env.FILES_ENGINE || "chromium";
const owner = as("owner");
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const errors = [];
const tab = async (person = "owner") => {
  const p = await browser.newPage({
    viewport: { width: 1350, height: 890 },
    hasTouch: true,
    reducedMotion: "reduce",
    extraHTTPHeaders: { "x-fixture-person": person },
  });
  p.setDefaultTimeout(24000);
  p.on("pageerror", (e) => errors.push(e.message));
  return p;
};
let p = await tab();
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, "markup-" + engine + "-" + name + ".png"), animations: "disabled" });
};
const button = (name, within = p) => within.getByRole("button", { name, exact: true });
const click = (name, within) => button(name, within).click();
const address = (file) => origin + "/files?item=" + encodeURIComponent(file.urn);
const edit = () => p.locator(".files-draw");
const art = () => edit().locator(".files-draw-surface");
const markCount = () => edit().locator("[data-drawing]").count();
const nav = () => edit().getByLabel("Page number", { exact: true });
const load = async (file) => {
  await p.goto(address(file));
  await click("Annotate");
  await art().waitFor();
};
const pages = async (n) => {
  await p.waitForFunction(
    (n) =>
      document
        .querySelector(".files-draw-surface")
        ?.getAttribute("aria-label")
        ?.startsWith("Page " + n + " drawing"),
    n,
  );
  assert.equal(await nav().inputValue(), String(n));
};
const rect = async () => {
  await art().waitFor();
  const box = await art().boundingBox();
  assert.ok(box && box.width > 80 && box.height > 80);
  return box;
};
const draw = async (name, from, to) => {
  await click(name, edit());
  const box = await rect();
  const point = ([x, y]) => [box.x + x * box.width, box.y + y * box.height];
  const a = point(from),
    b = point(to);
  assert.ok(Math.max(a[1], b[1]) < p.viewportSize().height - 50);
  await p.mouse.move(...a);
  await p.mouse.down();
  await p.mouse.move(...b, { steps: 8 });
  await p.mouse.up();
};
const review = async () => {
  await click("Review & save", edit());
  await p.getByText("Review PDF marks", { exact: true }).waitFor();
};
const read = async (file, version = file.versionId) =>
  Buffer.from(await (await owner.request("/files/" + file.id + "/content?v=" + version + "&download=1")).arrayBuffer());
const written = async () => {
  await p.waitForFunction(() => !document.querySelector(".files-draw") || document.querySelector(".files-draw [role=alert]"));
  if (await edit().count()) throw Error(await edit().locator("[role=alert]").innerText());
};
const fieldPixels = async () => {
  const dark = await edit()
    .locator("canvas")
    .evaluate((canvas) => {
      const ratio = canvas.width / 595;
      const data = canvas.getContext("2d").getImageData(56 * ratio, 182 * ratio, 205 * ratio, 30 * ratio).data;
      let count = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] < 150 && data[i + 1] < 150 && data[i + 2] < 150) count++;
      return count;
    });
  assert.ok(dark > 12, "Expected the form value to appear on the PDF canvas");
};
const id = randomUUID().slice(0, 7);
const input = pdf("Wetland survey", { field: "text", rotate: true });
const file = await upload("Field notes " + id + ".pdf", input, { space: "private" });
try {
  await load(file);
  await pages(1);
  await snap("original");
  await fieldPixels();
  await draw("Highlight", [0.085, 0.085], [0.43, 0.13]);
  await draw("Line", [0.09, 0.144], [0.28, 0.144]);
  await draw("Box", [0.08, 0.205], [0.47, 0.26]);
  assert.equal(await markCount(), 3);
  await click("Undo", edit());
  assert.equal(await markCount(), 2);
  await click("Redo", edit());
  assert.equal(await markCount(), 3);
  await draw("Eraser", [0.215, 0.144], [0.215, 0.144]);
  assert.equal(await markCount(), 2);
  await click("Undo", edit());
  assert.equal(await markCount(), 3);
  await click("Pen", edit());
  await click("Red", edit());
  await draw("Pen", [0.47, 0.12], [0.51, 0.14]);
  assert.equal(await markCount(), 4);
  await snap("desktop");
  await click("Next page", edit());
  await pages(2);
  const before = await rect();
  assert.ok(before.width > before.height);
  await click("Rotate view", edit());
  await p.waitForFunction(() => {
    const r = document.querySelector(".files-draw-surface")?.getBoundingClientRect();
    return r && r.width < r.height;
  });
  await p.setViewportSize({ width: 390, height: 844 });
  await p.waitForFunction(() => document.querySelector(".files-draw-surface")?.getBoundingClientRect().width < 390);
  await draw("Marker", [0.2, 0.19], [0.73, 0.26]);
  assert.equal(await markCount(), 1);
  await click("Line", edit());
  await art().focus();
  await p.keyboard.press("Enter");
  await p.keyboard.press("Shift+ArrowRight");
  await p.keyboard.press("Shift+ArrowRight");
  await p.keyboard.press("ArrowDown");
  await p.keyboard.press("Enter");
  assert.equal(await markCount(), 2);
  await p.keyboard.press("Control+z");
  assert.equal(await markCount(), 1);
  await p.keyboard.press("Control+Shift+Z");
  assert.equal(await markCount(), 2);
  await click("Box", edit());
  await snap("phone");
  await click("Zoom in", edit());
  await p.waitForFunction(() => document.querySelector(".files-draw-surface")?.getBoundingClientRect().width > 395);
  assert.equal(await markCount(), 2);
  await click("125% · Reset zoom", edit());
  await art().waitFor();
  await click("Close", edit());
  await click("Keep editing");
  await review();
  await p.getByText(/6 marks · Pages 1, 2/).waitFor();
  await snap("save");
  await click("Save version");
  await written();
  const next = (await owner.get("/files/" + file.id)).item;
  assert.notEqual(next.versionId, file.versionId);
  assert.deepEqual(await read(file), Buffer.from(input));
  const output = await read(next);
  assert.deepEqual(output.subarray(0, input.length), Buffer.from(input));
  assert.equal((output.toString("latin1").match(/\/Subtype\s*\/Ink\b/g) ?? []).length, 5);
  assert.equal((output.toString("latin1").match(/\/Subtype\s*\/Highlight\b/g) ?? []).length, 1);
  if (process.env.FILES_OFFICE_DIR) await writeFile(join(process.env.FILES_OFFICE_DIR, "Annotated-" + engine + ".pdf"), output);
  await button("Fill form").waitFor();
  await p.setViewportSize({ width: 1300, height: 865 });
  await click("Annotate");
  await art().waitFor();
  if ((await nav().inputValue()) === "2") await click("Previous page", edit());
  await pages(1);
  assert.equal(await markCount(), 0);
  await snap("saved");
  await fieldPixels();
  await draw("Pen", [0.09, 0.32], [0.18, 0.31]);
  await review();
  await click("Keep editing");
  await click("Close", edit());
  await click("Discard marks");
  await edit().waitFor({ state: "hidden" });
  assert.equal((await owner.get("/files/" + file.id)).item.versionId, next.versionId);
  await click("Annotate");
  await art().waitFor();
  if ((await nav().inputValue()) === "2") await click("Previous page", edit());
  await pages(1);
  await draw("Box", [0.14, 0.26], [0.33, 0.29]);
  await review();
  const revised = await upload(file.name, pdf("A later revision"), { space: "private", replace: file.id, baseVersionId: next.versionId });
  await click("Save version");
  await edit()
    .getByText(/A newer version is available/)
    .waitFor();
  await snap("stale");
  assert.equal(await markCount(), 1);
  await review();
  const copy = "Notes " + id + " reviewed.pdf";
  await p.getByLabel("Copy name", { exact: true }).fill(copy);
  await click("Save private copy");
  await written();
  assert.equal((await owner.get("/files/" + file.id)).item.versionId, revised.versionId);
  await p.waitForURL((url) => url.searchParams.get("item") && url.searchParams.get("item") !== file.urn);
  const copyId = new URL(p.url()).searchParams.get("item").split(":").at(-1);
  const saved = (await owner.get("/files/" + copyId)).item;
  assert.equal(saved.name, copy);
  assert.deepEqual((await read(saved)).subarray(0, output.length), output);
  await as("member").request("/files/" + copyId, undefined, 404);
  await p.close();
  p = await tab();
  const sign = await upload("Sign " + id + ".pdf", pdf("Signed", { field: "signature" }), { space: "private" });
  await p.goto(address(sign));
  await p.locator(".pdf-surface[data-loaded=true]").waitFor();
  await click("Next page");
  await p.locator('.pdf-surface[data-loaded=true] canvas[aria-label="Page 2"]').waitFor();
  assert.equal(await button("Annotate").count(), 0);
  assert.equal(await button("Fill form").count(), 0);
  await p.close();
  p = await tab("member");
  const grant = (await owner.post("/items/" + file.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "commenter" })).share;
  await p.goto(address(revised));
  await p.locator(".pdf-surface[data-loaded=true]").waitFor();
  assert.equal(await button("Annotate").count(), 0);
  await owner.post("/shares/" + grant.id + "/revoke");
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "PDF ink, highlight, erase, keyboard, zoom, crop, rotation, form values, conflict, private copy, signature and commenter protections passed.",
  );
} catch (e) {
  console.error((await p.locator("body").innerText()).slice(-640), errors);
  await snap("failed");
  throw e;
} finally {
  await browser.close();
}
