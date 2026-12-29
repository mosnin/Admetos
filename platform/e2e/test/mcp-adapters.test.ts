import { expect, it } from "vitest";
import { z } from "zod";
import { MCP_STATELESS_VERSION } from "@admetos/contracts";
import { createMcpReadAdapter, defineMcpLocalRead } from "@admetos/sdk/mcp-local";
import { exerciseMcpReadAdapters, type AdapterFactory } from "./mcp-adapter-fixture.js";

import { exerciseMcpTicketAdapters, type TicketFactory } from "./mcp-ticket-fixture.js";
import type { McpReadRedemptions } from "@admetos/sdk/mcp";

function fixture(n: number, guarded = false) {
  const appId = "adapter" + n, url = "https://" + appId + ".example.org/mcp";
  const tool = n % 2 ? "get_entry" : "entry.get";
  const manifest = {
    manifestVersion: 1, id: appId, name: "Adapter " + n, description: "Test workspace.",
    homepage: new URL(url).origin, publisher: { name: "Example", url: "https://example.org" },
    auth: { scopes: ["openid", "context:read"], redirectUris: [url + "/callback"], backchannelLogoutUri: url + "/logout" },
    mcp: { url, protocolVersion: MCP_STATELESS_VERSION, tools: [{
      name: tool, effect: "read", output: "untrusted", ...(guarded && { readTicket: "fixed-single-use" }), access: { principals: ["person"], scopes: ["context:read"] },
    }] },
  };
  return ({ jwks, ...identity }: Parameters<AdapterFactory>[0], redemptions?: McpReadRedemptions) => {
    let active = true, withdraw = false, count = 0;
    const link = { actorId: "actor-" + n, workspaceId: "tenant-" + n, grantId: "link-" + n, revision: "1" };
    const granted = { ...identity, ...link, appId, active: true, role: "owner", tools: [tool] } as const;
    const value = { title: "Visible " + n };
    const read = defineMcpLocalRead({
      name: tool, description: "Read the title of an accessible entry.",
      input: z.strictObject({ id: z.string().max(40) }), output: z.strictObject({ title: z.string().max(80) }),
      authorize(ctx, args) {
        return active && ctx.actorId === link.actorId && ctx.role === "member" && args.id === "visible";
      },
      async query(ctx, args) {
        count++;
        if (withdraw) active = false;
        if (!active || ctx.workspaceId !== link.workspaceId || args.id !== "visible") return null;
        return { source: { ...link, granted: true, tool }, value };
      },
    });
    const adapter = createMcpReadAdapter({ appId, url, reads: [read] });
    return {
      ...adapter.open({ issuer: identity.issuer, jwks, redemptions, manifest, version: "1", lookup: async () => active ? granted : null }),
      arguments: { id: "visible" }, expected: value,
      queries: () => count,
      withdrawDuringNextRead() { withdraw = true; },
    };
  };
}

it.each([2, 4, 12])("links %i products through Accounts and rechecks staged local withdrawal", async n => {
  const result = await exerciseMcpReadAdapters(Array.from({ length: n }, (_, index) => fixture(index)));
  expect(result).toMatchObject({
    products: n, initialGroups: Math.ceil(n / 3), partial: n - 1, stopped: n - 1,
    delivered: 2 * n, decisions: 3 * n - 1, productLists: 6 * n - 3, revoked: true, approved: false, live: false,
  });
  if (process.env.MCP_LOCAL_AUDIT === "1") console.log("MCP_LOCAL_FLEET " + JSON.stringify(result));
}, 60_000);

it.each([2, 4, 12])("limits %i independently replicated product reads across races and lost commits", async n => {
  const factories: TicketFactory[] = Array.from({ length: n }, (_, i) => fixture(i, true));
  const result = await exerciseMcpTicketAdapters(factories);
  expect(result).toMatchObject({ issued: 3 * n, delivered: n, restartDenials: 3 * n, exhausted: true });
  if (process.env.MCP_LOCAL_AUDIT === "1") console.log("MCP_LOCAL_TICKETS " + JSON.stringify(result));
}, 90_000);
