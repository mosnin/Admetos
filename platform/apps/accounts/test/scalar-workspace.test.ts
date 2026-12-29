import { describe, expect, it } from "vitest";
import { cheapPasswordHasher, manifest, org, register, setup } from "./helpers.js";

const page = "/dashboard/products/scalar?org=sellers";
const base = "https://www.tryscalar.xyz";
const entry = base + "/api/auth/admetos/login?";

async function fixture(official=true) {
  const env = await setup({passwordHasher:cheapPasswordHasher});
  const team = await org(env,"sellers");
  const definition = manifest({id:"scalar",firstParty:true,scopes:["openid","org:read"]}) as Record<string,unknown>;
  await register(env,{
    ...definition, name:"Scalar", homepage:base,
    auth:{scopes:["openid","org:read"],redirectUris:[base+"/api/auth/admetos/callback"],
      postLogoutRedirectUris:[base+"/"],backchannelLogoutUri:base+"/api/auth/admetos/backchannel-logout"},
    mcp:{url:base+(official?"/api/mcp/mcp":"/different")},
  });
  const install=async()=>expect((await team.owner.browser.post("/install", {app:"scalar",organizationId:team.id})).status).toBe(303);
  return {env,team,install};
}

describe("Scalar workspace launch",()=>{
  it("only links to the signed-in installation, using its immutable organization ID",async()=>{
    const {env,team,install}=await fixture();
    const initial=await (await team.owner.browser.fetch(page)).text();
    expect(initial).toContain("Not connected");
    expect(initial).toContain("Scalar documentation");
    expect(initial).not.toContain(entry);
    await install();
    for (const person of [team.owner,team.member]) {
      const open=await (await person.browser.fetch(page)).text();
      expect(open).toContain('data-primary href="'+entry);
      expect(open).toContain("Open Sales desk");
      expect(open).toContain(person === team.owner ? "Manage access" : "View access");
      expect(open).toContain("/orgs/sellers#apps");
      expect(open.indexOf("Open Sales desk")).toBeLessThan(open.indexOf("Granted permissions"));
      expect(open).toContain(entry+"org_hint="+team.id+"&amp;redirect_url=%2Fsales");
      expect(open).toContain(entry+"org_hint="+team.id+"&amp;redirect_url=%2Fsettings%3Ftab%3Dagent");
      expect(open).not.toContain("org_hint=sellers");
      expect(open).not.toContain("org_hint="+person.id);
    }
    const personal=await (await team.owner.browser.fetch("/dashboard/products/scalar")).text();
    expect(personal).not.toContain(entry);
    env.sqlite.prepare("update appInstallation set status='removed' where organizationId=? and appId='scalar'").run(team.id);
    expect(await (await team.member.browser.fetch(page)).text()).not.toContain(entry);
  });

  it("keeps foreign registrations out of the sales launch panel",async()=>{
    const {team,install}=await fixture(false);
    await install();
    expect(await (await team.owner.browser.fetch(page)).text()).not.toContain(entry);
  });
});
