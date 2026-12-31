import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, firefox, webkit } from "playwright-core";
import { as, upload, origin, extractFixture } from "./local-client.mjs";
import { documents, zip, media } from "./fixtures.mjs";

const engine = process.env.FILES_ENGINE || "chromium";
const id = randomUUID().slice(0, 7);
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const p = await browser.newPage({ viewport: { width: 1320, height: 845 }, reducedMotion: "reduce" });
p.setDefaultTimeout(24000);
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
const owner = as("owner"),
  name = "Fieldwork " + id;
const docs = await documents();
const low = await zip({ "Tide notes.md": docs["Guide.md"], "Depth limit.zip": docs["Archive.zip"] });
const inner = await zip({
  "Findings.docx": docs["Brief.docx"],
  "Details.zip": low,
  "Data.tsv": docs["Data.tsv"],
  "Project.pdf": docs["Project.pdf"],
});
const assets = engine === "chromium" ? await media(p) : {};
const rows = [
  ["Keep/Café.js", docs["Search.ts"]],
  ["Keep/Empty/", ""],
  ["Keep/Hello.txt", "Approved content"],
  ["Read me.md", docs["Guide.md"]],
  ["Study.zip", inner],
  ["Ignore.txt", "Other text"],
  ["Film:Day.txt", "unsupported path"],
  ["Unsafe paths.zip", await zip({ "../outside.txt": "invalid path" })],
  ["ambiguous.txt", "one"],
  ["ambiguous.txt", "two"],
  ["Canvas.svg", '<svg><image href="https://images.example.test/outside"/></svg>'],
  ...Object.entries(assets),
  ...Array.from({ length: 106 }, (_, i) => ["Reports/Field " + (i + 1) + ".txt", "Field number " + (i + 1)]),
];
const bytes = await zip(rows);
const file = await upload(name + ".zip", bytes, { space: "private" });
const snap = async (n) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, "zip-" + engine + "-" + n + ".png"), animations: "disabled" });
};
const stage = p.locator(".files-stage .files-zip").first();
const btn = (n) => stage.getByRole("button", { name: n, exact: true });
const click = (n) => btn(n).click();
const search = stage.getByRole("searchbox", { name: "Search in ZIP" });
const get = (name) => stage.locator("li").filter({ hasText: name }).first();
const opened = stage.locator(".files-zip-content");
const exit = async () => {
  await click("‹ Back to ZIP");
  await opened.waitFor({ state: "hidden" });
};
const network = [],
  unexpected = [];
p.on("request", (req) => {
  const u = new URL(req.url());
  if (/\/files\/[^/]+\/content$/.test(u.pathname)) network.push(u.pathname);
  if (u.hostname === "images.example.test" || u.pathname.startsWith("/api/drive/uploads")) unexpected.push(u.href);
});
try {
  await p.goto(origin + "/files?item=" + encodeURIComponent(file.urn));
  await stage.getByText("Duplicate path", { exact: true }).waitFor();
  assert.equal(await get("ambiguous.txt").getByRole("button").count(), 0);
  assert.equal(await get("ambiguous.txt").getByRole("checkbox").isDisabled(), true);
  await stage.getByText("Unsupported path", { exact: true }).waitFor();
  await click("Extract all");
  await stage.getByRole("alert").waitFor();
  await snap("directory");
  await search.fill("Field ");
  await stage.getByText("106 matching items", { exact: true }).waitFor();
  await click("Next");
  await click("Reports/Field 106.txt");
  await opened.getByText("Field number 106", { exact: true }).waitFor();
  await click("Previous entry");
  await opened.getByText("Field number 105", { exact: true }).waitFor();
  await click("Next entry");
  await opened.getByText("Field number 106", { exact: true }).waitFor();
  await p.keyboard.press("Escape");
  await search.waitFor();
  assert.equal(await search.inputValue(), "Field ");
  await p.waitForFunction(() => document.activeElement?.dataset.archivePath === "Reports/Field 106.txt");
  await search.fill("CAFE\u0301");
  await click("Keep/Café.js");
  await opened.locator("pre [data-token=keyword]").first().waitFor();
  await snap("source");
  await exit();
  await search.fill("");
  await click("Canvas.svg");
  await opened.locator("pre").filter({ hasText: "images.example.test" }).first().waitFor();
  assert.equal(await opened.locator("img").count(), 0);
  await exit();
  await click("Unsafe paths.zip");
  await stage
    .getByRole("alert")
    .filter({ hasText: /unsafe path/ })
    .waitFor();
  assert.equal(await btn("outside.txt").count(), 0);
  await click("Study.zip");
  await click("Findings.docx");
  await opened.getByText("Workshop proposal").waitFor();
  await exit();
  await click("Data.tsv");
  await opened.getByText("Robin").first().waitFor();
  await exit();
  await click("Project.pdf");
  await opened.locator(".pdf-surface[data-loaded=true]").waitFor();
  assert.equal(await btn("Annotate").count(), 0);
  await exit();
  await click("Details.zip");
  await stage.getByText("Nested ZIP limit reached").waitFor();
  assert.equal(await btn("Depth limit.zip").count(), 0);
  await p.setViewportSize({ width: 360, height: 850 });
  await p.waitForFunction(() => {
    const box = document.querySelector('[data-archive-path="Tide notes.md"] bdi')?.getBoundingClientRect();
    return box && box.width > 60 && box.height > 8 && box.height < 35 && box.right <= window.innerWidth;
  });
  assert.ok(await stage.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await snap("nested");
  await click("Tide notes.md");
  await opened.getByRole("heading", { name: "Fieldwork" }).waitFor();
  await snap("markdown");
  assert.equal(await p.evaluate(() => window.inDocument), undefined);
  const [download] = await Promise.all([p.waitForEvent("download"), click("Download")]);
  assert.deepEqual(await readFile(await download.path()), Buffer.from(docs["Guide.md"]));
  await exit();
  await click("‹ Back");
  await btn("Details.zip").waitFor();
  await click("‹ Back");
  await btn("Study.zip").waitFor();
  if (engine === "chromium") {
    await click("Sunset.png");
    await p.waitForFunction(() => document.querySelector(".files-zip-image img")?.naturalWidth === 640);
    await snap("image");
    await exit();
    for (const [entry, tag] of [
      ["Motion.webm", "video"],
      ["Sound check.wav", "audio"],
    ]) {
      await click(entry);
      await opened.locator(tag).evaluate((el) => el.play());
      await p.waitForFunction((sel) => document.querySelector(".files-zip-media " + sel)?.currentTime > 0.02, tag);
      await exit();
    }
  }
  assert.deepEqual(unexpected, []);
  assert.deepEqual([...new Set(network)], ["/api/drive/files/" + file.id + "/content"]);
  assert.equal(network.length, 1);
  await stage.getByRole("checkbox", { name: "Select Keep", exact: true }).check();
  await search.fill("Hello");
  await stage.getByRole("checkbox", { name: "Select Keep/Hello.txt", exact: true }).check();
  await snap("selected");
  await click("Extract selected (2)");
  const confirm = p.getByRole("dialog", { name: "Extract selected items?" });
  await confirm.getByText(/2 files · 1 empty folder/).waitFor();
  await snap("confirm");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  assert.deepEqual(unexpected, []);
  await click("Extract selected (2)");
  await extractFixture(p, confirm, Buffer.byteLength(docs["Search.ts"]) + Buffer.byteLength("Approved content"), 3);
  await p.getByText("3 items added", { exact: true }).waitFor();
  const folder = (await owner.get("?view=search&q=" + id)).items.find((item) => item.kind === "folder" && item.name === name);
  assert.ok(folder);
  const children = async (id) => (await owner.get("?folder=" + id)).items;
  const [keep, ...rest] = await children(folder.id);
  assert.equal(keep.name, "Keep");
  assert.equal(rest.length, 0);
  const files = await children(keep.id);
  assert.deepEqual(files.map((f) => f.name).sort(), ["Café.js", "Empty", "Hello.txt"]);
  assert.deepEqual(await children(files.find((f) => f.name === "Empty").id), []);
  const script = files.find((f) => f.name === "Café.js");
  const actual = await owner.request("/files/" + script.id + "/content");
  assert.deepEqual(Buffer.from(await actual.arrayBuffer()), Buffer.from(docs["Search.ts"]));
  await as("member").request("/files/" + script.id, undefined, 404);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "ZIP search, paging, nested documents, local-only previews, duplicate quarantine, selective private extraction and preserved empty folders passed.",
  );
} catch (e) {
  console.error((await p.locator("body").innerText()).slice(-650), errors, network);
  await snap("failed");
  throw e;
} finally {
  await browser.close();
}
