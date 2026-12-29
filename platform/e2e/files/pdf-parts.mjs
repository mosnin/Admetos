import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, upload, origin } from "./local-client.mjs";

assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const MiB = 1024 ** 2;
// A real cross-reference table with page streams far apart. Opening page 1
// should not fetch unrelated stream data, even if the entire file fits in RAM.
function largePdf() {
  const entries = [],
    chunks = [];
  let size = 0;
  function put(value) {
    const data = typeof value === "string" ? Buffer.from(value, "ascii") : value;
    size += data.length;
    chunks.push(data);
  }
  function object(...parts) {
    entries.push(size);
    put(entries.length + " 0 obj\n");
    parts.forEach(put);
    put("\nendobj\n");
  }
  const block = Buffer.alloc(25 * MiB, 0x20);
  const space = () => object("<< /Length " + block.length + " >>\nstream\n", block, "\nendstream");
  function content(title, line, y) {
    const commands =
      [
        "0.10 0.21 0.27 rg 0 0 595 842 re f",
        "0.79 0.94 0.88 rg 0 0 595 500 re f",
        "0.31 0.65 0.60 rg 0 0 m 0 190 l 194 " + y + " l 315 104 l 455 282 l 595 130 l 595 0 l f",
        "0.93 0.96 1 rg BT /F1 13 Tf 50 760 Td (FIELD GUIDE     /     2026) Tj ET",
        "BT /F1 34 Tf 50 625 Td (" + title + ") Tj ET",
        "0.13 0.24 0.32 rg BT /F1 18 Tf 50 405 Td (" + line + ") Tj ET",
      ].join("\n") + "\n";
    object("<< /Length " + commands.length + " >>\nstream\n" + commands + "endstream");
  }
  put("%PDF-1.6\n");
  object("<< /Type /Catalog /Pages 2 0 R /Outlines 4 0 R >>");
  object("<< /Type /Pages /Kids [6 0 R 7 0 R 8 0 R] /Count 3 >>");
  object("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  object("<< /Type /Outlines /Count 1 /First 5 0 R /Last 5 0 R >>");
  object("<< /Title (Field notes) /Parent 4 0 R /Dest [8 0 R /Fit] >>");
  for (const n of [9, 11, 13])
    object("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents " + n + " 0 R /Resources << /Font << /F1 3 0 R >> >> >>");
  content("North coast", "The inlet and headlands", 330);
  space();
  content("Survey map", "Tide table and safe crossings", 311);
  space();
  content("Observations", "Field notes and contacts", 235);
  const dir = size;
  put("xref\n0 " + (entries.length + 1) + "\n0000000000 65535 f \n");
  entries.forEach((i) => put(String(i).padStart(10, "0") + " 00000 n \n"));
  put("trailer\n<< /Size " + (entries.length + 1) + " /Root 1 0 R >>\nstartxref\n" + dir + "\n%%EOF\n");
  return Buffer.concat(chunks);
}
const engine = process.env.FILES_ENGINE ?? "chromium",
  owner = as("owner"),
  tag = randomUUID().slice(0, 7);
const data = largePdf();
const file = await upload("Coast survey " + tag + ".pdf", data, { mediaType: "application/pdf", space: "private" });
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const errors = [],
  network = [],
  responses = [];
const matches = (url) => new URL(url).pathname.endsWith("/" + file.id + "/content");
const prepare = async (person) => {
  const p = await browser.newPage({
    viewport: { width: 1340, height: 850 },
    reducedMotion: "reduce",
    extraHTTPHeaders: { "x-fixture-person": person },
  });
  p.setDefaultTimeout(18000);
  if (engine === "chromium") await p.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  p.on("pageerror", (e) => errors.push([person, step, e.message, e.stack?.slice(0, 160)]));
  p.on("request", (r) => {
    if (matches(r.url())) network.push({ person, version: new URL(r.url()).searchParams.get("v"), range: r.headers().range });
  });
  p.on("response", (r) => {
    if (matches(r.url()))
      responses.push({ person, status: r.status(), length: Number(r.headers()["content-length"]), range: r.headers()["content-range"] });
  });
  return p;
};
const b = (el, name) => el.getByRole("button", { name, exact: true });
const click = (p, name) => b(p.locator(".pdf-reader"), name).click();
const direct = origin + "/files?item=" + encodeURIComponent(file.urn);
const loaded = async (p, n) => p.locator('.pdf-surface[data-loaded=true] canvas[aria-label="Page ' + n + '"]').waitFor();
let scans = 0;
const inspect = async (p, label) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/pdf-parts-" + engine + "-" + label + ".png", animations: "disabled" });
  const el = p.locator(".files-stage").first();
  assert(await el.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
  if (engine === "chromium") {
    const problems = await el.evaluate(async (e) =>
      (
        await window.axe.run(e, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          resultTypes: ["violations"],
        })
      ).violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
    );
    assert.deepEqual(problems, []);
    scans++;
  }
};
const dataRead = () => responses.filter((r) => r.person === "owner" && r.status === 206).reduce((t, r) => t + r.length, 0);
const page = await prepare("owner");
let step = "open";
try {
  await page.goto(direct);
  await loaded(page, 1);
  assert.equal(await b(page, "Fill form").count(), 0);
  assert.equal(await b(page, "Annotate").count(), 0);
  await page.getByText(/Viewing online in parts/).waitFor();
  const first = dataRead();
  assert(first > 0 && first < 2 * MiB);
  await inspect(page, "first");
  step = "jump";
  await click(page, "Next page");
  await loaded(page, 2);
  assert(dataRead() > first);
  await click(page, "Text");
  await page
    .locator(".files-pdf")
    .getByText(/Tide table/)
    .waitFor();
  await click(page, "Page");
  await loaded(page, 2);
  await click(page, "Bookmarks");
  await click(page, "Field notes");
  await loaded(page, 3);
  await click(page, "Find");
  await page.getByRole("searchbox", { name: "Find in PDF" }).fill("inlet");
  await click(page, /^Page 1 · \d+ match/);
  await loaded(page, 1);
  await page.locator(".pdf-match").first().waitFor();
  await inspect(page, "find");
  await click(page, "Pages");
  await page.locator(".pdf-rail canvas").first().waitFor();
  await page.setViewportSize({ width: 360, height: 770 });
  await inspect(page, "phone");
  const total = dataRead();
  assert(total < 3 * MiB);
  assert(responses.every((r) => r.status === 206 && r.range?.endsWith("/" + data.length) && r.length <= 2 * MiB));

  step = "cached page after revocation";
  const grant = await owner.post("/items/" + file.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  const guest = await prepare("member");
  await guest.goto(direct);
  await loaded(guest, 1);
  await click(guest, "Next page");
  await loaded(guest, 2);
  await owner.post("/shares/" + grant.share.id + "/revoke");
  await click(guest, "Previous page");
  await guest.getByText(/no longer have access to this PDF/).waitFor();
  assert.equal(await guest.locator(".pdf-surface").count(), 0);
  assert(responses.some((r) => r.person === "member" && [403, 404].includes(r.status)));

  step = "incorrect server range";
  const offline = await prepare("owner");
  let intercepted = 0;
  await offline.route("**/files/" + file.id + "/content*", async (route) => {
    if (route.request().headers().range === "bytes=0-0" || intercepted) return route.continue();
    intercepted++;
    await route.fulfill({
      status: 206,
      contentType: "application/pdf",
      headers: { "content-range": "bytes 0-1/" + data.length },
      body: "!!",
    });
  });
  await offline.goto(direct);
  await offline.getByText(/Couldn’t load part of this PDF/).waitFor();
  assert.equal(await offline.locator(".pdf-surface").count(), 0);
  await b(offline.locator(".files-stage"), "Try again").click();
  await loaded(offline, 1);
  assert.equal(intercepted, 1);
  step = "close while opening";
  const closing = await prepare("owner");
  const gate = Promise.withResolvers();
  const path = "**/files/" + file.id + "/content*";
  await closing.route(path, async (route) => {
    if (route.request().headers().range !== "bytes=0-0") await gate.promise;
    await route.continue().catch(() => {});
  });
  const pending = closing.waitForRequest((r) => matches(r.url()) && r.headers().range !== "bytes=0-0");
  await closing.goto(direct);
  await pending;
  await b(closing, "Close preview").click();
  await closing.locator(".files-stage").waitFor({ state: "detached" });
  gate.resolve();
  await closing.unroute(path);
  await closing.goto(direct);
  await loaded(closing, 1);
  assert(network.every((r) => r.version === file.versionId && /^bytes=\d+-\d+$/.test(r.range)));
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "PDF size",
    data.length,
    "first page",
    first,
    "all three pages with tools",
    total,
    "versions, reading, find, outline, cached revocation, invalid range, retry and close during transfer passed.",
    scans,
    "accessibility checks.",
  );
} catch (error) {
  console.error(
    step,
    errors,
    network.length,
    responses.slice(-5),
    await Promise.all(
      browser.contexts().flatMap((c) =>
        c
          .pages()
          .filter((p) => !p.isClosed())
          .map((p) =>
            p
              .locator(".files-stage")
              .first()
              .allTextContents()
              .then((t) => t.join(" ").slice(-330)),
          ),
      ),
    ),
  );
  throw error;
} finally {
  await browser.close();
}
