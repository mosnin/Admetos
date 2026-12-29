import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, upload, origin } from "./local-client.mjs";

const engine = process.env.FILES_ENGINE || "chromium";
const owner = as("owner"),
  member = as("member");
const tag = randomUUID().slice(0, 7),
  filename = "Route notes " + tag + ".md";
const fence = String.fromCharCode(96).repeat(3);
const lines = ["# Routes", "", "Walk north 🏔️", "", fence + "js", "const trail = 4;", fence];
const bytes = Buffer.from("\uFEFF" + lines.join("\r\n"), "utf8");
const doc = await upload(filename, bytes, { space: "private" });
const grant = (await owner.post("/items/" + doc.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "editor" })).share;
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const errors = [];
const create = async (person, width) => {
  const page = await browser.newPage({
    viewport: { width, height: 886 },
    reducedMotion: "reduce",
    extraHTTPHeaders: { "x-fixture-person": person },
  });
  page.setDefaultTimeout(30000);
  page.on("pageerror", (e) => errors.push(e.message));
  return page;
};
let a = await create("owner", 1366);
const b = await create("member", 390);
const snap = async (p, n) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/coauthor-" + engine + "-" + n + ".png", animations: "disabled" });
};
const btn = (p, n) => p.getByRole("button", { name: n, exact: true });
const click = (p, n) => btn(p, n).click();
const address = origin + "/files?item=" + encodeURIComponent(doc.urn);
const shared = (p) => p.getByLabel("Shared text", { exact: true });
const synced = (p) => p.getByText("Synced with editors", { exact: true }).waitFor();
const enter = async (p) => {
  await p.goto(address);
  await click(p, "Edit file");
  await click(p, "Edit together");
  await click(p, "Join session");
  await shared(p).waitFor();
  await synced(p);
};
const waitLine = async (p, s) =>
  p.waitForFunction((s) => document.querySelector(".files-live-document .cm-content")?.textContent?.includes(s), s);
async function choose(p, n) {
  await shared(p).focus();
  await p.keyboard.press("Control+Home");
  for (let i = 1; i < n; i++) await p.keyboard.press("ArrowDown");
  await p.keyboard.press("Home");
  await p.keyboard.press("Shift+End");
}
const selected = async (p) => p.evaluate(() => document.getSelection()?.toString());
const thread = (p) => p.locator(".files-live-comments [data-file-thread]").filter({ hasText: "Check this number" }).first();
const pane = (p) => p.locator(".files-live-comments");
try {
  await enter(a);
  await shared(a).focus();
  await a.keyboard.press("Control+Home");
  await a.keyboard.insertText("Survey\n");
  await synced(a);
  await choose(a, 1);
  await click(a, "Comment on selection");
  await a.getByText(/selection includes unpublished/).waitFor();
  await click(a, "Dismiss comment message");
  await choose(a, 7);
  assert.ok((await selected(a)).includes("const trail"), await selected(a));
  await click(a, "Comment on selection");
  await pane(a)
    .locator(".files-review-selected")
    .filter({ hasText: /Saved version · Selected text/ })
    .waitFor();
  const draft = pane(a).locator(".disc > .disc-compose textarea");
  await draft.fill("Check this number in the example.");
  await draft.press("Enter");
  await thread(a).waitFor();
  const id = await thread(a).getAttribute("data-file-thread");
  await snap(a, "before");
  await enter(b);
  await waitLine(b, "Survey");
  await click(b, "Comments");
  await thread(b).locator(".files-review-jump").click();
  await pane(b).waitFor({ state: "hidden" });
  await b.waitForFunction(
    () => document.activeElement?.matches(".cm-content") && document.getSelection()?.toString() === "const trail = 4;",
  );
  await snap(b, "selection");
  // Another user makes the selected text move down the page.
  await shared(a).focus();
  await a.keyboard.press("Control+Home");
  await a.keyboard.insertText("Read first\n");
  await waitLine(b, "Read first");
  await click(b, "Comments");
  await click(thread(b), "Reply");
  const reply = thread(b).locator(".disc-compose textarea");
  await reply.fill("I checked it. Use five.");
  await click(thread(b), "Send");
  await thread(b).getByText(/checked it/).waitFor();
  await thread(a)
    .getByText(/checked it/)
    .waitFor();
  await snap(b, "reply");
  await thread(b).locator(".files-review-jump").click();
  await pane(b).waitFor({ state: "hidden" });
  await b.waitForFunction(
    () => document.activeElement?.matches(".cm-content") && document.getSelection()?.toString() === "const trail = 4;",
  );
  await b.keyboard.insertText("const trail = 5;");
  await waitLine(a, "const trail = 5;");
  await thread(a).locator(".files-review-jump").click();
  await a.getByText(/passage changed in the shared draft/).waitFor();
  const open = pane(a).getByRole("link", { name: /Open saved comment/ });
  const link = new URL(await open.getAttribute("href"), origin);
  assert.equal(link.searchParams.get("version"), doc.versionId);
  assert.equal(link.searchParams.get("thread"), id);
  await snap(a, "changed");
  await synced(a);
  await synced(b);
  await click(a, "Publish version");
  await click(a, "Publish");
  await b.getByText("A newer version is available", { exact: true }).waitFor();
  const latest = await owner.get("/files/" + doc.id);
  const read = async (v) => Buffer.from(await (await owner.request("/files/" + doc.id + "/content?v=" + v)).arrayBuffer());
  assert.deepEqual(await read(doc.versionId), bytes);
  assert.deepEqual(
    await read(latest.item.versionId),
    Buffer.from("\uFEFFRead first\r\nSurvey\r\n" + lines.join("\r\n").replace("trail = 4", "trail = 5")),
  );
  await a.close();
  a = await create("owner", 1366);
  await a.goto(link.href);
  await a
    .locator(".files-review-jump")
    .filter({ hasText: /older · Selected text/ })
    .waitFor();
  await a.locator("pre.files-text mark").filter({ hasText: "const trail = 4;" }).waitFor();
  await snap(a, "saved");
  await click(a, "Resolve");
  await a.getByRole("button", { name: /1 resolved/ }).waitFor();
  await owner.post("/shares/" + grant.id + "/revoke");
  await member.request("/files/" + doc.id, undefined, 404);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Joined late on phone, followed a selected saved line through shared editing, replied, detected replacement, preserved exact BOM and line endings, reopened and resolved.",
  );
} catch (e) {
  console.error((await a.locator("body").innerText()).slice(-620), (await b.locator("body").innerText()).slice(-460), errors);
  await snap(a, "failed");
  await snap(b, "failed-phone");
  throw e;
} finally {
  await browser.close();
}
