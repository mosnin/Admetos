import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import Database from "better-sqlite3";
import {pkcePair} from "@admetos/sdk";
import {ISSUER,follow,consent,person,setup,cheapPasswordHasher} from "./helpers.js";
import {openLibrary} from "../src/library.js";

function backing(){
 const sql=new Database(":memory:");
 sql.exec(readFileSync("scripts/poggle-library.sql","utf8"));
 const db={prepare(q:string){const st=sql.prepare(q);return {bind(...args:unknown[]){return {
  first:async(name?:string)=>{const row=st.get(...args) as Record<string,unknown>|undefined;return name?row?.[name]:row},
  all:async()=>({results:st.all(...args)}),
  run:async()=>({meta:st.run(...args)})
 }}}}} as unknown as D1Database;
 return {db,sql};
}
const redirect_uri="http://127.0.0.1/callback";
const resource=ISSUER+"/mcp";
describe("Poggle library",()=>{
 it("selects only the private owner and preserves all page and archive bytes",async()=>{
  const {db,sql}=backing();
  const env=await setup({library:db,poggle:async()=>null,passwordHasher:cheapPasswordHasher});
  const owner=await person(env,"owner@example.com");
  env.config.PLATFORM_OWNER_IDS=owner.id;
  const org=(env.sqlite.prepare("select organizationId id from member where userId=?").get(owner.id) as {id:string}).id;
  const actual=process.env.POGGLE_SNAPSHOT;
  const bytes=actual?readFileSync(actual+"/PoggleBuilds.zip"):Buffer.from("PK");
  const rev=createHash("sha256").update(bytes).digest("hex");
  const docs=actual?JSON.parse(readFileSync(actual+"/documents.json","utf8")):[{id:"start",space:"Admetos",title:"Start here",body:"Read carefully",version:1,updated:"today",parent:null,url:""},{id:"p",space:"Poggle",title:"Poggle",body:"<script>test</script>",version:1,updated:"today",parent:null,url:""}];
  const ins=sql.prepare("insert into poggle_pages values(?,?,?,?,?,?,?,?,?,?,?)");
  for(const p of docs)ins.run(org,owner.id,rev,p.id,p.space,p.title,p.body,p.version,p.updated,p.parent,p.url);
  for(let i=0;i<bytes.length;i+=90000)sql.prepare("insert into poggle_archives values(?,?,?,?,?)").run(org,owner.id,rev,i/90000,bytes.subarray(i,i+90000).toString("base64"));
  expect(await openLibrary(db,org,owner.id)).toBeNull();
  sql.prepare("insert into poggle_library values(?,?,?)").run(org,owner.id,rev);
  expect(await openLibrary(db,org,"other")).toBeNull();
  expect(await openLibrary(db,"other",owner.id)).toBeNull();
  const url="/dashboard/products/poggle?view=";
  const home=await owner.browser.fetch(url+"context");
  expect(home.status).toBe(200);
  expect(home.headers.get("cache-control")).toContain("no-store");
  expect(await home.text()).toContain(actual?"87 Spaces · 635 pages":"1 Spaces · 1 pages");
  const note=await (await owner.browser.fetch(url+"context&page="+docs[1].id)).text();
  expect(note).toContain(actual?docs[1].title:"&lt;script&gt;");
  expect((await owner.browser.fetch(url+"context&page=missing")).status).toBe(404);
  expect((await (await owner.browser.fetch(url+"context&space=Poggle")).text())).toContain("Poggle");
  const file=await owner.browser.fetch(url+"export");
  expect(createHash("sha256").update(Buffer.from(await file.arrayBuffer())).digest("hex")).toEqual(rev);
  const other=await person(env,"guest@example.com");
  expect((await other.browser.fetch(url+"context")).status).toBe(404);
  const call=(token:string,method:string,params:unknown={})=>env.app.request(resource,{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})});
  expect((await call("invalid","initialize")).status).toBe(401);
  expect((await env.app.request(resource,{headers:{origin:"https://unrelated.invalid"}})).status).toBe(403);
  expect((await env.app.request(ISSUER+"/.well-known/oauth-protected-resource/mcp")).status).toBe(200);
  async function grant(scope:string){
   const reg=await env.app.request(ISSUER+"/oauth2/register",{method:"POST",headers:{"content-type":"application/json","cf-connecting-ip":"203.0.113.8"},body:JSON.stringify({client_name:"Resume",redirect_uris:[redirect_uri]})});
   expect(reg.status).toBe(201);
   const client_id=(await reg.json() as {client_id:string}).client_id;
   const {verifier,challenge}=await pkcePair();
   const query=new URLSearchParams({response_type:"code",client_id,redirect_uri,scope,state:"s1",code_challenge:challenge,code_challenge_method:"S256",resource});
   const flow=await follow(owner.browser,ISSUER+"/oauth2/authorize?"+query);
   expect(new URL(flow.url).pathname).toBe("/consent");
   expect(await flow.res.text()).toContain("Read private Poggle");
   const code=new URL(await consent(owner.browser,flow.url)).searchParams.get("code")!;
   const token=await env.app.request(ISSUER+"/oauth2/token",{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"authorization_code",code,redirect_uri,code_verifier:verifier,client_id,resource}).toString()});
   expect(token.status).toBe(200);
   return (await token.json() as {access_token:string}).access_token;
  }
  const read=await grant("openid offline_access poggle:read");
  const init=await call(read,"initialize",{protocolVersion:"2025-06-18"});
  expect(init.status).toBe(200);
  expect(init.headers.get("cache-control")).toContain("no-store");
  expect(await (await call(read,"tools/list")).text()).not.toContain("poggle_checkpoint");
  const tool=async(token:string,name:string,args:unknown)=>await (await call(token,"tools/call",{name,arguments:args})).json() as any;
  expect((await tool(read,"poggle_spaces",{})).result.content[0].text).toContain("Poggle");
  expect((await tool(read,"poggle_read",{id:"start"})).result.content[0].text).toContain("Start here");
  expect((await tool(read,"poggle_search",{space:"Poggle"})).result.content[0].text).toContain("Poggle");
  const a={key:"resume_123",page:"start",title:"Resume",body:"Verified"};
  expect((await tool(read,"poggle_checkpoint",a)).error.code).toBe(-32602);
  const write=await grant("openid poggle:read poggle:checkpoint");
  for(const created of [true,false])expect(JSON.parse((await tool(write,"poggle_checkpoint",a)).result.content[0].text).created).toBe(created);
  expect((await tool(write,"poggle_checkpoint",{...a,body:"Changed"})).result.isError).toBe(true);
  expect(JSON.parse((await tool(read,"poggle_recent",{})).result.content[0].text)).toHaveLength(1);
  env.sqlite.exec("delete from oauthConsent");
  expect((await call(read,"tools/list")).status).toBe(401);
  sql.close();
 });
});
