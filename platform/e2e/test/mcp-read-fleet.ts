import { expect } from "vitest";
import { z } from "zod";
import { federatedToolName, type Scope } from "@admetos/contracts";
import { createMcpProduct, defineMcpCatalog, defineMcpTool } from "@admetos/sdk/mcp";
import { planMcpReadGroups, selectPreparedReads, type McpReadGroupLimits } from "@admetos/sdk/mcp-client";
import { createReadNetwork } from "./mcp-read-network.js";

export interface ReadFixture {
  app: string;
  names: string[];
  scope: Scope;
}

// Exercise the real issuer, fixed grant, signed directory, product SDK and
// client. Only names and supported scopes enter this synthetic fleet. No
// product code, routing choices, grants or network access come from inputs.
export async function readFleet(fixtures: ReadFixture[], limits?: McpReadGroupLimits, preview = false) {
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
    const schedule = limits && planMcpReadGroups(rows.map(row => row.name), limits)[0];
    if (limits && !schedule) throw Error("No plan fits the supplied limits");
    const groupInput = (names: string[]) => ({
      ...auth(), prepared: selectPreparedReads(report, names),
      reads: names.map(name => ({ name, arguments: { record: "example-" + name } })),
    });
    const inputs = { report, reads: rows.map(({ name }) => ({ name, arguments: { record: "example-" + name } })).reverse() };
    const plan = preview && first.reviewReadPlan({ ...inputs, limits: { ...limits, maxParallelGroups: 3, maxInFlightReads: 8 } });
    const revocation = preview && first.reviewReadPlan({ ...inputs, limits });
    if (plan && schedule) {
      expect(plan.groups.map(g => g.reads.map(i => inputs.reads[i]!.name))).toEqual(schedule.groups.map(g => g.names));
      expect(session.redemptions).toBe(report.checkedGroups);
      await expect(second.runReadPlan({ ...auth(), plan })).rejects.toThrow(TypeError);
      const result = await first.runReadPlan({ ...auth(), plan });
      expect(result).toMatchObject({ status: "complete", complete: true, wavesStarted: plan.waves.length,
        requestsStarted: plan.requests, readsStarted: rows.length, successes: rows.length });
      expect(result.reads.map(r => r.name)).toEqual(inputs.reads.map(r => r.name));
      for (const group of result.groups) {
        if (group.status !== "returned") throw Error("Group did not complete");
        for (const item of group.outcomes) {
          if (item.state !== "success") throw Error("Read failed");
          receipts.add(item.receipt);
          expect(item.structuredContent).toEqual({ record: "example-" + item.name, tool: item.name, workspace: identity.orgId });
          expect(item.untrustedOutput?.app).toEqual(item.name.split("_")[0]);
        }
      }
      await expect(first.runReadPlan({ ...auth(), plan })).rejects.toThrow(TypeError);
    } else if (schedule) {
      for (const { names } of schedule.groups) {
        const start = listings.length;
        const result = await second.readGroup(groupInput(names));
        if (result.status !== "returned" || !result.complete) throw Error("Group did not complete");
        expect(result.outcomes.map(x => x.name)).toEqual(names);
        const apps = [...new Set(names.map(n => n.split("_")[0]!))].sort();
        expect(directories.at(-1)).toEqual(apps);
        const wave = listings.slice(start);
        expect(wave.map(v => v.app).sort()).toEqual(apps);
        for (const app of apps) {
          const selected = names.filter(n => n.startsWith(app + "_")).map(n => n.slice(app.length + 1)).sort();
          expect(wave.find(v => v.app === app)).toEqual({
            app, selected, names: selected, scopes: [fixtures.find(f => f.app === app)!.scope],
          });
        }
        for (const item of result.outcomes) {
          if (item.state !== "success") throw Error("Read failed");
          receipts.add(item.receipt);
          expect(item.structuredContent).toEqual({ record: "example-" + item.name, tool: item.name, workspace: identity.orgId });
        }
      }
    } else for (const prepared of report.prepared) {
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
    const requests = schedule?.requests ?? rows.length;
    expect(session.redemptions).toBe(expected.length + requests);
    expect(directories).toHaveLength(expected.length + requests);
    expect(session.exchanges).toBe(expected.length + requests + rows.length);
    expect(calls).toHaveLength(rows.length);
    expect(entries.sort()).toEqual(rows.map(r => r.name).sort());
    expect(policy.requests).toHaveLength(rows.length);
    const rechecked = listings.slice(listingCount);
    expect(rechecked).toHaveLength(schedule?.productListings ?? rows.length);
    expect(rechecked.every(v => v.selected.length && v.names.join(",") === v.selected.join(","))).toBe(true);
    expect(rechecked.flatMap(v => v.names.map(name => federatedToolName(v.app, name))).sort()).toEqual(entries);
    const excluded = fixtures.map(f => federatedToolName(f.app, "held_back"));
    for (let i = 0; i < excluded.length; i += 6) {
      const check = await second.prepareReads({ ...auth(), names: excluded.slice(i, i + 6) });
      expect(check.reads.map(r => r.state)).toEqual(excluded.slice(i, i + 6).map(() => "unavailable"));
    }
    const before = { redemptions: session.redemptions, exchanges: session.exchanges, directory: directories.length };
    await session.revoke();
    if (revocation) {
      const result = await first.runReadPlan({ ...auth(), plan: revocation });
      expect(result).toMatchObject({ status: "stopped", complete: false, successes: 0, wavesStarted: 1, requestsStarted: 1 });
      expect(result.groups[0]).toEqual({ status: "unconfirmed" });
      expect(result.groups.slice(1).every(g => g.status === "not_started")).toBe(true);
    } else if (schedule) {
      await expect(first.readGroup(groupInput(schedule.groups[0]!.names))).rejects.toThrow("HTTP 401");
    } else {
      const prepared = report.prepared[0]!;
      const denied = await first.readPrepared({ ...auth(), prepared, reads: prepared.reads.map(r => ({
        name: r.name, arguments: { record: "after-revocation" },
      })), concurrency: 1 });
      expect(denied.complete).toBe(false);
      expect(denied.outcomes[0]).toMatchObject({ state: "http_error", status: 401 });
      expect(denied.outcomes.slice(1).every(o => o.state === "not_sent")).toBe(true);
    }
    expect(session.redemptions).toBe(before.redemptions + 1);
    expect(session.exchanges).toBe(before.exchanges);
    expect(directories).toHaveLength(before.directory);
    expect(listings).toHaveLength(listingCount + rechecked.length);
    expect(policy.requests).toHaveLength(rows.length);
    expect(calls).toHaveLength(rows.length);
    expect(entries).toHaveLength(rows.length);
    return { apps: fixtures.length, reads: rows.length, requests: report.checkedGroups, listings: listingCount,
      rechecked: rechecked.length, receipts: receipts.size, excluded: excluded.length, revoked: true,
      ...(schedule ? { groups: schedule.requests, mixed: schedule.mixedGroups } : {}),
      ...(plan ? { waves: plan.waves.length, peakReads: plan.peakReads, peakGroups: plan.peakGroups } : {}) };
  } finally { network.close(); }
}
