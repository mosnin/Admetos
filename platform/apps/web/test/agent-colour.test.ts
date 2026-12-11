// An agent's colour (ADR 0051): one record in Accounts, chosen by an owner or admin on the agent's page, and the
// same colour wherever the agent is drawn. The palette here and the names in @admetos/contracts are one list.
import { AGENT_COLORS, agentColorFor } from "@admetos/contracts";
import { describe, expect, it } from "vitest";
import { fakeClient } from "../src/client/fake";
import { httpClient } from "../src/client/http";
import { composeClient } from "../src/client/port";
import { ORB_PALETTE, orbIdentity } from "../src/components/orb/palette";

describe("an agent's colour", () => {
  it("is one palette, by name, in the same order everywhere", () => {
    expect(ORB_PALETTE.map((s) => s.name)).toEqual([...AGENT_COLORS]);
    for (const id of ["agt_01scout", "agt_0123456789abcdef", "agt_x", ""]) expect(agentColorFor(id)).toBe(orbIdentity(id).swatch.name);
    expect(agentColorFor("agt_01scout", "moss")).toBe("moss");
    expect(agentColorFor("agt_01scout", "neon")).toBe(orbIdentity("agt_01scout").swatch.name);
  });

  it("is saved through the app's own /api in production", async () => {
    const calls: { url: string; method: string; body: unknown }[] = [];
    const fetcher = (async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body as string) : null });
      return new Response(JSON.stringify({ orb: 8 }), { status: 200 });
    }) as typeof fetch;
    expect(await composeClient(httpClient(fetcher), null).setAgentColor("agt_01scout", 8)).toEqual({ orb: 8 });
    expect(calls).toEqual([{ url: "/api/agents/agt_01scout/color", method: "POST", body: { orb: 8 } }]);
  });

  it("changes the agent in previews, and clears back to the colour its id gives", async () => {
    const c = fakeClient("org");
    const id = (await c.agents())[0]!.id;
    await c.setAgentColor(id, 8);
    expect((await c.agents()).find((a) => a.id === id)!.orb).toBe(8);
    await c.setAgentColor(id, null);
    expect((await c.agents()).find((a) => a.id === id)!.orb).toBeUndefined();
  });

});
