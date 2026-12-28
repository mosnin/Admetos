// Registered app and Files run in separate HTTPS origins in Chromium.
// The test browser forwards only to the isolated loopback workers.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { as, origin as server } from "./local-client.mjs";
const site = "https://notes.example.test",
  files = "https://files.example.test";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1260, height: 940 }, reducedMotion: "reduce" });
ctx.setDefaultTimeout(12000);
const errors = [],
  responses = [],
  outside = [];
const name = "Notebook " + randomUUID().slice(0, 6) + ".txt";
const directory = "From Notes " + randomUUID().slice(0, 6);
const text = "Private material " + randomUUID();
const me = as("owner"),
  member = as("member");
const sdk = await readFile(new URL("../../packages/sdk/dist/files.js", import.meta.url), "utf8");
ctx.on("page", (page) => page.on("pageerror", (e) => errors.push(e.message)));
await ctx.route("**/*", async (route) => {
  const request = route.request(),
    url = new URL(request.url());
  if (url.origin === site) {
    if (url.pathname === "/sdk.js") return route.fulfill({ contentType: "text/javascript", body: sdk });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><button>Start</button><output></output><script type="module">
  import {createInFiles,shareInFiles} from '/sdk.js';
  const shared={app:'notes',person:'usr_robin',workspace:'org_studio',webOrigin:'${files}'};
  window.messages=[];
  window.addEventListener('message',e=>messages.push(e.data));
  document.querySelector('button').onclick=async()=>{
   const {mode,id,name,content}=window.params;
   const output=document.querySelector('output'); output.textContent='';
   const answer=mode==='share'?await shareInFiles({...shared,fileId:id,recipients:[{userId:'usr_lena',role:'editor'}]}):
    await createInFiles({...shared,action:mode==='bad'?'unregistered':'note',file:new File([content],name,{type:'text/plain'})});
   output.textContent=JSON.stringify(answer);
  };
 </script>`,
    });
  }
  if (url.origin !== files) {
    outside.push(url.origin);
    return route.abort();
  }
  if (url.pathname === "/files") {
    assert.equal(url.searchParams.has("person"), false);
    for (const privateWord of ["usr_lena", "usr_robin", name, text, "fil_"])
      assert.equal(decodeURIComponent(url.search).includes(privateWord), false);
  }
  const headers = { ...request.headers(), "accept-encoding": "identity" };
  delete headers.host;
  if (headers.origin === files) headers.origin = server;
  const response = await ctx.request.fetch(server + url.pathname + url.search, {
    method: request.method(),
    headers,
    data: request.postDataBuffer() ?? undefined,
    maxRedirects: 0,
  });
  if (url.pathname.endsWith("/actions")) responses.push([request.postDataJSON()?.op, response.status()]);
  await route.fulfill({ response });
  await response.dispose();
});
let active;
const host = await ctx.newPage(),
  btn = (page, name) => page.getByRole("button", { name, exact: true });
async function start(mode, id) {
  await host.evaluate(
    (params) => {
      window.params = params;
    },
    { mode, id, name, content: text },
  );
  const popup = host.waitForEvent("popup");
  await btn(host, "Start").click();
  active = await popup;
  return active;
}
async function result() {
  await host.waitForFunction(() => document.querySelector("output").textContent.length > 0);
  return JSON.parse(await host.locator("output").textContent());
}
async function snap(page, step) {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/product-" + step + ".png" });
}
try {
  await host.goto(site);
  const unknown = await start("bad");
  await unknown.getByText("Request unavailable", { exact: true }).waitFor();
  assert.equal((await host.evaluate(() => messages)).length, 0);
  await unknown.close();
  assert.equal(await result(), null);
  const canceled = await start("create");
  await canceled.getByLabel("File name", { exact: true }).waitFor();
  await btn(canceled, "Cancel").click();
  assert.equal(await result(), null);
  const page = await start("create");
  assert.equal(await page.getByLabel("File name", { exact: true }).inputValue(), name);
  await btn(page, "New folder").click();
  await page.getByLabel("New folder name", { exact: true }).fill(directory);
  await btn(page, "Create").click();
  await page.getByText(directory, { exact: true }).first().waitFor();
  await btn(page, "Review save").click();
  await page.getByText("Only you can open this copy.", { exact: true }).waitFor();
  await snap(page, "save");
  await btn(page, "Save to Files").click();
  const file = await result();
  assert.equal(file.name, name);
  assert.deepEqual(Object.keys(file).sort(), ["bytes", "id", "mediaType", "name", "tracking", "urn", "versionId", "workspace"]);
  assert.equal(file.workspace, "org_studio");
  const path = "/files/" + file.id + "/content?v=" + file.versionId;
  assert.equal(await (await me.request(path)).text(), text);
  await member.request(path, undefined, 404);
  const share = await start("share", file.id);
  await share.setViewportSize({ width: 390, height: 844 });
  await share.getByLabel("Role for Lena").selectOption("commenter");
  await btn(share, "Review access").click();
  await share.getByText("No access → Commenter", { exact: true }).waitFor();
  await snap(share, "mobile");
  assert.ok(await share.locator(".product-review").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await member.request(path, undefined, 404);
  await btn(share, "Grant access").click();
  assert.equal(await result(), "granted");
  assert.equal(await (await member.request(path)).text(), text);
  const again = await start("share", file.id);
  await again.getByLabel("Role for Lena").selectOption("viewer");
  await btn(again, "Review access").click();
  await again.getByText("Keep commenter", { exact: true }).waitFor();
  await snap(again, "unchanged");
  await btn(again, "Return unchanged").click();
  assert.equal(await result(), "unchanged");
  const cancel = await start("share", file.id);
  await cancel.getByLabel("Role for Lena").waitFor();
  await btn(cancel, "Cancel").click();
  assert.equal(await result(), "canceled");
  const messages = JSON.stringify(await host.evaluate(() => messages));
  for (const word of ["usr_lena", "usr_robin", "editor", "commenter", "proof", "installation", "fld_", text])
    assert.equal(messages.includes(word), false, word);
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
  console.log(
    "Two-origin SDK create and share, registered actions, audience, cancellation, no implicit access, preserving an existing role, minimal receipt and mobile dialog passed",
  );
} catch (e) {
  console.error(errors, responses.slice(-10));
  if (active && !active.isClosed()) {
    console.error((await active.locator("body").innerText()).slice(-780));
    await snap(active, "error");
  }
  throw e;
} finally {
  await browser.close();
}
