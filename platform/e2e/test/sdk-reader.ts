import { expect } from "vitest";
import { mintAccessKey } from "@admetos/accounts/src/access-keys.js";
import type { Installation } from "@admetos/accounts/src/installations.js";
import { ISSUER } from "@admetos/accounts/test/helpers.js";
import { MCP_AUDIENCE, formatUrn } from "@admetos/contracts";
import { connectGateway } from "@admetos/sdk/gateway";
import { serviceMetrics, measureAdmission } from "@admetos/sdk/metrics";
import { admission } from "@admetos/sdk/geometry";
import { mcp20260728 } from "@admetos/sdk/mcp";
import { memoryStore } from "@admetos/sdk/storage";
import { jobs, readJob } from "../../packages/conformance/templates/read/src/contract.js";
import { access, createService } from "../../packages/conformance/templates/read/src/server.js";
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
  const service = createService({
    store, issuer: ISSUER, jwks: w.jwks, lookup: () => null, erase() {},
    ...(modern ? { mcp: mcp20260728 } : {}),
    onService: meter.onService, admission: pressure,
    permit(_tx, { principal, action }) {
      if (!action) return true;
      if (action.target !== urn) return false;
      readers.add(principal.kind);
      return principal.kind === "person" ? principal.id === member.userId : principal.id === agentId;
    },
    read(tx, target) {
      expect(target).toEqual({ orgId, installationId, urn });
      reads++;
      return JSON.parse(tx.get("app/latest")!);
    },
  });
  w.appsByHost[new URL(jobs.manifest.mcp.url).host] = service.fetch;
  for (const token of [key, agent.access_token]) {
    const client = await connectGateway({
      token, slug: "acme", mode: "all", ...(modern ? { mcp: mcp20260728 } : {}),
      fetch: (url, init) => w.gateway.fetch(new Request(url, init)),
    });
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
}
