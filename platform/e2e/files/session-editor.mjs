// Installed-product integration test only. The editor is on an ephemeral
// .test loopback TLS host and has no access to the public internet.
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { createRequire } from "node:module";
import { documents, media } from "./fixtures.mjs";
import { readFile } from "node:fs/promises";
import { filesClient, FilesError } from "../../packages/sdk/dist/files.js";
import { localBrowser, signIn } from "./session-browser.mjs";
import { start, WEB, STORE } from "./session-runtime.mjs";
import { sdk } from "./browser-sdk.mjs";
import manifest from "./test-editor.json" with { type: "json" };

const site = manifest.homepage;
const pageModule = await readFile(new URL("./session-editor-page.mjs", import.meta.url), "utf8");
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const shell =
  '<!doctype html><html lang="en"><meta charset="utf-8"><title>Notebook test</title><h1>Notebook</h1><output role="status"></output><p id="digest"></p><textarea aria-label="Note" hidden></textarea><button id="save" hidden>Save to Files</button><button id="return">Return to Files</button><script type="module" src="/editor.js"></script></html>';
const common = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
};
function send(status, body = "", type = "application/json") {
  return {
    status,
    headers: Object.entries({ ...common, "content-type": type }),
    cookies: [],
    body: Buffer.from(typeof body === "string" ? body : JSON.stringify(body)),
  };
}
function receiver(client, workspace) {
  const sessions = new Map(),
    drafts = new Map(),
    opened = [];
  // The product's own authenticated session is represented by a random
  // server-side fixture handle attached to the corresponding signed-in
  // browser. No person, workspace, access mode or URL comes from the page.
  async function identify(page, who) {
    const key = randomUUID();
    sessions.set(key, who);
    await page
      .context()
      .addCookies([{ name: "__Host-editor", value: key, secure: true, httpOnly: true, sameSite: "Lax", url: site + "/" }]);
  }
  async function serve({ path, method, headers, body }) {
    assert(!path.includes("fga_"));
    assert.equal(headers.get("authorization"), null);
    assert(!headers.get("referer")?.includes("fga_"));
    if (method === "GET") {
      const module = sdk(path);
      if (module) return send(200, module.body, module.contentType);
      if (path === "/editor.js") return send(200, pageModule, "text/javascript");
      if (["/revise", "/review"].includes(path)) return send(200, shell, "text/html; charset=utf-8");
      return send(404);
    }
    const subject = sessions.get(/(?:^|; )__Host-editor=([^;]+)/.exec(headers.get("cookie") ?? "")?.[1]);
    if (method !== "POST" || headers.get("origin") !== site || !subject) return send(403);
    const input = JSON.parse(body);
    try {
      if (path === "/revise/save") {
        const draft = drafts.get(input.session);
        if (!draft || draft.approval.person !== subject || typeof input.text !== "string") return send(404);
        await client.openAction(draft.grant, draft.approval);
        const file = await client.upload({
          replace: draft.file,
          name: draft.file.name,
          data: new Blob([input.text], { type: "text/plain" }),
        });
        draft.file = { ...draft.file, versionId: file.versionId };
        return send(200, { saved: true });
      }
      const tool = manifest.fileActions.run.find((t) => t.url + "/open" === site + path);
      if (!tool || typeof input.grant !== "string") return send(404);
      assert.deepEqual(Object.keys(input), ["grant"]);
      const approval = { person: subject, workspace, action: tool.id, url: tool.url, access: tool.access };
      const selected = await client.openAction(input.grant, approval);
      const original = await client.read({ ...selected.file, tracking: "keep" });
      const content = Buffer.from(await original.arrayBuffer());
      const session = randomUUID();
      opened.push({ grant: input.grant, file: selected.file, approval, hash: digest(content) });
      if (tool.access === "edit") {
        drafts.set(session, { file: selected.file, grant: input.grant, approval });
        return send(200, { session, name: selected.file.name, body: content.toString() });
      }
      return send(200, { session, name: selected.file.name, digest: digest(content) });
    } catch (e) {
      if (e instanceof FilesError) return send(e.status);
      throw e;
    }
  }
  return { serve, identify, opened };
}
const button = (p, name) => p.getByRole("button", { name, exact: true });
let scans = 0;
async function accessible(el) {
  const checks = await el.evaluate(async (root) => {
    await document.fonts.ready;
    const scan = await window.axe.run(root, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      resultTypes: ["violations"],
    });
    return {
      fits: root.scrollWidth <= root.clientWidth + 1,
      issues: scan.violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
    };
  });
  assert.deepEqual(checks, { fits: true, issues: [] });
  scans++;
}
const menu = (p, name) => p.getByRole("menuitem", { name, exact: true });
async function capture(p, name) {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/installed-" + name + ".png", animations: "disabled" });
}
async function choose(p, tool) {
  const info = manifest.fileActions.run.find((t) => t.id === tool);
  await button(p, "Open with").click();
  await menu(p, info.label + " · " + manifest.id).click();
  return p.getByRole("dialog", { name: info.label, exact: true });
}
async function launch(page, tool, reuse = false) {
  const dialog = await choose(page, tool);
  const approve = button(dialog, reuse ? "Open with existing access" : "Allow and open");
  await approve.waitFor();
  if (tool === "revise") {
    await accessible(dialog);
    assert.equal(await dialog.getByLabel("Allow access for").count(), reuse ? 0 : 1);
    await capture(page, reuse ? "reuse" : "consent");
  }
  const next = page.context().waitForEvent("page");
  await approve.click();
  const recipient = await next;
  recipient.setDefaultTimeout(20000);
  await recipient.getByText("Selected version opened", { exact: true }).waitFor();
  assert.equal(recipient.url(), site + "/" + tool);
  assert(await recipient.evaluate(() => window.opener === null));
  return recipient;
}
async function back(p, other) {
  // The button synchronously closes its own tab. Chromium may send the
  // close event before Playwright acknowledges that last pointer-up.
  const buttonToClose = button(other, "Return to Files");
  await buttonToClose.waitFor();
  await Promise.all([
    other.waitForEvent("close"),
    buttonToClose.click().catch((error) => {
      if (p.isClosed() || !other.isClosed() || !error.message.includes("Target page, context or browser has been closed")) throw error;
    }),
  ]);
  await p.bringToFront();
}
async function upload(p, name, body, mimeType = "text/plain") {
  const complete = p.waitForResponse((r) => r.url().startsWith(WEB + "/api/drive/uploads/") && r.url().endsWith("/complete"));
  await p.getByLabel("Upload files", { exact: true }).setInputFiles({ name, mimeType, buffer: Buffer.from(body) });
  const r = await complete;
  assert.equal(r.ok(), true);
  const file = await r.json();
  await button(p, name).waitFor();
  await button(p.getByRole("complementary", { name: "Uploads" }), "Dismiss").click();
  return file;
}
async function test() {
  const state = await start({ withEditor: true });
  let local;
  try {
    const { studio, owner, member, editor } = state.people;
    const api = await state.runtime.getWorker("fixtures");
    const token = await api.productAccess(studio.id, owner.id, editor, true);
    assert.equal(typeof token, "string");
    const drive = await state.runtime.getWorker("drive");
    const client = filesClient({
      accessToken: async () => token,
      fetch: async (url, init) => {
        assert.equal(new URL(url).origin, STORE);
        return drive.fetch(url, init);
      },
    });
    const editorServer = receiver(client, studio.id);
    local = await localBrowser(state, editorServer.serve);
    const page = await signIn(local, state, owner);
    await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
    await page.reload();
    const other = await signIn(local, state, member);
    await editorServer.identify(page, owner.id);
    await editorServer.identify(other, member.id);
    await button(page, "Only me").click();
    await button(page, "New").click();
    await menu(page, "New folder").click();
    const input = page.getByLabel("Name", { exact: true });
    await input.fill("Copy desk");
    await input.press("Enter");
    await button(page, "Copy desk").click();
    await page.getByText("This folder is empty").waitFor();
    const folder = page.url();
    const name = "Visitor guide.txt",
      body = "The exhibition opens in October.";
    const original = await upload(page, name, body);
    await button(page, name).click();
    const reader = page.locator(".files-viewer");
    await reader.getByText(body, { exact: true }).waitFor();
    const before = page.url();
    await assert.rejects(client.read(original.id), { status: 404 });
    const permission = await choose(page, "revise");
    await button(permission, "Cancel").click();
    assert.equal(editorServer.opened.length, 0);
    const notebook = await launch(page, "revise");
    const [draft] = editorServer.opened;
    assert.equal(draft.file.id, original.id);
    assert.equal(draft.hash, digest(body));
    console.log("Exact registered receiver opened with the installed app credential and selected private version.");
    const failed = other;
    await failed.goto(site + "/revise#admetosFile=" + draft.grant);
    await failed.getByText("Access unavailable", { exact: true }).waitFor();
    assert.equal(await failed.locator("textarea").inputValue(), "");
    assert.equal(failed.url(), site + "/revise");
    assert.equal(editorServer.opened.length, 1);
    await failed.close();
    const change = "The exhibition opens on 4 October.";
    const field = notebook.getByLabel("Note");
    assert.equal(await field.inputValue(), body);
    await field.fill(change);
    await button(notebook, "Save to Files").click();
    await notebook.getByText("New version saved", { exact: true }).waitFor();
    await back(page, notebook);
    assert.equal(page.url(), before);
    await reader.getByText(change, { exact: true }).waitFor();
    const notice = page.getByRole("region", { name: "Opened in a connected app" });
    await notice.getByText(/Version 2 is now open/).waitFor();
    await accessible(notice);
    await capture(page, "return");
    await button(notice, "View version 1").click();
    await reader.getByText(body, { exact: true }).waitFor();
    await button(page, "Back to current").click();
    await reader.getByText(change, { exact: true }).waitFor();
    const current = await client.openAction(draft.grant, draft.approval);
    assert.notEqual(current.file.versionId, original.versionId);
    assert.equal(current.file.id, original.id);
    console.log("Second account denied. The original file reopened at its new revision after returning from Notebook.");
    const second = await launch(page, "revise", true);
    assert.equal(editorServer.opened.at(-1).grant, draft.grant);
    assert.equal(editorServer.opened.at(-1).file.grant.expiresAt, draft.file.grant.expiresAt);
    await second.getByLabel("Note").fill("This edit must stay local.");
    const updated = "Use both galleries.";
    await client.upload({ replace: current.file, name, data: new Blob([updated], { type: "text/plain" }) });
    await button(second, "Save to Files").click();
    await second.getByText("Review the new version in Files", { exact: true }).waitFor();
    assert.equal(await second.getByLabel("Note").inputValue(), "This edit must stay local.");
    await back(page, second);
    await reader.getByText(updated, { exact: true }).waitFor();
    const review = await launch(page, "review");
    await review.getByText(digest(updated), { exact: true }).waitFor();
    assert.equal(await button(review, "Save to Files").isVisible(), false);
    const latest = await client.openAction(draft.grant, draft.approval);
    const readOnlyVersion = editorServer.opened.at(-1).file;
    assert.equal(latest.file.versionId, readOnlyVersion.versionId);
    const lastText = "Open through November.";
    const newer = await client.upload({ replace: latest.file, name, data: new Blob([lastText], { type: "text/plain" }) });
    await back(page, review);
    await reader.getByText(lastText, { exact: true }).waitFor();
    const read = editorServer.opened.at(-1);
    await notice.getByText(/Read only until/).waitFor();
    await page.setViewportSize({ width: 354, height: 723 });
    await button(notice, "Stop this access").click();
    const end = page.getByRole("dialog", { name: "Stop this app connection?" });
    await accessible(end);
    await button(end, "Cancel").click();
    assert.equal((await client.openAction(read.grant, read.approval)).file.id, original.id);
    assert.equal((await client.openAction(read.grant, read.approval)).file.versionId, readOnlyVersion.versionId);
    assert.equal((await client.openAction(draft.grant, draft.approval)).file.versionId, newer.versionId);
    await accessible(notice);
    await capture(page, "phone");
    await button(notice, "Stop this access").click();
    await button(end, "Revoke access").click();
    await notice.getByText(/Access stopped/).waitFor();
    await assert.rejects(client.openAction(read.grant, read.approval), { status: 404 });
    assert.equal((await client.openAction(draft.grant, draft.approval)).file.id, original.id);
    await page.setViewportSize({ width: 1440, height: 965 });
    console.log("Review reused the same editor deadline. Prior version and scoped revocation from a narrow preview passed.");
    await button(page, "Close preview").click();
    assert.equal(page.url(), folder);
    await button(page, name).waitFor();
    const data = { ...(await documents()), ...(await media(page)) };
    const office = "application/vnd.openxmlformats-officedocument.";
    const formats = {
      "Project.pdf": "application/pdf",
      "Guide.md": "text/markdown",
      "Search.ts": "text/typescript",
      "Data.tsv": "text/tab-separated-values",
      "Archive.zip": "application/zip",
      "Brief.docx": office + "wordprocessingml.document",
      "Slides.pptx": office + "presentationml.presentation",
      "Forecast.xlsx": office + "spreadsheetml.sheet",
      "Open document.odt": "application/vnd.oasis.opendocument.text",
      "Sunset.png": "image/png",
      "Motion.webm": "video/webm",
      "Sound check.wav": "audio/wav",
    };
    for (const [title, format] of Object.entries(formats)) {
      const bytes = data[title];
      const selected = await upload(page, title, bytes, format);
      await button(page, title).click();
      const opened = await launch(page, "review");
      await opened.getByText(digest(bytes), { exact: true }).waitFor();
      const last = editorServer.opened.at(-1);
      assert.equal(last.file.id, selected.id);
      assert.equal(last.file.versionId, selected.versionId);
      assert.equal(last.hash, digest(bytes));
      await back(page, opened);
      await button(page, "Close preview").click();
      assert.equal(page.url(), folder);
      console.log("Correct handoff and folder return for", title);
    }
    assert.equal(scans, 5);
    console.log("Accessibility and width checks passed for", scans, "states.");
    assert(await api.productAccess(studio.id, owner.id, null, true));
    await assert.rejects(client.openAction(draft.grant, draft.approval), { status: 401 });
    assert.deepEqual(local.errors, []);
    console.log("Read only review, stale save refusal, exact folder return and disconnect passed.");
  } finally {
    await local?.close();
    await state.close();
  }
}
await test();
