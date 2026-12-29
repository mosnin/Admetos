// Test paste on loopback only. No external URLs or real clipboard contents.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin } from "./local-client.mjs";

assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium";
const real = engine === "chromium" && process.platform === "linux";
// Chromium's private headless Ozone platform uses an in-process clipboard.
// Keep synthetic clipboard events on other host platforms.
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium"
    ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium", ...(real ? { args: ["--ozone-platform=headless"] } : {}) }
    : {},
);
const owner = as("owner"),
  member = as("member");
const tag = randomUUID().slice(0, 7);
const root = await owner.post("/folders", { name: "Check paste " + tag, space: "private" });
const team = await owner.post("/folders", { name: "Team " + tag, space: "workspace" });
const page = await browser.newPage({ viewport: { width: 1280, height: 908 }, reducedMotion: "reduce" });
const bodies = [],
  errors = [],
  seen = [],
  sends = [];
let step = "open",
  scans = 0;
page.setDefaultTimeout(22000);
if (engine === "chromium") await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
if (real) await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  const url = new URL(r.url());
  if (/^https?:$/.test(url.protocol) && url.origin !== origin) errors.push("Unexpected outside request");
  if (r.method() === "POST" && (url.pathname.startsWith("/api/chat") || url.pathname.endsWith("/shares"))) sends.push(url.pathname);
  if (!url.pathname.startsWith("/api/drive")) return;
  if (r.method() === "POST" && r.headers()["content-type"]?.includes("json")) bodies.push(r.postData());
  if (url.pathname.endsWith("/uploads")) seen.push(r.method());
});
await page.route("https://**/*", (r) => r.abort());
const area = page.locator(".files-dropzone");
const btn = (name, panel = page) => panel.getByRole("button", { name, exact: true });
const click = (name, panel) => btn(name, panel).click();
const dialog = page.getByRole("dialog", { name: "Upload pasted file", exact: true });
const group = page.getByRole("dialog", { name: "Upload pasted files", exact: true });
const upload = (label, container) =>
  Promise.all([
    page
      .waitForResponse((r) => r.url().endsWith("/complete") && r.request().method() === "POST")
      .then(async (r) => {
        assert(r.ok());
        return r.json();
      }),
    click(label, container),
  ]).then(([item]) => item);
async function visit(folder) {
  await page.goto(origin + "/files?folder=" + folder.id);
  await area.waitFor();
  await page.evaluate(() => {
    document.activeElement?.blur();
    window.getSelection()?.removeAllRanges();
  });
}
const snapshot = async (name, node) => {
  await node.waitFor();
  await page.waitForTimeout(140);
  assert(
    await node.evaluate((e) =>
      [e, ...e.querySelectorAll(".files-pasted,.files-pasted-list,.files-drop-review")].every(
        (x) => x.scrollWidth <= x.clientWidth + 1 && x.getBoundingClientRect().right <= innerWidth + 1,
      ),
    ),
    name + " overflow",
  );
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/paste-" + engine + "-" + name + ".png", animations: "disabled" });
  if (engine === "chromium") {
    const issues = await node.evaluate(async (node) =>
      (
        await axe.run(node, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          resultTypes: ["violations"],
        })
      ).violations.map((v) => [v.id, v.nodes[0].target, v.nodes[0].failureSummary]),
    );
    assert.deepEqual(issues, []);
    scans++;
  }
};
const paste = (names = [], target = area) =>
  target.evaluate((el, names) => {
    const data = new DataTransfer();
    data.setData("text/plain", "This is private text, not an upload.");
    data.setData("text/html", '<img src="https://blocked.invalid/note">');
    for (const name of names) data.items.add(new File(["α-" + name], name, { type: "text/plain" }));
    const e = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(e, "clipboardData", { value: data });
    el.dispatchEvent(e);
    return e.defaultPrevented;
  }, names);
const picture = async () => {
  const picture = await area.evaluate(async (el, real) => {
    const canvas = document.createElement("canvas");
    canvas.width = 400;
    canvas.height = 175;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fcf7ed";
    ctx.fillRect(0, 0, 400, 175);
    ctx.fillStyle = "#17454f";
    ctx.font = "bold 22px sans-serif";
    ctx.fillText("Harbor survey", 18, 38);
    for (let i = 0; i < 11; i++) {
      const n = 26 + Math.round(Math.sin(i * 0.57) + 1) * 23 + i * 2;
      ctx.fillStyle = i === 4 ? "#b75b35" : "#218477";
      ctx.fillRect(18 + 33 * i, 155 - n, 23, n);
    }
    const data = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (real) {
      document.activeElement?.blur();
      window.getSelection()?.removeAllRanges();
      await navigator.clipboard.write([new ClipboardItem({ "image/png": data })]);
    } else {
      const tray = new DataTransfer();
      tray.items.add(new File([data], "image.png", { type: "image/png" }));
      const e = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(e, "clipboardData", { value: tray });
      el.dispatchEvent(e);
      if (!e.defaultPrevented) throw new Error("Event missed");
    }
    return [...new Uint8Array(await data.arrayBuffer())];
  }, real);
  if (real) await page.keyboard.press("Control+v");
  await dialog.waitFor();
  const img = dialog.getByRole("img", { name: "Pasted image" });
  await img.waitFor();
  const pixels = await img.evaluate(async (img) => {
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    return [c.width, c.height, ...g.getImageData(20, 140, 1, 1).data.slice(0, 3)];
  });
  assert.deepEqual(pixels, [400, 175, 33, 132, 119]);
  return Buffer.from(picture);
};
try {
  await visit(root);
  step = "text and focus";
  const canceled = "Private " + tag + ".txt";
  assert.equal(await paste(), false);
  assert.equal(await paste([canceled], page.getByRole("searchbox", { name: "Search in Files" })), false);
  assert.equal(await paste([canceled]), true);
  await dialog.getByRole("textbox", { name: "File name" }).waitFor();
  assert.equal(await paste(["skip.txt"], dialog), false);
  assert(!JSON.stringify(bodies).includes(canceled));
  assert(!seen.includes("POST"));
  await click("Cancel", dialog);
  await dialog.waitFor({ state: "hidden" });
  assert(!JSON.stringify(bodies).includes(canceled));
  assert(!seen.includes("POST"));
  step = "picture";
  const png = await picture();
  const input = dialog.getByRole("textbox", { name: "File name" });
  await input.fill("bad/name");
  assert(await btn("Upload here", dialog).isDisabled());
  const title = "Harbor report " + tag + ".png";
  await input.fill(title);
  await snapshot("image", dialog);
  assert(!JSON.stringify(bodies).includes(title));
  const saved = await upload("Upload here", dialog);
  assert.equal(saved.name, title);
  const bytes = Buffer.from(await (await owner.request("/files/" + saved.id + "/content")).arrayBuffer());
  if (!real) assert.deepEqual(bytes, png);
  assert.equal(bytes.readUInt32BE(16), 400);
  assert.equal(bytes.readUInt32BE(20), 175);
  await member.request("/files/" + saved.id + "/content", undefined, 404);
  assert((await owner.get("?folder=" + root.id)).items.some((i) => i.id === saved.id));
  step = "matching names";
  await visit(root);
  await paste([title]);
  await dialog.waitFor();
  await click("Upload here", dialog);
  const matching = page.getByRole("dialog", { name: "Review matching names" });
  await matching.waitFor();
  assert.equal(await matching.getByRole("combobox", { name: "Action for " + title }).inputValue(), "keep");
  await click("Cancel", matching);
  assert.deepEqual(Buffer.from(await (await owner.request("/files/" + saved.id + "/content")).arrayBuffer()), bytes);
  step = "choose";
  await visit(team);
  await page.setViewportSize({ width: 320, height: 720 });
  const one = "Harbor " + tag + ".txt",
    two = "Do not send " + tag + ".pdf";
  const more = Array.from({ length: 21 }, (_, i) => "Sample " + i + " " + tag + ".txt");
  await paste([one, two, ...more]);
  await group.waitFor();
  await click("Clear selection", group);
  assert(await btn("Upload here", group).isDisabled());
  await click("Show more files", group);
  await group.getByRole("checkbox", { name: new RegExp(more.at(-1)) }).waitFor();
  await group.getByRole("checkbox", { name: new RegExp(one) }).check();
  await group.getByText(/1 of 23 files/).waitFor();
  await snapshot("selection-phone", group);
  await group.getByRole("radio", { name: /Only me/ }).check();
  assert(!JSON.stringify(bodies).includes(one));
  const picked = await upload("Upload privately", group);
  assert.equal(picked.space, "private");
  assert.equal(picked.name, one);
  assert.equal(await (await owner.request("/files/" + picked.id + "/content")).text(), "α-" + one);
  await member.request("/files/" + picked.id + "/content", undefined, 404);
  assert(!JSON.stringify(bodies).includes(two));
  assert(!JSON.stringify(bodies).includes(more.at(-1)));
  step = "shared";
  await visit(team);
  const share = "Team " + tag + ".txt";
  assert(await paste([share]));
  await dialog.getByText(/Studio members/).waitFor();
  await snapshot("team-phone", dialog);
  assert(!JSON.stringify(bodies).includes(share));
  const sent = await upload("Upload here", dialog);
  assert.equal(sent.space, "workspace");
  assert.equal(await (await member.request("/files/" + sent.id + "/content")).text(), "α-" + share);
  step = "internal clipboard";
  await visit(root);
  await page.getByRole("checkbox", { name: "Select " + title, exact: true }).check();
  await btn(title).focus();
  await page.keyboard.press("Control+c");
  await btn("Paste here").waitFor();
  assert.equal(await paste([canceled]), false);
  await click("Clear clipboard");
  step = "picker";
  await page.goto(origin + "/chat");
  await click("Ask Files");
  const chat = page.getByRole("dialog", { name: "Ask Files in Chat" });
  await click("Choose sources", chat);
  const pick = page.getByRole("dialog", { name: "Choose from Files" });
  const local = page.getByRole("dialog", { name: "Review pasted files" });
  const review = page.getByRole("dialog", { name: "Upload to Files" });
  const row = btn("Upload from device", pick);
  const privateFile = "Álbum " + tag + ".txt";
  const other = "Skip from picker " + tag + ".txt";
  await row.waitFor();
  assert.equal(await paste([privateFile, other], row), true);
  await local.waitFor();
  await local.getByRole("checkbox", { name: /Skip from picker/ }).uncheck();
  await snapshot("picker-phone", local);
  assert(!JSON.stringify(bodies).includes(privateFile));
  assert(!JSON.stringify(bodies).includes(other));
  await click("Continue", local);
  await btn("Upload privately", review).waitFor();
  const added = await upload("Upload privately", review);
  assert.equal(added.space, "private");
  assert.equal(added.name, privateFile);
  assert.equal(await (await owner.request("/files/" + added.id + "/content")).text(), "α-" + privateFile);
  await member.request("/files/" + added.id + "/content", undefined, 404);
  await click("Select 1 upload", page.getByRole("dialog", { name: "Uploads in Only me" }));
  await btn("Use 1 file", pick).waitFor();
  await click("Cancel", pick);
  await btn("Choose sources", chat).waitFor();
  assert(!JSON.stringify(bodies).includes(other));
  assert.deepEqual(sends, []);
  assert(!JSON.stringify(bodies).includes("This is private text"));
  assert.deepEqual(errors, []);
  console.log(
    engine,
    real ? "Headless system PNG paste," : "PNG paste event,",
    "renaming, duplicate review, private overrides, multi-file selection, cancellation, permissions, internal clipboard, embedded picker, text and focus passed",
    scans ? scans + " accessibility checks" : "",
  );
} catch (error) {
  console.error(step, errors, (await page.locator("body").innerText()).slice(-512));
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/paste-" + engine + "-failure.png" });
  throw error;
} finally {
  await browser.close();
}
