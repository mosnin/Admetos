import { setImmediate as turn } from "node:timers/promises";
import { expect, vi } from "vitest";
import { mintAccessKey } from "@admetos/accounts/src/access-keys.js";
import type { Installation } from "@admetos/accounts/src/installations.js";
import { ISSUER } from "@admetos/accounts/test/helpers.js";
import { MCP_AUDIENCE, formatUrn } from "@admetos/contracts";
import { connectGateway, type Gateway } from "@admetos/sdk/gateway";
import { groupReads } from "@admetos/sdk/reads";
import { serviceMetrics, measureAdmission } from "@admetos/sdk/metrics";
import { admission } from "@admetos/sdk/geometry";
import { mcp20260728 } from "@admetos/sdk/mcp";
import { memoryStore } from "@admetos/sdk/storage";
import { jobs, readJob } from "../../packages/conformance/templates/read/src/contract.js";
import { access, createService, type Host } from "../../packages/conformance/templates/read/src/server.js";
import type { DemoWorld } from "./demo.test.js";

export { jobs };

export async function firstReadExample(w: DemoWorld, installation: Installation, agentId: string, modern: boolean) {
  const orgId = installation.organizationId;
  const member = w.env.sqlite.prepare(`select m.userId, m.role, v.version as membershipVersion
    from member m join membershipVersion v on v.organizationId = m.organizationId and v.userId = m.userId
    where m.organizationId = ? and m.role = 'owner'`).get(orgId) as { userId: string; role: "owner"; membershipVersion: number };
  const { key } = await mintAccessKey(
    w.env.auth.security.db, (await w.env.auth.$context).adapter, w.env.auth.security.audit,
    { userId: member.userId, organizationId: orgId, name: "Read jobs", scopes: ["org:read", "context:read"], days: 1 },
  );
  const agent = await w.governMints("acme", MCP_AUDIENCE);
  const store = memoryStore();
  const urn = formatUrn(jobs.manifest.id, "job", "report");
  const { installationId } = store.transaction(tx => {
    const grant = access.install(tx, { orgId, accountsId: installation.id, scopes: installation.scopes, expectedRevision: 0 });
    expect(access.enroll(tx, { ...member, orgId })).toBe(true);
    expect(access.admitAgent(tx, orgId, agentId)).toBe(true);
    tx.put("app/latest", JSON.stringify({ orgId, installationId: grant.installationId, urn,
      version: 7, state: "succeeded", log: "private details" }));
    return grant;
  });
  const meter = serviceMetrics("jobs");
  const pressure = measureAdmission(admission({ total: 8, perCell: 8, perWorkspace: 8 }), 5);
  const readers = new Set<string>();
  let reads = 0;
  const checks: string[] = [];
  const host: Host = {
    store, issuer: ISSUER, jwks: w.jwks, lookup: () => null, erase() {},
    ...(modern ? { mcp: mcp20260728 } : {}),
    onService: meter.onService, admission: pressure,
    permit(tx, { principal, action }) {
      if (!action) return true;
      if (action.target !== urn) return false;
      readers.add(principal.kind);
      checks.push(principal.kind);
      if (principal.kind === "agent" && tx.get("app/deny")) return false;
      return principal.kind === "person" ? principal.id === member.userId : principal.id === agentId;
    },
    read(tx, target) {
      expect(target).toEqual({ orgId, installationId, urn });
      reads++;
      return JSON.parse(tx.get("app/latest")!);
    },
  };
  const service = createService(host);
  const address = new URL(jobs.manifest.mcp.url).host;
  w.appsByHost[address] = service.fetch;
  const clients: Gateway[] = [];
  for (const token of [key, agent.access_token]) {
    const client = await connectGateway({
      token, slug: "acme", mode: "all", ...(modern ? { mcp: mcp20260728 } : {}),
      fetch: (url, init) => w.gateway.fetch(new Request(url, init)),
    });
    clients.push(client);
    const result = await readJob(client, urn);
    expect(result).toMatchObject({
      kind: "result", untrusted: { app: jobs.manifest.id, tool: "status" },
      value: { urn, state: "succeeded", version: 7 },
    });
    expect(JSON.stringify(result)).not.toContain("private details");
    expect(JSON.stringify(result)).not.toContain(installationId);
  }
  expect(reads).toBe(2);
  expect([...readers]).toEqual(["person", "agent"]);
  expect(meter.stats()).toMatchObject({ outstanding: 0, reserved: 0, dropped: 0 });
  expect(pressure.snapshot().active).toBe(0);

  // Keep each gateway call intact. Only the grouping timer is advanced
  // after both authenticated, admitted calls are waiting at the local app.
  const grouped = createService({ ...host, grouping: { groupReads, size: 4, capacity: 8, waitMs: 5 } });
  w.appsByHost[address] = grouped.fetch;
  for (const withdraw of [false,true]) {
    vi.useFakeTimers({ toFake: ["setTimeout","clearTimeout"] });
    try {
      checks.length = 0;
      let complete = 0;
      const pair = Promise.all(clients.map(client => readJob(client, urn).finally(() => complete++)));
      const limit = performance.now()+5000;
      while (complete+grouped.reads!.stats().waiting<2 && performance.now()<limit) await turn();
      expect(grouped.reads!.stats()).toMatchObject({ groups: 1, waiting: 2, inFlight: 0 });
      expect(pressure.snapshot().active).toBe(2);
      expect([...checks].sort()).toEqual(["agent","person"]);
      if (withdraw) store.transaction(tx => {
        tx.put("app/deny","agent");
        tx.put("app/latest", JSON.stringify({ ...JSON.parse(tx.get("app/latest")!), version: 8 }));
      });
      vi.advanceTimersByTime(5);
      const [person, delegated] = await pair;
      const result = {
        kind: "result", untrusted: { app: jobs.manifest.id, tool: "status" },
        value: { urn, state: "succeeded", version: withdraw ? 8 : 7 },
      };
      expect(person).toMatchObject(result);
      expect(delegated).toMatchObject(withdraw ? { kind: "tool_error", code: "forbidden" } : result);
      expect(JSON.stringify([person,delegated])).not.toContain("private details");
      expect(JSON.stringify([person,delegated])).not.toContain(installationId);
      expect(checks.sort()).toEqual(["agent","agent","person","person"]);
      expect(reads).toBe(withdraw ? 4 : 3);
      expect(pressure.snapshot().active).toBe(0);
      expect(meter.stats()).toMatchObject({ outstanding: 0, reserved: 0, dropped: 0 });
    } finally { vi.useRealTimers(); }
  }
  grouped.reads!.close();
}
