import { describe, expect, it } from "vitest";
import { dispatch, type Apex } from "../src/apex";
const origin = "https://admetos.si";
const endpoint = (name: string) => ({ fetch: async (r: Request) =>
  new Response([name, r.url, r.headers.has("cookie")].join("|")) }) as unknown as Fetcher;
const env: Apex = { ASSETS: endpoint("public"), ACCOUNTS: endpoint("accounts"), WEB: endpoint("web") };
const visit = (p: string, e = env, method = "GET") => dispatch(new Request(origin+p, { method, headers: { cookie: "example=test" } }), e);
describe("apex", () => {
  it("sends the former help page to the Help center without forwarding private query values", async () => {
    for (const path of ["/helpcenter", "/helpcenter/"]) {
      const result = await visit(path + "?code=example");
      expect(result.status).toBe(308);
      expect(result.headers.get("location")).toBe("https://help.admetos.si/");
      expect((await visit(path, env, "POST")).status).toBe(405);
    }
  });
  it("fixes public hosts in archived Markdown and preserves service hosts and paths", async () => {
    const fixed = "https://docs.admetos.si/docs/topic?mode=1#step help.admetos.si. https://admetos.si/contact";
    const unchanged = " https://accounts.admetos.org hello@admetos.org docs.admetos.org.example sub.help.admetos.org";
    const ASSETS = { fetch: async () => new Response(fixed.replaceAll(".si", ".org") + unchanged, {
      headers: { "content-type": "text/markdown", etag: '"old"', "x-content-type-options": "nosniff" },
    }) } as unknown as Fetcher;
    const result = await visit("/index.md", { ...env, ASSETS });
    expect(await result.text()).toBe(fixed + unchanged);
    expect(result.headers.has("etag")).toBe(false);
    expect(result.headers.get("x-content-type-options")).toBe("nosniff");
  });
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
