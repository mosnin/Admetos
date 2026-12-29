import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const owner = as("owner"),
  tag = randomUUID().slice(0, 7);
const home = await owner.post("/folders", { name: "Map toolkit " + tag, space: "private" });
const destination = { folder: home.id, space: "private" };
const page = await browser.newPage({ viewport: { width: 1344, height: 884 }, reducedMotion: "reduce" });
const errors = [],
  outside = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  if (/^https?:/.test(r.url()) && new URL(r.url()).origin !== origin) outside.push(new URL(r.url()).hostname);
});
page.setDefaultTimeout(19000);
if (engine === "chromium") await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
const editor = page.locator(".files-window[data-editor=true]");
const btn = (name, scope = editor) => scope.getByRole("button", { name, exact: true });
const field = (name) => editor.getByLabel(name, { exact: true });
const code = field("Code snippet content");
const changed = async (s) =>
  page.waitForFunction((value) => [...document.querySelectorAll(".files-code .cm-line")].map((l) => l.textContent).join("\n") === value, s);
const snap = async (id) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/code-" + engine + "-" + id + ".png", animations: "disabled" });
};
const check = async (id) => {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await snap(id);
  const overflow = await editor.evaluate((el) =>
    [el, ...el.querySelectorAll(".files-code,.files-code-tools,.files-code-search,.files-code-search > div,.files-window-head")]
      .filter((d) => d.scrollWidth > d.clientWidth + 1)
      .map((d) => d.className),
  );
  assert.deepEqual(overflow, [], id);
  if (engine === "chromium") {
    const failures = await editor.evaluate(async (el) =>
      (
        await axe.run(el, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          resultTypes: ["violations"],
        })
      ).violations.map((v) => [v.id, v.nodes.slice(0, 2).map((n) => [n.target, n.failureSummary])]),
    );
    assert.deepEqual(failures, []);
  }
};
const read = async (id, suffix = "") => Buffer.from(await (await owner.request("/files/" + id + "/content" + suffix)).arrayBuffer());
const text = [
  "// Elevation in metres",
  "type Point = { name: string; height: number };",
  "",
  "export function highest(points: Point[]) {",
  "  return points.reduce((top, point) =>",
  "    point.height > top.height ? point : top",
  "  );",
  "}",
  "",
  'const labels = ["Norte", "南", "🌄"];',
  'const token = "{}\\\\$1";',
].join("\n");
let step = "create";
try {
  await page.goto(origin + "/files?space=private&folder=" + home.id);
  await btn("New", page).click();
  await page.getByRole("menuitem", { name: "Code snippet", exact: true }).click();
  await field("File name").fill("summits.js");
  await field("Language and file extension").selectOption("Python");
  assert.equal(await field("File name").inputValue(), "summits.py");
  await field("Language and file extension").selectOption("TypeScript");
  assert.equal(await field("File name").inputValue(), "summits.ts");
  await code.focus();
  await page.keyboard.insertText(text);
  await changed(text);
  await code.locator(".tok-keyword").first().waitFor();
  await check("desktop");
  step = "indent";
  await code.focus();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Tab");
  await page.waitForFunction(() => document.querySelector(".files-code .cm-line")?.textContent.startsWith("  // Elevation"));
  await page.keyboard.press("Shift+Tab");
  await changed(text);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Tab");
  assert.equal(await code.evaluate((el) => el === document.activeElement), false);
  assert.equal(await editor.isVisible(), true);
  step = "replace";
  await btn("Find").click();
  const query = field("Find in code");
  await query.fill("{}\\\\$1");
  await editor.getByText("1 match", { exact: true }).waitFor();
  await query.fill("point.height");
  await field("Replacement").fill("point.$1");
  await btn("Replace all").click();
  await changed(text.replace("point.height", "point.$1"));
  await btn("Undo").click();
  await changed(text);
  await btn("Redo").click();
  await changed(text.replace("point.height", "point.$1"));
  await btn("Undo").click();
  await changed(text);
  await query.fill("height");
  await field("Replacement").fill("elevation");
  await query.press("Enter");
  await editor.getByText("1 of 3", { exact: true }).waitFor();
  await query.press("Shift+Enter");
  await editor.getByText("3 of 3", { exact: true }).waitFor();
  await page.setViewportSize({ width: 320, height: 718 });
  await editor.locator(".files-code-current").first().waitFor();
  await check("find");
  await btn("Replace all").click();
  const expected = text.replaceAll("height", "elevation");
  await changed(expected);
  await btn("Close find").click();
  await btn("Undo").click();
  await changed(text);
  await btn("Redo").click();
  await changed(expected);
  step = "go to";
  await code.press("Control+g");
  await field("Line number").fill("44");
  assert(await btn("Go").isDisabled());
  await field("Line number").fill("10");
  await field("Line number").press("Enter");
  await editor.getByText("Ln 10, Col 1", { exact: true }).waitFor();
  await btn("Wrap").click();
  assert(await code.evaluate((el) => el.classList.contains("cm-lineWrapping")));
  await page.waitForFunction(() => {
    const row = document.querySelector(".files-code .cm-activeLine")?.getBoundingClientRect();
    const area = document.querySelector(".files-code-surface")?.getBoundingClientRect();
    return row && area && row.top >= area.top - 1 && row.top < area.bottom - 20;
  });
  await check("wrap");
  step = "save";
  await btn("Create").click();
  await btn("Edit file", page).waitFor();
  const file = (await owner.get("?folder=" + home.id)).items.find((f) => f.name === "summits.ts");
  assert.ok(file);
  assert((await read(file.id)).equals(Buffer.from(expected)));
  step = "original bytes";
  const original = "\uFEFF" + text.replaceAll("\n", "\r\n") + "\r\n";
  const prior = await upload("Field notes " + tag + ".ts", Buffer.from(original), destination);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 1280, height: 856 });
  await page.goto(origin + "/files?item=" + encodeURIComponent(prior.urn));
  await btn("Edit file", page).click();
  await editor.getByText("CRLF · BOM", { exact: true }).waitFor();
  await code.locator(".tok-keyword").first().waitFor();
  await code.press("Control+f");
  await query.fill("height");
  await field("Replacement").fill("elevation");
  await check("dark");
  await btn("Replace all").click();
  await query.press("Escape");
  await code.press("Control+s");
  await editor.waitFor({ state: "detached" });
  assert((await read(prior.id)).equals(Buffer.from(original.replaceAll("height", "elevation"))));
  assert((await read(prior.id, "?v=" + prior.versionId)).equals(Buffer.from(original)));
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
  console.log(
    engine,
    "Language, syntax, multiline indentation, keyboard exit, literal replace, undo and redo, wrap, line jump, 320px, dark, CRLF, BOM and both versions passed.",
  );
} catch (e) {
  console.error(step, errors, outside, (await editor.allTextContents()).join(" ").slice(-700));
  await snap("failure");
  throw e;
} finally {
  await browser.close();
}
