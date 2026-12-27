import { expect } from "vitest";
import type { Installation } from "@admetos/accounts/src/installations.js";
import { ISSUER } from "@admetos/accounts/test/helpers.js";
import {
  IDEMPOTENCY_META, MCP_AUDIENCE, MCP_ORIGIN, effectKey, federatedToolName, formatUrn,
} from "@admetos/contracts";
import { memoryStore } from "@admetos/sdk/storage";
import { mcp20260728 } from "@admetos/sdk/mcp";
import { jobs } from "../../packages/conformance/templates/read/src/contract.js";
import { access, createService } from "../../packages/conformance/templates/read/src/server.js";
import {
  ResidentHost, memoryAlarms, memoryFloor, memoryStore as residentStore, mcpGateway, residentReads, type HostDeps, type Person,
} from "../../packages/residents/src/index.js";
import type { DemoWorld } from "./demo.test.js";

/** Compare the general gateway with a one-record, state-only view of the same product. */
export async function residentExample(
  w: DemoWorld, installation: Installation, agentId: string, mode: "general" | "projected" | "per-request",
) {
  const narrow = mode !== "general";
  const mcp = mode === "per-request" ? mcp20260728 : undefined;
  const orgId = installation.organizationId;
  const { userId } = w.env.sqlite.prepare("select userId from member where organizationId = ? and role = 'owner'")
    .get(orgId) as { userId: string };
  const owner: Person = { kind: "person", sub: userId, role: "owner" };
  const name = federatedToolName(jobs.manifest.id, "status");
  const urn = formatUrn(jobs.manifest.id, "job", "forecast");
  const source = memoryStore(), store = residentStore();
  source.transaction(tx => {
    const { installationId } = access.install(tx, {
      orgId, accountsId: installation.id, scopes: installation.scopes, expectedRevision: 0,
    });
    expect(access.admitAgent(tx, orgId, agentId)).toBe(true);
    tx.put("product/report", JSON.stringify({
      orgId, installationId, urn, state: "running", version: 8, log: "internal-only",
    }));
  });
  let reads = 0;
  const app = createService({
    mcp, store: source, issuer: ISSUER, jwks: w.jwks, lookup: () => null, erase() {},
    permit: (_tx, { action, principal }) => principal.kind === "agent" &&
      principal.id === agentId && (!action || action.target === urn),
    read(tx) {
      reads++;
      return JSON.parse(tx.get("product/report")!);
    },
  });
  const markers: { key?: string; state?: string }[] = [];
  w.appsByHost[new URL(jobs.manifest.mcp.url).host] = async (request) => {
    const body = await request.clone().json() as { method?: string; params?: { _meta?: Record<string, string> } };
    if (body.method === "tools/call") {
      const key = body.params?._meta?.[IDEMPOTENCY_META];
      markers.push({ key, state: key && (await store.getEffect(key))?.state });
    }
    return app.fetch(request);
  };
  const fetch: typeof globalThis.fetch = (url, init) => w.gateway.fetch(new Request(url, init));
  const gateway = mcpGateway({ url: MCP_ORIGIN + "/acme/all", fetch });
  const fields: string[][] = [], outputs: string[] = [], charged: string[] = [];
  const clock = Date.now();
  const deps: HostDeps = {
    store, gateway, alarms: memoryAlarms(), floor: memoryFloor(), clock: () => clock,
    principals: {
      provision: async () => ({ agentId }),
      token: async (workspace, agent) => {
        if (workspace !== orgId || agent !== agentId) throw Error("Wrong resident principal");
        return (await w.governMints("acme", MCP_AUDIENCE)).access_token;
      },
    },
    model: {
      async complete({ tools, messages }) {
        const status = tools.find(t => t.name === name);
        fields.push(Object.keys(status?.inputSchema.properties ?? {}));
        const last = messages.at(-1);
        if (last?.role === "tool") outputs.push(last.content);
        if (narrow) {
          const wire = JSON.stringify([messages, tools]);
          expect([urn, "internal-only", installation.id].some(s => wire.includes(s))).toBe(false);
        }
        const props = status?.inputSchema.properties as { step?: { enum: string[] } } | undefined;
        const proposed = narrow ? { step: props?.step?.enum[0] } : { urn };
        const toolCalls = fields.length === 1 && status ? [{ name, id: "check-1", arguments: proposed }] : [];
        return { text: "", toolCalls, usage: { inputTokens: 10, outputTokens: 1 } };
      },
    },
    prices: { "offline/analyst": { input: 100_000, output: 100_000 } },
    wallet: {
      hold: async () => ({ id: "held" }), capture: async ({ idempotencyKey }) => { charged.push(idempotencyKey); },
      release: async () => {},
    },
    bus: { publish: async () => {} },
  };
  const manager = new ResidentHost(deps);
  const draft = await manager.create(orgId, owner, {
    name: "Forecast reader", owner: { kind: "person", sub: userId }, instructions: "Check the forecast.",
    model: { via: "admetos", model: "offline/analyst" }, tools: [name], wakes: [],
    ...(narrow && { budget: { turnsPerDay: 1, microsPerDay: 1_000, stepsPerTurn: 2, toolCallsPerTurn: 1 } }),
  });
  if (!draft.ok) throw Error(draft.error);
  const { id } = draft.value;
  expect((await manager.transition(id, orgId, "activate", owner)).ok).toBe(true);
  const host = narrow ? new ResidentHost({
    ...deps,
    gateway: residentReads(jobs, {
      residentId: id, orgId, agentId, slug: "acme", issuer: ISSUER, jwks: w.jwks, fetch, mcp,
      durationMs: 15_000,
      tools: { status: { description: "Check whether the report is ready.", fixed: { urn }, accept: [], expose: ["state"] } },
      permit(request) { return request.action.target === urn && request.action.effect === "read"; },
      accept(request, value) { return request.action.target === value.urn; },
    }),
  }) : manager;
  expect(await host.summon(id, orgId, owner)).toMatchObject({ value: { queued: true } });
  await host.alarm(id);
  const [turn] = await store.turns(id, 2);
  expect(turn).toMatchObject({ state: "completed", toolCalls: 1, steps: 2 });
  const key = await effectKey(id, turn!.id, 0);
  expect(markers).toEqual([{ key, state: "sending" }]);
  expect(fields).toEqual(narrow ? [["step"], []] : [["urn"], ["urn"]]);
  expect(outputs).toHaveLength(1);
  expect(JSON.parse(outputs[0]!)).toEqual(narrow ? { untrusted: true, data: { state: "running" } } : { urn, version: 8, state: "running" });
  expect(await store.effects(turn!.id)).toEqual([expect.objectContaining({ key, tool: name, state: "done", result: outputs[0] })]);
  expect((await store.get(id))?.untrustedFrom).toEqual({ app: jobs.manifest.id, tool: "status" });
  expect(charged).toEqual([0, 1].map(step => `turn:${turn!.id}:step:${step}`));
  // A redelivery of the same wake cannot start another turn.
  expect(await host.summon(id, orgId, owner)).toMatchObject({ value: { queued: false } });
  await host.alarm(id);
  expect(await store.turns(id, 2)).toHaveLength(1);
  expect(reads).toBe(1);
}
