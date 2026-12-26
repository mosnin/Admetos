import { describe, expect, it } from "vitest";
import { agentInstalls, brand, hosts, nav, siblings } from "../src/index.js";
import { quickstart } from "../src/ecosystem.js";

describe("Orbit research", () => {
  const orbit = brand("orbit");
  const root = "https://orbit-inky-alpha.vercel.app";
  it("connects the published primary domain and shared reader", () => {
    expect(siblings("admetos").filter(b => b.id === orbit.id)).toEqual([orbit]);
    expect(siblings(orbit.id)).not.toContain(orbit);
    expect(hosts(orbit)).toEqual({site:root,app:root,docs:"https://docs.admetos.si/orbit",help:"https://docs.admetos.si/#product/orbit/help"});
    expect(quickstart(orbit)).toBe("https://docs.admetos.si/orbit/start");
    const group = [{ label:"Product map", href:"/platform" }];
    expect(nav(orbit,group,group)).toMatchObject({docs:"https://docs.admetos.si/orbit",signIn:"/research"});
  });
  it("points agents at the stateless public endpoint without organization or login data",()=>{
    const clients = agentInstalls(orbit);
    expect(orbit.mcp).toBe(root+"/mcp");
    expect(clients?.length).toBeGreaterThan(0);
    for (const c of clients ?? []) expect(c.command).toContain(root+"/mcp");
    expect(quickstart(brand("operate"))).toBe("https://docs.operate.to/docs/getting-started/quickstart");
  });
});
