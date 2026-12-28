// Browser smoke test for the real shell build and loopback Workers. The two
// HTTPS origins are virtual inside the browser. No requests leave loopback.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";

import { as,upload,origin as server } from "./local-client.mjs";
const app = "https://notes.example.test";
const files = "https://files.example.test";
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
  headless: true,
});
const ctx = await browser.newContext({ viewport: { width: 1330, height: 900 }, reducedMotion: "reduce" });
ctx.setDefaultTimeout(10000);
const sdk = await readFile(new URL("../../packages/sdk/dist/files.js", import.meta.url), "utf8");
const errors = [];
ctx.on("page", (page) => page.on("pageerror", (e) => errors.push(e.message)));
const run = randomUUID().slice(0, 8);
const title = "Field notes " + run + ".md";
const folder = "Feedback " + run;
const csv = "Forecast " + run + ".csv";
const btn = (scope, name) => scope.getByRole("button", { name, exact: true });
const item = (scope, name) => scope.getByRole("menuitem", { name, exact: true });
const input = (scope, label) => scope.getByLabel(label, { exact: true });
const browserPage = async (page, path = "/files") => {
  await page.goto(server + path, { waitUntil: "domcontentloaded" });
  await page.locator(".files-browser").waitFor();
};

const routePicker = async (route) => {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin === app) {
    if (url.pathname === "/sdk.js") return route.fulfill({ contentType: "text/javascript", body: sdk });
    return route.fulfill({
      contentType: "text/html",
      body:
        '<!doctype html><button>Choose file</button><output></output><script type="module">' +
        'import { pickFile,pickFiles,pickFolder } from "/sdk.js"; const query=new URLSearchParams(location.search);' +
        'document.querySelector("button").onclick=async()=>{document.querySelector("output").textContent=JSON.stringify(' +
        'await ({one:pickFile,many:pickFiles,folder:pickFolder})[query.get("kind")](JSON.parse(query.get("options"))));};</script>',
    });
  }
  if(url.origin==="https://candor.sh"&&url.pathname==="/app/evidence/from-files")return route.fulfill({contentType:"text/plain",body:"Evidence form"});
  if (url.origin !== files) return route.abort();
  const headers = { ...request.headers(), "accept-encoding": "identity" };
  if (headers.origin === files) headers.origin = server;
  delete headers.host;
  const response = await ctx.request.fetch(server + url.pathname + url.search, {
    method: request.method(),
    headers,
    data: request.postDataBuffer() ?? undefined,
    maxRedirects: 0,
  });
  await route.fulfill({ response });
  await response.dispose();
};


async function snapshot(page,name){
 if(process.env.FILES_CAPTURE_DIR)await page.screenshot({path:process.env.FILES_CAPTURE_DIR+"/"+name+".png"});
}
try{
 const owner=as("owner");
 const place=await owner.post("/folders",{space:"workspace",parent:null,name:folder});
 const payload=Buffer.from("# Field research");
 const one=await upload(title,payload,{folder:place.id});
 const two=await upload(csv,Buffer.from("A,B\n1,2"),{folder:place.id});
 const three=await upload("Private.pdf",Buffer.from("%PDF-1.4 % sample"),{folder:place.id});
 await ctx.route("https://**/*",routePicker);
 const opener=await ctx.newPage();
 const open=async(kind,options)=>{
  const input={app:"notes",workspace:"org_studio",webOrigin:files,...options};
  await opener.goto(app+"/?"+new URLSearchParams({kind,options:JSON.stringify(input)}));
  const ready=opener.waitForEvent("popup");await btn(opener,"Choose file").click();
  const popup=await ready;
  await popup.locator(".files-browser").waitFor();await popup.getByText(/for Notes/).first().waitFor();
  return popup;
 };
 const result=async()=>{
  await opener.waitForFunction(()=>document.querySelector("output").textContent!=="");
  return JSON.parse(await opener.locator("output").textContent());
 };
 const none=async()=>assert.equal(await opener.locator("output").textContent(),"");
 const multi=await open("many",{initialFolder:place.id,rules:{maxFiles:3,accept:[".md",".csv"],maxTotalBytes:50}});
 await input(multi,"Select "+title).check();
 await input(multi,"Select "+csv).check();
 await input(multi,"Select Private.pdf").check();
 await btn(multi,"Choose 3 files").click();
 await multi.getByText(/don’t match/).waitFor();
 assert.equal(await multi.getByRole("dialog").getByText("Private.pdf").count(),0);
 await none();
 await multi.getByLabel("Follow latest").first().check();
 await snapshot(multi,"multi-picker");
 await btn(multi,"Use files").click();
 const selected=await result();
 assert.equal(selected.files.length,2);
 assert.deepEqual(selected.files.map(f=>f.tracking).sort(),["keep","latest"]);
 assert.equal(selected.failed.length,0);
 const single=await open("one",{mode:"grant",selected:[one.id]});
 await btn(single,"Review suggestions").click();
 await single.getByRole("combobox",{name:"Access",exact:true}).selectOption("edit");
 await single.getByRole("combobox",{name:"Expires",exact:true}).selectOption("1");
 await none();
 await snapshot(single,"app-grant");
 await btn(single,"Allow access").click();
 const answer=await result();
 assert.equal(answer.id,one.id);
 assert.equal(answer.grant.action,"edit");
 assert.equal(answer.tracking,"latest");
 const grants=await owner.post("/actions",{op:"apps"});
 assert.equal(grants.filter(g=>g.file.id===one.id).length,1);
 assert.equal(grants.filter(g=>g.file.id===two.id||g.file.id===three.id).length,0);
 const destination=await open("folder",{rules:{writable:true},query:folder});
 await input(destination,"Select "+folder).check();
 await btn(destination,"Choose folder").click();
 await none();await btn(destination,"Use folder").click();
 const ref=await result();
 assert.equal(ref.id,place.id);assert.equal(ref.writable,true);
 const page=await ctx.newPage();await browserPage(page);
 await btn(page,"Files settings").click();
 await item(page,"Connected apps").click();
 const entry=page.locator(".files-picker-review section").filter({hasText:title});
 await btn(entry,"Stop access").click();await snapshot(page,"app-revoke");
 await btn(entry,"Revoke access").click();
 await entry.waitFor({state:"detached"});
 assert.equal((await owner.post("/actions",{op:"apps"})).filter(g=>g.file.id===one.id).length,0);
 const candor=await ctx.newPage(), state=randomUUID();
 await candor.goto(files+"/files?"+new URLSearchParams({workspace:"org_studio",pick:"copy",app:"candor",origin:"https://candor.sh",request:state,handoff:"candor-evidence",folder:place.id}));
 await candor.getByText("Choose a file for Candor").waitFor();
 await input(candor,"Select "+title).check();
 await btn(candor,"Choose file").click();
 await btn(candor,"Send copy").click();
 await candor.waitForURL("https://candor.sh/app/evidence/from-files?*");
 const receipt=new URL(candor.url()).searchParams;
 assert.equal(receipt.get("state"),state);
 assert.notEqual(receipt.get("id"),one.id);
 const independent=await owner.get("/files/"+receipt.get("id"));
 assert.equal(independent.item.app,"candor");
 assert.equal(receipt.get("version"),independent.item.versionId);
 assert.deepEqual(errors,[]);
 console.log("Multi-select, file type filters, pin/latest, direct grant, verified writable folder and revocation passed");
}catch(e){
 console.error(e);
 const last=ctx.pages().at(-1);
 if(last&&!last.isClosed()){
   console.error((await last.locator("body").innerText()).slice(-860));await snapshot(last,"picker-failure");
 }
 if(errors.length)console.error(errors.slice(-3));
 process.exitCode=1;
}finally{await browser.close()}
