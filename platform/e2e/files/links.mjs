import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { bytes } from "./fixtures.mjs";

const test = as("other");
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const ctx = await browser.newContext({
  viewport: { width: 1200, height: 820 },
  reducedMotion: "reduce",
  extraHTTPHeaders: { "x-fixture-person": "other" },
});
const guest = await browser.newContext({
  viewport: { width: 365, height: 768 },
  reducedMotion: "reduce",
  extraHTTPHeaders: { "x-fixture-person": "guest" },
});
const owner = await ctx.newPage(),
  page = await guest.newPage();
const errors = [];
const parsers = [];
// The preview should stay anonymous in a browser with existing cookies.
// The test binding rejects this cookie on reader script requests.
await guest.addCookies([{ name: "parser-canary", value: "must-be-omitted", url: origin, httpOnly: true }]);
for (const p of [owner, page]) {
  p.setDefaultTimeout(15000);
  p.on("pageerror", () => errors.push("uncaught page error"));
  await p.route("https://**/*", (route) => {
    errors.push("external request");
    return route.abort();
  });
}
page.on("request", (r) => {
  const url = new URL(r.url());
  if (url.pathname.startsWith("/api/") && !url.pathname.startsWith("/api/requests/")) errors.push("personal endpoint");
  if (r.headers()["referer"]?.includes("/r/")) errors.push("leaked link referrer");
});
page.on("response", (response) => {
  const url = new URL(response.url());
  if (!url.pathname.startsWith("/files-readers/")) return;
  parsers.push(response);
  if (!/^\/files-readers\/text\.worker-[\w-]{6,40}\.js$/.test(url.pathname) || url.search) errors.push("unknown parser");
  if (!response.ok() || !response.headers()["content-security-policy"]?.includes("connect-src 'none'")) errors.push("reader policy");
});
const role = (p, type, name) => p.getByRole(type, { name, exact: true });
const click = (p, name) => role(p, "button", name).click();
const holder = (url, opts = {}) => fetch(url, { ...opts, headers: { origin, "x-fixture-person": "guest", ...opts.headers } });
const noScroll = async (p) => assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
try {
  const parent = await test.post("/folders", { name: "Private project " + randomUUID().slice(0, 8), space: "private" });
  const root = await test.post("/folders", { name: "Launch materials", parent: parent.id });
  const sub = await test.post("/folders", { name: "Photos", parent: root.id });
  const outside = await upload("Internal.md", bytes("Only me"), { folder: parent.id }, test);
  const note = await upload("Guide.md", bytes("# Shared guide\nFor **visitors**"), { folder: sub.id }, test);
  const image = Buffer.from(
    await owner.evaluate(() => {
      const canvas = document.createElement("canvas");
      const drawing = canvas.getContext("2d");
      drawing.fillStyle = "#de7240";
      drawing.fillRect(0, 0, 300, 150);
      drawing.fillStyle = "#ffe9b2";
      drawing.beginPath();
      drawing.arc(150, 110, 32, 0, 2 * Math.PI);
      drawing.fill();
      return canvas.toDataURL("image/png").split(",")[1];
    }),
    "base64",
  );
  await upload("Sunset.png", image, { folder: sub.id }, test);
  await owner.goto(origin + "/files?folder=" + parent.id);
  await click(owner, "Actions for " + root.name);
  await role(owner, "menuitem", "Share").click();
  const dialog = owner.getByRole("dialog");
  await role(dialog, "tab", "Link").click();
  await role(dialog, "tab", "Upload link").click();
  await dialog.getByText(/can’t see what’s in the folder/).waitFor();
  await role(dialog, "tab", "View link").click();
  await dialog.getByText(/including files added/).waitFor();
  await click(dialog, "Share");
  const url = await dialog.getByLabel("Link", { exact: true }).inputValue();
  assert(new URL(url).origin === origin && /^\/r\/dfv_[A-Za-z0-9]{40}$/.test(new URL(url).pathname));
  const api = url.replace("/r/", "/api/requests/");
  const response = await holder(api);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.items, [{ id: sub.id, kind: "folder", name: sub.name }]);
  assert.deepEqual(result.path, [{ id: root.id, name: root.name }]);
  assert.equal((await holder(api + "?folder=" + parent.id)).status, 404);
  assert.equal((await holder(api + "/uploads", { method: "POST", body: "{}" })).status, 404);
  const content = (file) => api + "/files/" + file.id + "/content?v=" + file.versionId;
  assert.equal((await holder(content(outside))).status, 404);
  const range = await holder(content(note), { headers: { range: "bytes=0-7" } });
  assert.equal(range.status, 206);
  assert.equal(await range.text(), "# Shared");
  assert.equal(range.headers.get("cache-control"), "no-store");
  assert.equal(range.headers.get("referrer-policy"), "no-referrer");

  const responsePage = await page.goto(url, { waitUntil: "domcontentloaded" });
  assert.equal(responsePage.headers()["referrer-policy"], "no-referrer");
  assert.equal(responsePage.headers()["x-robots-tag"], "noindex");
  await role(page, "heading", root.name).waitFor();
  await click(page, sub.name);
  await role(page, "heading", sub.name).waitFor();
  await noScroll(page);
  await click(page, "Guide.md");
  await page.locator(".files-paper strong").getByText("visitors").waitFor();
  assert.equal(await page.getByRole("button", { name: /^(edit|save|share|upload)/i }).count(), 0);
  await click(page, "Next file");
  await page.waitForFunction(() => document.querySelector(".files-stage img")?.naturalWidth > 0);
  const pending = page.waitForEvent("download");
  await role(page.getByRole("dialog"), "link", "Download").click();
  assert.deepEqual(await readFile(await (await pending).path()), image);
  await click(page, "Close preview");
  await noScroll(page);
  await click(page, root.name);
  await role(page, "heading", root.name).waitFor();
  for (const width of [390, 365, 320]) {
    await owner.setViewportSize({ width, height: 768 });
    await noScroll(owner);
    assert(await dialog.getByRole("tablist").evaluateAll((lists) => lists.every((l) => l.scrollWidth <= l.clientWidth)));
  }
  await click(dialog, "Remove");
  await dialog.getByText("Anyone with the link", { exact: true }).waitFor({ state: "hidden" });
  assert.equal(await dialog.getByLabel("Link", { exact: true }).count(), 0);
  assert.equal((await holder(content(note))).status, 404);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByText(/folder link is unavailable/).waitFor();
  if (engine === "chromium") assert(parsers.length > 0);
  for (const parser of parsers) assert.equal((await parser.request().allHeaders()).cookie, undefined);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Expiring folder view link, anonymous media, isolated reader, range reads, no account API or referrer and revocation passed",
  );
} finally {
  await browser.close();
}
