import { expect } from "vitest";
import { z } from "zod";
import { federatedToolName, type Scope } from "@admetos/contracts";
import { createMcpProduct, defineMcpCatalog, defineMcpTool } from "@admetos/sdk/mcp";
import { createReadNetwork } from "./mcp-read-network.js";

export interface ReadFixture {
  app: string;
  names: string[];
  scope: Scope;
}

// Exercise the real issuer, fixed grant, signed directory, product SDK and
// client. Only names and supported scopes enter this synthetic fleet. No
// product code, routing choices, grants or network access come from inputs.
export async function readFleet(fixtures: ReadFixture[]) {
  const network = await createReadNetwork();
  try {
    const { identity, listings, calls } = network;
    const entries: string[] = [];
    for (const { app, names, scope } of fixtures) {
      const url = `https://${app}.example.com/mcp`;
      const catalog = defineMcpCatalog(app, url, [...names, "held_back"].map(name => defineMcpTool({
        description: "Read the label for an authorized reference",
        input: z.strictObject({ record: z.string().min(1) }),
        output: z.strictObject({ record: z.string(), tool: z.string(), workspace: z.string() }),
        policy: { name, effect: "read", output: "untrusted", access: { principals: ["person"], scopes: [scope] } },
        async execute(ctx, args) {
          const tool = federatedToolName(app, name);
          entries.push(tool);
          return { record: args.record, tool, workspace: ctx.principal.org.id };
        },
      })));
      const service = createMcpProduct({ catalog, issuer: identity.issuer, jwks: identity.jwks, version: "1",
        async authorize(p) { return p.org.id === identity.orgId && p.id === identity.subject && p.kind === "person"; },
      });
      await network.add(catalog, service);
    }
    const rows = fixtures.flatMap(f => f.names.map(name => ({ name: federatedToolName(f.app, name), scopes: [f.scope] })));
    const session = await network.issue(rows);
    const { list, auth, policy, replica, directories } = session;
    const first = replica(), second = replica();
    const report = await first.prepareReadList({ ...auth(), list, principal: "person" });
    expect(report.reads.every(t => t.state === "matches")).toBe(true);
    if (!report.complete) throw Error("Unexpected incomplete review");
    expect(report.reads.map(t => t.name)).toEqual(rows.map(r => r.name).sort());
    expect(report.checkedGroups).toEqual(Math.ceil(rows.length / 6));
    const expected = report.plan.groups.map(g => [...new Set(g.reads.map(n => n.split("_")[0]!))].sort());
    expect(directories).toEqual(expected);
    expect(session.redemptions).toBe(expected.length);
    expect(session.exchanges).toBe(expected.length);
    expect(listings).toHaveLength(report.plan.productListings);
    let at = 0;
    for (const [i, apps] of expected.entries()) {
      const views = listings.slice(at, at + apps.length);
      at += apps.length;
      expect(views.map(v => v.app).sort()).toEqual(apps);
      for (const app of apps) {
        const names = report.plan.groups[i]!.reads.filter(n => n.startsWith(app + "_")).map(n => n.slice(app.length + 1)).sort();
        expect(views.find(v => v.app === app)).toEqual({
          app, selected: names, names, scopes: [fixtures.find(f => f.app === app)!.scope],
        });
      }
    }
    expect(calls).toEqual([]);
    expect(entries).toEqual([]);
    expect(policy.requests).toHaveLength(0);
    const listingCount = listings.length;
    const receipts = new Set<string>();
    for (const prepared of report.prepared) {
      const reads = prepared.reads.map(({ name }) => ({ name, arguments: { record: "example-" + name } }));
      const batch = await second.readPrepared({ ...auth(), prepared, reads, concurrency: 3 });
      expect(batch.outcomes.map(o => o.state)).toEqual(reads.map(() => "success"));
      for (const item of batch.outcomes) {
        if (item.state !== "success") throw Error("Read failed");
        receipts.add(item.receipt);
        expect(item.result.structuredContent).toEqual({ record: "example-" + item.name, tool: item.name, workspace: identity.orgId });
      }
    }
    expect(receipts.size).toBe(rows.length);
    expect(session.redemptions).toBe(expected.length + rows.length);
    expect(directories).toHaveLength(expected.length + rows.length);
    expect(session.exchanges).toBe(expected.length + 2 * rows.length);
    expect(calls).toHaveLength(rows.length);
    expect(entries.sort()).toEqual(rows.map(r => r.name).sort());
    expect(policy.requests).toHaveLength(rows.length);
    const rechecked = listings.slice(listingCount);
    expect(rechecked).toHaveLength(rows.length);
    expect(rechecked.every(v => v.selected.length === 1 && v.names.length === 1 && v.names[0] === v.selected[0])).toBe(true);
    expect(rechecked.map(v => federatedToolName(v.app, v.names[0]!)).sort()).toEqual(entries);
    const excluded = fixtures.map(f => federatedToolName(f.app, "held_back"));
    for (let i = 0; i < excluded.length; i += 6) {
      const check = await second.prepareReads({ ...auth(), names: excluded.slice(i, i + 6) });
      expect(check.reads.map(r => r.state)).toEqual(excluded.slice(i, i + 6).map(() => "unavailable"));
    }
    const before = { redemptions: session.redemptions, exchanges: session.exchanges, directory: directories.length };
    await session.revoke();
    const prepared = report.prepared[0]!;
    const denied = await first.readPrepared({ ...auth(), prepared, reads: prepared.reads.map(r => ({
      name: r.name, arguments: { record: "after-revocation" },
    })), concurrency: 1 });
    expect(denied.complete).toBe(false);
    expect(denied.outcomes[0]).toMatchObject({ state: "http_error", status: 401 });
    expect(session.redemptions).toBe(before.redemptions + 1);
    expect(session.exchanges).toBe(before.exchanges);
    expect(directories).toHaveLength(before.directory);
    expect(denied.outcomes.slice(1).every(o => o.state === "not_sent")).toBe(true);
    expect(listings).toHaveLength(listingCount + rows.length);
    expect(policy.requests).toHaveLength(rows.length);
    expect(calls).toHaveLength(rows.length);
    expect(entries).toHaveLength(rows.length);
    return { apps: fixtures.length, reads: rows.length, requests: report.checkedGroups, listings: listingCount,
      rechecked: rechecked.length, receipts: receipts.size, excluded: excluded.length, revoked: true };
  } finally { network.close(); }
}
