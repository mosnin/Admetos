import { describe, it, expect, vi } from "vitest";
import { Browser, ISSUER, lastCode, location, setup, cheapPasswordHasher, type Env } from "./helpers.js";
import { orbitTicket, validOrbit } from "../src/orbit-steps.js";
import { cookieValues } from "../src/app.js";

const opts = {companyHome:true,passwordHasher:cheapPasswordHasher};
const steps = "/welcome/steps";
const finish = {op:"finish",agent:{name:"Piper",orb:7}};
const post = (b:Browser,data:unknown,origin=ISSUER) => b.fetch(steps,{
  method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(data)
});
async function signup(env:Env, next="/dashboard", name="Ada Lovelace") {
  const b = new Browser(env);
  const email = "orbit@example.com";
  await b.post("/login",{email,next});
  const verified = await b.post("/login/code",{email,next,code:lastCode(env,email)});
  const welcome = await b.fetch(location(verified));
  const save = await b.post("/welcome",{next,name,orbit:"1"});
  return {b,welcome,save};
}

describe("Orbit · a new account entering its own workspace",()=>{
  it("uses the native name action, bypasses unavailable services and persists the chosen agent in the dashboard",async()=>{
    const env = await setup(opts);
    const {b,welcome,save} = await signup(env);
    const html = await welcome.text();
    expect(welcome.headers.get("referrer-policy")).not.toBe("no-referrer");
    expect(html).toContain('class="arrival-mark"');
    expect(html).toContain('action="/welcome"');
    expect(html).not.toMatch(/composio|powered by|sampleMail|preston|simulation|ac-top/i);
    expect(location(save)).toBe(ISSUER+steps);
    const page = await b.fetch(steps);
    expect(page.headers.get("cache-control")).toContain("no-store");
    expect(await page.text()).toContain('data-name="Ada Lovelace" data-tools="no"');
    expect(await (await post(b,{op:"list"})).json()).toEqual({catalog:[],accounts:[]});
    expect(await (await post(b,finish)).json()).toMatchObject({done:true,agent:finish.agent});
    expect((await post(b,finish)).status).toBe(401);
    expect(location(await b.fetch(steps))).toBe(ISSUER+"/dashboard");
    expect(await (await b.fetch("/company/state")).json()).toMatchObject({
      agents:[{name:"Piper",color:"glacier"}],installations:[],workspace:{personal:true}
    });
    expect(location(await b.fetch("/welcome?next=%2Fdashboard"))).toBe(ISSUER+"/dashboard");
    expect(env.sqlite.prepare("select count(*) as n from agentPrincipal").get()).toEqual({n:1});
  });
  it("keeps agent creation optional, escapes names, supports long names and creates no access grants",async()=>{
    const env=await setup(opts);
    const {b}=await signup(env,"/dashboard",'Alex <img src=x onerror="alert(1)"> '+ "a".repeat(55));
    const html=await (await b.fetch(steps)).text();
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img");
    expect(await (await post(b,{op:"finish",agent:null})).json()).toEqual({done:true,agent:null});
    expect(await (await b.fetch("/company/state")).json()).toMatchObject({agents:[],installations:[]});
  });
  it("offers a deferred agent from the personal dashboard only after a skip",async()=>{
    const env=await setup(opts);
    const {b}=await signup(env);
    expect(location(await b.post("/welcome/agent",{}))).toBe(ISSUER+"/dashboard");
    expect((await post(b,{op:"finish",agent:null})).status).toBe(200);
    expect(await (await b.fetch("/company/state")).json()).toMatchObject({finishFirstAgent:true});
    expect((await b.fetch("/welcome/agent",{method:"POST"})).status).toBe(403);
    expect(location(await b.post("/welcome/agent",{}))).toBe(ISSUER+steps);
    expect((await post(b,{op:"list"})).status).toBe(403);
    expect(await (await post(b,finish)).json()).toMatchObject({agent:finish.agent});
    expect(await (await b.fetch("/company/state")).json()).toMatchObject({finishFirstAgent:false,agents:[{name:"Piper"}]});
    expect(location(await b.post("/welcome/agent",{}))).toBe(ISSUER+"/dashboard");
  });
  it("gives the first confirmed signup exactly one reveal, never a duplicate finish or deferred creation",async()=>{
    const env=await setup(opts);
    const {b}=await signup(env);
    const cookie=b.cookieHeader();
    const initial = await (await post(b,{op:"finish",agent:null,reveal:true})).json() as any;
    expect(initial).toMatchObject({done:true,agent:null,reveal:{first:true,verified:true,committed:true,claimed:true,entry:"direct",destination:"workspace",event:"signup.completed"}});
    const cloud = await (await b.fetch("/company/state")).json() as any;
    expect(initial.reveal.subject).toBe(cloud.subject);
    expect(initial.reveal.workspace).toBe(cloud.workspace.slug);
    expect(JSON.stringify(env.sqlite.prepare("select response from workspaceSetupIntent").all())).not.toContain(initial.reveal.id);
    const repeat=await env.app.request(ISSUER+steps,{method:"POST",headers:{cookie,origin:ISSUER,"content-type":"application/json"},body:JSON.stringify({op:"finish",agent:null,reveal:true})});
    expect(await repeat.json()).toEqual({done:true,agent:null});
    const later=await b.post("/welcome/agent",{});
    expect(location(later)).toBe(ISSUER+steps);
    expect(await (await post(b,{...finish,reveal:true})).json()).not.toHaveProperty("reveal");
  });
  it("does not present a second reveal to another tab finishing the same signup",async()=>{
    const env=await setup(opts);
    const {b}=await signup(env);
    const cookie=b.cookieHeader();
    const send=()=>env.app.request(ISSUER+steps,{method:"POST",headers:{cookie,origin:ISSUER,"content-type":"application/json"},body:JSON.stringify({...finish,reveal:true})});
    const replies=await Promise.all([send(),send()]);
    const rows=await Promise.all(replies.map(r=>r.json() as Promise<{reveal?:unknown}>));
    expect(rows.filter(row=>row.reveal)).toHaveLength(1);
    expect(env.sqlite.prepare("select count(*) as n from agentPrincipal").get()).toEqual({n:1});
  });
  it("keeps app and invitation destinations outside setup",async()=>{
    for (const next of ["/oauth2/authorize?client_id=poggle&state=keep","/invite/abc","/install?app=notes"]) {
      const env=await setup(opts);
      const {b,welcome,save}=await signup(env,next);
      expect(await welcome.text()).not.toContain("/assets/orbit/");
      expect(location(save)).toBe(ISSUER+next);
      expect((await post(b,finish)).status).toBe(401);
    }
  });
  it("rejects cross-origin, malformed, out-of-scope, replay and anonymous actions",async()=>{
    const env=await setup(opts);
    const {b}=await signup(env);
    expect((await post(new Browser(env),finish)).status).toBe(401);
    expect((await post(b,finish,"https://another.example")).status).toBe(403);
    expect((await b.post(steps,{op:"finish"})).status).toBe(403);
    for (const input of [{...finish,org:"other"},{...finish,products:["notes"]},{...finish,invites:["person@example.com"]},
      {...finish,agent:{name:"",orb:0}},{...finish,agent:{name:"X",orb:12}},{op:"enable"}]) {
      expect((await post(b,input)).status).toBe(400);
    }
    expect(env.sqlite.prepare("select count(*) as n from agentPrincipal").get()).toEqual({n:0});
    const cookie = b.cookieHeader();
    expect((await post(b,finish)).status).toBe(200);
    const repeated = await env.app.request(ISSUER+steps,{method:"POST",headers:{cookie,origin:ISSUER,"content-type":"application/json"},
      body:JSON.stringify({...finish,agent:{name:"Other",orb:1}})});
    expect(await repeated.json()).toMatchObject({agent:finish.agent});
    expect(env.sqlite.prepare("select count(*) as n from agentPrincipal").get()).toEqual({n:1});
  });
  it("binds the signed continuation to its originating session and checks expiry and duplicate cookies",async()=>{
    const ticket = cookieValues(await orbitTicket("one","test"),"__Host-admetos_orbit");
    expect(await validOrbit(ticket,"one","test")).toBe(true);
    expect(await validOrbit(ticket,"two","test")).toBe(false);
    expect(await validOrbit([...ticket,...ticket],"one","test")).toBe(false);
    const now=Date.now();
    const clock=vi.spyOn(Date,"now").mockReturnValue(now+3601000);
    try{expect(await validOrbit(ticket,"one","test")).toBe(false)}finally{clock.mockRestore()}
  });
  it("only reflects active provider links and sends the provider back to this session",async()=>{
    const env=await setup({...opts,composioKey:"offline"});
    const {b}=await signup(env);
    let callback="";
    const send=vi.spyOn(globalThis,"fetch").mockImplementation(async(url,init)=>{
      const path = new URL(String(url));
      if (path.pathname.endsWith("/link")) {
        callback=JSON.parse(String(init?.body)).callback_url;
        return Response.json({redirect_url:"https://connect.composio.dev/example"});
      }
      if (path.pathname.endsWith("/auth_configs"))
        return Response.json({items:[{id:"usable",toolkit:{slug:"gmail"}},{id:"hidden",toolkit:{slug:"slack"},status:"DISABLED"}]});
      const user_id=path.searchParams.get("user_ids");
      return Response.json({items:[{id:"pending",user_id,status:"PENDING",toolkit:{slug:"gmail"}},
        {id:"alien",user_id:"someone_else",status:"ACTIVE",toolkit:{slug:"slack"}}]});
    });
    try {
      expect(await (await b.fetch(steps+"?status=success")).text()).toContain('data-tools="yes"');
      expect(await (await post(b,{op:"list"})).json()).toMatchObject({catalog:[{id:"usable"}],accounts:[]});
      expect((await post(b,{op:"link",config:"hidden"})).status).toBe(400);
      expect(await (await post(b,{op:"link",config:"usable"})).json()).toMatchObject({url:"https://connect.composio.dev/example"});
      expect(callback).toBe(ISSUER+steps);
    } finally {send.mockRestore()}
  });
});
