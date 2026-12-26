import { describe, expect, it } from "vitest";
import { cheapPasswordHasher, manifest, org, person, register, setup } from "./helpers.js";
import { catalog } from "../src/products.js";

const origin = "https://orbit-inky-alpha.vercel.app";
const start = origin + "/api/auth/admetos/start?";
const path = "/dashboard/products/orbit?org=researchers";

async function fixture(mcp = "/mcp", firstParty = true) {
  const env = await setup({passwordHasher:cheapPasswordHasher});
  const workspace = await org(env, "researchers");
  const scopes = ["openid","org:read"];
  const definition = manifest({ id:"orbit", firstParty, scopes }) as Record<string,unknown>;
  const registerOrbit = () => register(env, {
    ...definition, name:"Orbit", homepage:origin,
    auth:{ scopes, redirectUris:[origin+"/api/auth/admetos/callback"],
      postLogoutRedirectUris:[origin+"/"], backchannelLogoutUri:origin+"/api/admetos/logout" },
    mcp:{ url:origin+mcp },
  });
  async function connect() {
    await registerOrbit();
    const r = await workspace.owner.browser.post("/install", {app:"orbit",organizationId:workspace.id});
    expect(r.status).toBe(303);
  }
  return { env, workspace, connect };
}

describe("Orbit workspace launch",()=>{
  it("shows a public map before installation and a verified login for the selected organization afterward",async()=>{
    const {env,workspace:w,connect} = await fixture();
    expect(catalog.filter(x => x.id === "orbit")).toHaveLength(1);
    const listing = await (await w.member.browser.fetch("/dashboard/products?org=researchers&category=workspaces")).text();
    expect(listing).toContain(path);
    const info = await (await w.owner.browser.fetch(path)).text();
    expect(info).toContain(origin+"/platform");
    expect(info).toContain("https://docs.admetos.si/orbit/start");
    expect(info).not.toContain(start);
    await connect();
    for (const who of [w.owner,w.member]) {
      const html = await (await who.browser.fetch(path)).text();
      expect(html).toContain('data-primary href="'+start);
      expect(html).toContain("Open research");
      expect(html).toContain(who === w.owner ? "Manage access" : "View access");
      expect(html).toContain("/orgs/researchers#apps");
      const links = [...html.matchAll(/href="([^"]+)"/g)].map(m=>m[1]!.replaceAll("&amp;","&")).filter(h=>h.startsWith(start)).map(h=>new URL(h));
      expect(links.map(u=>u.searchParams.get("next")).sort()).toEqual(["/research","/research?view=agents","/research?view=capabilities"]);
      expect(links.every(u=>u.searchParams.get("org_hint")===w.id)).toBe(true);
      expect(links.every(u=>u.searchParams.size===2)).toBe(true);
    }
    const other = await person(env,"outside@example.com");
    expect((await other.browser.fetch(path)).status).toBe(403);
    expect(await (await w.owner.browser.fetch("/dashboard/products/orbit")).text()).not.toContain(start);
    env.sqlite.prepare("update appInstallation set status='removed' where organizationId=? and appId='orbit'").run(w.id);
    expect(await (await w.member.browser.fetch(path)).text()).not.toContain(start);
  });
  it.each([["/different",true],["/mcp",false]] as const)("keeps unconfirmed registrations on public links (%s, %s)",async(mcp,firstParty)=>{
    const {workspace:w,connect} = await fixture(mcp, firstParty);
    await connect();
    const html=await (await w.owner.browser.fetch(path)).text();
    expect(html).not.toContain(start);
    expect(html).toContain(origin+"/platform");
  });
});
