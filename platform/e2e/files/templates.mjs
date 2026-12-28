// A registered form and excerpt editor are separate HTTPS test pages.
// Keep product-specific code out of the Files origin and worker.
import { media } from "./fixtures.mjs";
import { filesClient } from "../../packages/sdk/dist/files.js";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { origin as server, as, upload } from "./local-client.mjs";
const site = "https://notes.example.test",
  files = "https://files.example.test";
const tag = randomUUID().slice(0, 6),
  owner = as("owner"),
  member = as("member");
const folder = await owner.post("/folders", { space: "private", name: "Showcase " + tag });
const source = await upload("Original " + tag + ".txt", Buffer.from("Full report for the editing project"), {
  space: "private",
  folder: folder.id,
});
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const ctx = await browser.newContext({
  viewport: { width: 1324, height: 960 },
  reducedMotion: "reduce",
  extraHTTPHeaders: { "x-test-viewer": "notes" },
});
ctx.setDefaultTimeout(14500);
const sdk = await readFile(new URL("../../packages/sdk/dist/files.js", import.meta.url), "utf8");
const product = filesClient({
  apiOrigin: "https://store.example.test",
  accessToken: async () => "loopback-notes",
  fetch: async (input, options) => {
    const u = new URL(input);
    return fetch(server + u.pathname + u.search, options);
  },
});
const errors = [],
  commands = [],
  external = [];
ctx.on("page", (p) => p.on("pageerror", (e) => errors.push(e.message)));
await ctx.route("**/*", async (route) => {
  const req = route.request(),
    url = new URL(req.url());
  if (url.origin === site) {
    external.push(req.url());
    if (url.pathname === "/sdk.js") return route.fulfill({ contentType: "text/javascript", body: sdk });
    if (url.pathname.startsWith("/responses/")) return route.fulfill({ contentType: "text/html", body: "<h1>Private response page</h1>" });
    if (url.pathname === "/selection") {
      const grant = req.headers()["x-file-selection"];
      const result = await product.selection(grant);
      assert.equal(result.file.tracking, "keep");
      assert.equal(result.viewerAction, "trim");
      const media = await product.read(result.file);
      return route.fulfill({
        body: Buffer.from(await media.arrayBuffer()),
        contentType: result.file.mediaType,
        headers: { "x-version": result.file.versionId },
      });
    }
    if (url.pathname === "/clip")
      return route.fulfill({
        contentType: "text/html",
        body: `<!DOCTYPE html>
    <video muted playsinline></video><button disabled>Return a file</button><output></output>
    <script type="module">
      import {takeFileAction,createInFiles} from "/sdk.js";
      const grant=takeFileAction();
      const response=await fetch("/selection",{headers:{"x-file-selection":grant}});
      const version=response.headers.get("x-version");
      const v=document.querySelector("video");
      v.src=URL.createObjectURL(await response.blob());
      const canvas=document.createElement("canvas");
      canvas.width=320;canvas.height=180;
      const stream=canvas.captureStream(12);
      const recorder=new MediaRecorder(stream,{mimeType:"video/webm;codecs=vp8"});
      const frames=[];
      recorder.ondataavailable=ev=>frames.push(ev.data);
      const done=new Promise(resolve=>recorder.onstop=resolve);
      await v.play();
      if(v.videoWidth!==640)throw Error("Wrong source");
      recorder.start();
      for(let frame=0;frame<7;frame++){
        canvas.getContext("2d").drawImage(v,0,0,320,180);
        await new Promise(resolve=>setTimeout(resolve,85));
      }
      v.pause();recorder.stop();await done;
      for(const track of stream.getTracks())track.stop();
      const button=document.querySelector("button");
      button.disabled=false;
      window.initial=grant;
      button.onclick=async()=>{
        const answer=await createInFiles({app:"notes",workspace:"org_studio",person:"usr_robin",webOrigin:"${files}",
          action:"clip",material:{kind:"derivative",grant,version},
          file:new File(frames,"Short clip ${tag}.webm",{type:"video/webm"})});
        document.querySelector("output").textContent=JSON.stringify(answer);
      };
    </script>`,
      });
    return route.fulfill({
      contentType: "text/html",
      body: `<!DOCTYPE html><button disabled>Return a file</button><output></output>
 <script type="module">
 import {takeFileTemplate,takeFileAction,createInFiles} from "/sdk.js";
 const template=takeFileTemplate(),selection=takeFileAction();
 const button=document.querySelector("button");
 button.disabled=!(template||selection);
 const mode=template?"Survey":"Excerpt";
 const material=template?{kind:"template",ticket:template.ticket,responseId:"survey_${tag}"}:{kind:"derivative",grant:selection,version:"${source.versionId}"};
 window.initial=template||selection;
 button.onclick=async()=>{
 const answer=await createInFiles({app:"notes",workspace:"org_studio",person:"usr_robin",webOrigin:"${files}",
 action:template?.action??"note",material,
 file:new File([mode+" result"],mode+" ${tag}.txt",{type:"text/plain"})});
 document.querySelector("output").textContent=JSON.stringify(answer);
 };
 </script>`,
    });
  }
  if (url.origin !== files) return route.abort();
  const headers = { ...req.headers(), "accept-encoding": "identity" };
  delete headers.host;
  if (headers.origin === files) headers.origin = server;
  const response = await ctx.request.fetch(server + url.pathname + url.search, {
    method: req.method(),
    headers,
    data: req.postDataBuffer() ?? undefined,
    maxRedirects: 0,
  });
  if (url.pathname.endsWith("/actions")) commands.push([req.postDataJSON()?.op, response.status()]);
  await route.fulfill({ response });
  await response.dispose();
});
const btn = (p, name) => p.getByRole("button", { name, exact: true });
const page = await ctx.newPage();
const snap = async (p, tag) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/template-" + tag + ".png", animations: "disabled" });
};
let active = page;
async function template() {
  await btn(page, "New").click();
  await page.getByRole("menuitem", { name: "Templates and forms", exact: true }).click();
  await page.getByText("Team survey", { exact: true }).waitFor();
}
async function save(app, mode, base = source) {
  active = app;
  await app.waitForFunction(() => window.initial);
  assert.equal(new URL(app.url()).hash, "");
  assert.ok(await app.evaluate(() => window.opener === null));
  if (mode === "form") assert.deepEqual((await app.evaluate(() => Object.keys(initial))).sort(), ["action", "ticket"]);
  const [popup] = await Promise.all([app.waitForEvent("popup"), btn(app, "Return a file").click()]);
  active = popup;
  await popup.getByText(mode === "form" ? "Form responses" : "Save as a separate file", { exact: true }).waitFor();
  await popup.getByText(folder.name, { exact: true }).first().waitFor();
  if (mode === "form") await popup.setViewportSize({ width: 390, height: 850 });
  else await popup.getByText(base.name, { exact: true }).waitFor();
  await snap(popup, mode + "-review");
  await btn(popup, "Save to Files").click();
  await app.locator("output").filter({ hasText: /fil_/ }).waitFor();
  const receipt = JSON.parse(await app.locator("output").textContent());
  assert.equal((await owner.get("/files/" + receipt.id)).item.folder, folder.id);
  assert.ok(!JSON.stringify(receipt).includes(folder.id));
  await member.request("/files/" + receipt.id, undefined, 404);
  await app.close();
  active = page;
  await page.bringToFront();
  await page.goto(files + "/files?item=" + encodeURIComponent(receipt.urn));
  const details = btn(page, "Details");
  await details.waitFor();
  if ((await details.getAttribute("aria-pressed")) !== "true") await details.click();
  await page.getByText("Created with", { exact: true }).waitFor();
  return receipt;
}
try {
  const start = files + "/files?space=private&folder=" + folder.id;
  await page.goto(start);
  await template();
  await snap(page, "catalog");
  await page.getByText("Meeting notes", { exact: true }).click();
  await page.getByLabel("File name", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("File name", { exact: true }).inputValue(), "Meeting notes.md");
  assert.ok((await page.locator("textarea").first().inputValue()).includes("Decisions"));
  await page.goto(start);
  await template();
  await page.getByText("Team survey", { exact: true }).click();
  await btn(page, "Back").click();
  assert.deepEqual(external, []);
  await page.getByText("Team survey", { exact: true }).click();
  const [form] = await Promise.all([page.waitForEvent("popup"), btn(page, "Open in Notes").click()]);
  const result = await save(form, "form");
  const [responses] = await Promise.all([page.waitForEvent("popup"), page.getByRole("button", { name: /Open responses in Notes/ }).click()]);
  await responses.getByText("Private response page").waitFor();
  assert.equal(responses.url(), site + "/responses/survey_" + tag);
  await responses.close();
  await page.goto(files + "/files?item=" + encodeURIComponent(source.urn));
  await btn(page, "Open with").click();
  await page.getByRole("menuitem", { name: /Make an excerpt/ }).click();
  await page.getByText(/separate edited file/).waitFor();
  const [editor] = await Promise.all([page.waitForEvent("popup"), btn(page, "Allow and open").click()]);
  const saved = await save(editor, "excerpt");
  const original = page.getByRole("link", { name: new RegExp(source.name) });
  await original.waitFor();
  const href = new URL(await original.getAttribute("href"), files);
  assert.equal(href.searchParams.get("version"), source.versionId);
  assert.equal(href.searchParams.get("item"), source.urn);
  await snap(page, "provenance");
  assert.notEqual(saved.id, result.id);
  assert.notEqual(saved.id, source.id);
  assert.equal((await owner.get("/files/" + source.id)).version, 1);
  const fixture = await media(page);
  const video = await upload("Interview " + tag + ".webm", fixture["Motion.webm"], { space: "private", folder: folder.id });
  await page.goto(files + "/files?item=" + encodeURIComponent(video.urn));
  await btn(page, "Open with").click();
  await page.getByRole("menuitem", { name: /Trim clip/ }).click();
  const [tool] = await Promise.all([page.waitForEvent("popup"), btn(page, "Allow and open").click()]);
  active = tool;
  await tool.waitForFunction(() => window.initial);
  const grant = await tool.evaluate(() => window.initial);
  const clip = await save(tool, "clip", video);
  assert.equal(clip.mediaType, "video/webm");
  await page.waitForFunction(() => document.querySelector(".files-stage video")?.videoWidth === 320);
  const actual = await page.getByRole("link", { name: new RegExp(video.name) }).getAttribute("href");
  assert.equal(new URL(actual, files).searchParams.get("version"), video.versionId);
  await snap(page, "clip");
  assert.equal((await owner.get("/files/" + video.id)).version, 1);
  const chosen = await product.selection(grant);
  assert.deepEqual(Buffer.from(await (await product.read(chosen.file)).arrayBuffer()), fixture["Motion.webm"]);
  await owner.post("/actions", { op: "disconnect", id: grant });
  await assert.rejects(async () => product.read(chosen.file));
  assert.ok(!external.some((s) => s.includes("tpl_") || s.includes("usr_") || s.includes("fld_") || s.includes("fga_")));
  assert.deepEqual(errors, []);
  console.log(
    "Local template, installed form and creator link, text and video derivatives, exact source, SDK stream and revocation verified across HTTPS origins",
  );
} catch (e) {
  console.error(
    errors,
    commands.slice(-7),
    (
      await active
        .locator("body")
        .innerText()
        .catch(() => "")
    ).slice(-1200),
  );
  await snap(active, "failed").catch(() => {});
  throw e;
} finally {
  await browser.close();
}
