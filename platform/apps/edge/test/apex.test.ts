import { describe, expect, it } from "vitest";
import { dispatch, type Apex } from "../src/apex";
const origin = "https://admetos.si";
const endpoint = (name: string) => ({ fetch: async (r: Request) =>
  new Response([name, r.url, r.headers.has("cookie")].join("|")) }) as unknown as Fetcher;
const env: Apex = { ASSETS: endpoint("public"), ACCOUNTS: endpoint("accounts"), WEB: endpoint("web") };
const visit = (p: string, e = env, method = "GET") => dispatch(new Request(origin+p, { method, headers: { cookie: "example=test" } }), e);
describe("apex", () => {
  it("keeps the public site separate", async () => {
    expect(await (await visit("/?ref=launch")).text()).toBe("public|"+origin+"/|false");
    expect((await visit("/", env, "POST")).status).toBe(405);
    expect(await (await visit("/admin/search", env, "POST")).text()).toBe("accounts|"+origin+"/admin/search|true");
    expect((await visit("/auth/callback")).status).toBe(503);
    expect(await (await visit("/dashboard")).text()).toBe("accounts|"+origin+"/dashboard|true");
  });
  it.each(["/dashboard/workspaces","/dashboard/products","/dashboard/products/govern","/dashboard/agents?org=example","/dashboard/activity","/dashboard/approvals","/dashboard/new","/assets/platform.css","/admin","/admin/users/example","/admin/example.html","/login","/welcome","/.well-known/jwks.json","/oauth2/token","/assets/auth.css"])("routes %s to Accounts", async p => {
    expect(await (await visit(p)).text()).toBe("accounts|"+origin+p+"|true");
  });
  it("normalizes native paths without losing the selected workspace", async () => {
    const path = "/dashboard/products/govern///?org=team";
    expect((await visit(path)).headers.get("location")).toBe("/dashboard/products/govern?org=team");
    expect((await visit(path,env,"POST")).status).toBe(503);
    expect((await visit(path,{ ...env, DASHBOARD_READY:"true" })).headers.get("location")).toBe("/dashboard/products/govern?org=team");
  });
  it("keeps Accounts at /account and retains its cookie", async () => {
    expect(await (await visit("/account")).text()).toBe("accounts|"+origin+"/|true");
    expect((await visit("/orgs")).headers.get("location")).toBe("/dashboard/workspaces");
    expect(await (await visit("/orgs",env,"POST")).text()).toBe("accounts|"+origin+"/orgs|true");
    expect((await visit("/app")).headers.get("location")).toBe("/dashboard");
    expect((await visit("/signup")).headers.get("location")).toBe("/dashboard");
  });
  it("normalizes only the expected host for public reads", async () => {
    expect((await dispatch(new Request("https://www.admetos.si/login"),env)).headers.get("location")).toBe(origin+"/login");
    expect((await dispatch(new Request("https://other.example/"),env)).status).toBe(421);
  });
  it.each(["workspaces", "new", "agents", "products", "products/poggle", "activity", "approvals"])("preserves the signed-in Accounts route for %s when web is active", async page => {
    const path = "/dashboard/" + page + "?org=team&view=context";
    expect(await (await visit(path, { ...env, DASHBOARD_READY: "true" })).text()).toBe("accounts|" + origin + path + "|true");
  });
  it("preserves overview, administration and the rollback path", async () => {
    const ready = { ...env, DASHBOARD_READY: "true" };
    expect(await (await visit("/dashboard/overview",ready)).text()).toBe("accounts|"+origin+"/dashboard|true");
    expect(await (await visit("/admin",ready)).text()).toBe("accounts|"+origin+"/admin|true");
    expect(await (await visit("/dashboard",ready)).text()).toBe("web|"+origin+"/|false");
    expect(await (await visit("/dashboard",{ACCOUNTS: env.ACCOUNTS, ASSETS: env.ASSETS, DASHBOARD_READY: "true"})).text()).toBe("accounts|"+origin+"/dashboard|true");
    expect(await (await visit("/dashboard/agents/agt_1",ready)).text()).toBe("web|"+origin+"/|false");
  });
  it("keeps a separate dashboard base and a fixed callback", async () => {
    const ready = { ...env, DASHBOARD_READY: "true" };
    expect(await (await visit("/dashboard/welcome",ready)).text()).toBe("web|"+origin+"/|false");
    expect(await (await visit("/dashboard/assets/app.js",ready)).text()).toBe("web|"+origin+"/assets/app.js|false");
    expect(await (await visit("/auth/callback?code=sample",ready)).text()).toBe("web|"+origin+"/auth/callback?code=sample|true");
  });
});

describe("the team MCP mount", () => {
  const active = { ...env, MCP: endpoint("team") };
  it.each(["/mcp", "/mcp/apps", "/mcp/apps/poggle", "/.well-known/oauth-protected-resource/mcp", "/mcp/suite/cards"])("keeps the existing authority for %s", async p => {
    expect(await (await visit(p,active)).text()).toBe("accounts|"+origin+p+"|true");
  });
  it.each([
    ["/mcp/team-a","/mcp/team-a"],
    ["/mcp/team-a/all","/mcp/team-a/all"],
    ["/mcp/atlas/approvals/req_01","/mcp/atlas/approvals/req_01"],
    ["/.well-known/oauth-protected-resource/mcp/superior","/.well-known/oauth-protected-resource/mcp/superior"],
    ["/mcp/.well-known/oauth-protected-resource/superior/all","/.well-known/oauth-protected-resource/mcp/superior/all"],
  ])("forwards %s once without account cookies or query parameters",async (input,expected)=>{
    expect(await (await visit(input+"?a=b",active)).text()).toBe("team|"+origin+expected+"|false");
  });
  it("keeps the bearer, original body, trace and origin through the service binding",async()=>{
    const seen:Request[]=[];
    const MCP = {fetch:async(request:Request)=>{
      seen.push(request);
      return new Response("ok",{headers:{"set-cookie":"demo=example"}});
    }} as unknown as Fetcher;
    const reply=await dispatch(new Request(origin+"/mcp/orion",{
      method:"POST",headers:{cookie:"private=fixture",authorization:"Bearer test",traceparent:"sample",origin,"x-user":"person",referer:"https://example.com/demo"},
      body:"request",
    }),{...active,MCP});
    expect(reply.headers.has("set-cookie")).toBe(false);
    expect(seen).toHaveLength(1);
    expect(await seen[0]!.text()).toBe("request");
    expect(Object.fromEntries(seen[0]!.headers)).toEqual({authorization:"Bearer test",origin,traceparent:"sample","content-type":"text/plain;charset=UTF-8"});
  });
  it("never retries a failed forwarding or follows an upstream redirect",async()=>{
    let n=0;
    const MCP={fetch:async()=>{if(++n===1)throw Error("offline");return Response.redirect(origin)}} as unknown as Fetcher;
    const first=await visit("/mcp/orion",{...env,MCP},"POST");
    expect([first.status,n]).toEqual([503,1]);
    const second=await visit("/mcp/orion",{...env,MCP},"POST");
    expect([second.status,n]).toEqual([502,2]);
    expect(second.headers.has("location")).toBe(false);
  });
});
