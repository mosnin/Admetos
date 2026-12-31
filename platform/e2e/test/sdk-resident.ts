import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { memoryPolicy } from "@admetos/mcp/src/policy.js";
import type { Installation } from "@admetos/accounts/src/installations.js";
import { ISSUER } from "@admetos/accounts/test/helpers.js";
import {
  ACCOUNTS_EVENT_TYPES, accountsUrn, IDEMPOTENCY_META, MCP_AUDIENCE, MCP_ORIGIN, RESIDENT_EVENT_TYPES, effectKey, federatedToolName, formatUrn,
} from "@admetos/contracts";
import { groupReads } from "@admetos/sdk/reads";
import { memoryStore } from "@admetos/sdk/storage";
import { createEvent } from "@admetos/sdk/events";
import { mcp20260728 } from "@admetos/sdk/mcp";
import { jobs } from "../../packages/conformance/templates/read/src/contract.js";
import { access, createService } from "../../packages/conformance/templates/read/src/server.js";
import {
  ResidentHost, memoryAlarms, memoryFloor, memoryStore as residentStore, mcpGateway, residentReads, type HostDeps, type Person,
} from "../../packages/residents/src/index.js";
import type { DemoWorld } from "./demo.test.js";

const recoveryStops = ["model", "claim", "reply", "two successors"] as const;
const transportStops = ["transport", "recorded"] as const;
type Stop = typeof recoveryStops[number] | typeof transportStops[number];

const negatives = [
  "decline", "no-calls-left", "not-offered", "mixed", "unknown", "malformed", "old-step", "change-target",
  "host-denied", "paused", "revoked", "gateway-denied", "held", "missing", "wrong-record", "lost", "unreadable",
] as const;
type Negative = typeof negatives[number];
function report(name: string, data: unknown) {
  const path = process.env.ADMETOS_RESIDENT_REPORTS;
  if (path) writeFileSync(join(path, name + ".json"), JSON.stringify(data, null, 2) + "\n");
}

/** Compare the general gateway with a one-record, state-only view of the same product. */
export async function residentExample(
  w: DemoWorld, installation: Installation, agentId: string, mode: "general" | "projected" | "per-request",
  stop?: Stop, control?: Negative,
) {
  const narrow = mode !== "general";
  const mcp = mode === "per-request" ? mcp20260728 : undefined;
  const orgId = installation.organizationId;
  const { userId } = w.env.sqlite.prepare("select userId from member where organizationId = ? and role = 'owner'")
    .get(orgId) as { userId: string };
  const owner: Person = { kind: "person", sub: userId, role: "owner" };
  const name = federatedToolName(jobs.manifest.id, "status");
  const urn = formatUrn(jobs.manifest.id, "job", control ?? "forecast");
  const another = formatUrn(jobs.manifest.id, "job", "other");
  let permitChecks = 0, comparisons = 0, requests = 0, descriptions = 0, sensitive = 0, otherCalls = 0;
  let previousStep: string | undefined, reused = false;
  const policy = memoryPolicy({ rule({ action }) {
    if (action.tool === "status") {
      if (control === "gateway-denied") return { decision: "deny", reasons: [{ code: "policy.denied" }] };
      if (control === "held") return { decision: "require_approval", reasons: [{ code: "policy.requires_approval" }] };
    }
  } });
  if (control) w.policy.decide = policy.decide;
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
    ...(mode === "general" ? {} : { grouping: { groupReads, waitMs: 0, capacity: 8 } }),
    mcp, store: source, issuer: ISSUER, jwks: w.jwks, lookup: () => null, erase() {},
    permit: (_tx, { action, principal }) => principal.kind === "agent" &&
      principal.id === agentId && (!action || action.target === urn),
    read(tx) {
      reads++;
      if (control === "missing") return null;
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
  let clock = Date.now(), releases = 0;
  const successors: boolean[] = [], terminal: string[] = [];
  async function takeOver() {
    clock += 11 * 60_000;
    successors.push(...await Promise.all(Array.from({ length: stop === "two successors" ? 2 : 1 },
      () => new ResidentHost(deps).recover(id))));
  }
  const save = store.casEffect;
  store.casEffect = async (entry, from, count) => {
    const ok = await save(entry, from, count);
    if (ok && ((entry.state === "sending" && stop === "claim") || (entry.state === "done" && stop === "recorded"))) {
      await takeOver();
    }
    return ok;
  };
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const request = new Request(url, init);
    const message = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const call = message?.method === "tools/call" && message.params.name === name;
    if (call) requests++;
    else if (message?.method === "tools/call") {
      if (message.params.name === "admetos_describe") descriptions++;
      else otherCalls++;
    }
    if (call && stop === "transport" && !successors.length) await takeOver();
    const response = await w.gateway.fetch(request);
    if (call && reads) {
      if (control === "lost") throw new Error("Dropped read reply");
      if (control === "unreadable") return new Response("{", { headers: { "content-type": "application/json" } });
      if (control === "wrong-record") {
        const text = await response.text();
        return new Response(text.replaceAll(urn, another), { status: response.status, headers: response.headers });
      }
    }
    if ((stop === "reply" || stop === "two successors") && reads && !successors.length) await takeOver();
    return response;
  };
  const gateway = mcpGateway({ url: MCP_ORIGIN + "/acme/all", fetch });
  const fields: string[][] = [], outputs: string[] = [], charged: string[] = [];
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
          if ([urn, "internal-only", installation.id].some(s => wire.includes(s))) sensitive++;
        }
        if (stop === "model" && !successors.length) await takeOver();
        const props = status?.inputSchema.properties as { step?: { enum: string[] } } | undefined;
        const proposed: Record<string, unknown> = narrow ? { step: props?.step?.enum[0] } : { urn };
        if (control === "malformed") delete proposed.step;
        if (control === "change-target") proposed.urn = another;
        const toolCalls = [];
        if (control === "old-step" && fields.length === 2) {
          reused = !!previousStep && previousStep !== proposed.step;
          toolCalls.push({ name, id: "check-2", arguments: { step: previousStep } });
        }
        if (fields.length === 1 && control !== "decline") {
          previousStep = props?.step?.enum[0];
          if (control === "revoked") source.transaction(tx => {
            access.apply(tx, createEvent({
              source: "adm://accounts", type: ACCOUNTS_EVENT_TYPES.agentRevoked, orgid: orgId,
              subject: accountsUrn("agent", agentId), actortype: "system", actorid: "accounts",
              data: { org: orgId, agentId, by: userId },
            }));
          });
          if (control === "paused") await manager.transition(id, orgId, "pause", owner);
          if (status || control === "no-calls-left" || control === "not-offered") {
            toolCalls.push({ name: control === "unknown" || control === "old-step" ? "jobdesk_cancel" : name, id: "check-1", arguments: proposed });
          }
          if (control === "mixed") toolCalls.push({ name: "remember", id: "note-2", arguments: { notes: "no" } });
        }
        return { text: "", toolCalls, usage: { inputTokens: 10, outputTokens: 1 } };
      },
    },
    prices: { "offline/analyst": { input: 100_000, output: 100_000 } },
    wallet: {
      hold: async () => ({ id: "held" }), capture: async ({ idempotencyKey }) => { charged.push(idempotencyKey); },
      release: async () => { releases++; },
    },
    bus: { async publish(_org, events) {
      for (const e of events) if (e.type === RESIDENT_EVENT_TYPES.turnCompleted || e.type === RESIDENT_EVENT_TYPES.turnFailed) {
        terminal.push((e.data as { outcome: string }).outcome);
      }
    } },
  };
  const manager = new ResidentHost(deps);
  const draft = await manager.create(orgId, owner, {
    name: "Forecast reader", owner: { kind: "person", sub: userId }, instructions: "Check the forecast.",
    model: { via: "admetos", model: "offline/analyst" }, tools: [control === "not-offered" ? "unrelated_status" : name],
    wakes: [{ kind: "event", type: "com.admetos.operate.task.completed" }],
    ...(narrow && { budget: { turnsPerDay: 1, microsPerDay: 1_000, stepsPerTurn: control === "old-step" ? 3 : 2, toolCallsPerTurn: control === "no-calls-left" ? 0 : 1 } }),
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
      permit(request) { permitChecks++; return control !== "host-denied" && request.action.target === urn && request.action.effect === "read"; },
      accept(request, value) { comparisons++; return request.action.target === value.urn; },
    }),
  }) : manager;
  const wake = createEvent({
    source: "adm://operate", type: "com.admetos.operate.task.completed", orgid: orgId,
    subject: "urn:admetos:operate:task:trigger", actortype: "user", actorid: userId, data: {},
  });
  expect(await host.deliver(orgId, wake)).toBe(1);
  await host.alarm(id);
  // A redelivery of the same wake cannot start another turn.
  expect(await host.deliver(orgId, wake)).toBe(0);
  await host.alarm(id);
  const turns = await store.turns(id, 2);
  expect(turns).toHaveLength(1);
  const [turn] = turns;
  const record = (await store.get(id))!;
  const effects = await store.effects(turn!.id);
  expect(sensitive).toBe(0);
  expect(otherCalls).toBe(0);
  expect(charged.length).toBe(new Set(charged).size);
  if (stop) return {
    stop, reads, charges: charged.length, releases, winners: successors.filter(Boolean).length,
    modelResults: outputs.length, state: turn!.state, terminal, turns: record.turnsToday,
    steps: turn!.steps, cost: turn!.micros, recorded: record.microsToday, effects: effects.map(e => e.state),
  };
  if (control) {
    if (control === "old-step") expect(reused).toBe(true);
    expect(record.memory).toBe("");
    expect(releases).toBe(1);
    expect(terminal).toEqual([turn!.state]);
    expect(record.microsToday).toBe(turn!.micros);
    expect(charged.length).toBe(turn!.steps);
    const attached = markers.every(m => m.key && m.state === "sending" && effects.some(e => e.key === m.key));
    expect(attached).toBe(true);
    const result = {
      control, state: turn!.state, offered: fields[0]?.length ?? 0, descriptions, permitChecks, requests,
      policy: policy.requests.length, productCalls: markers.length, reads, comparisons, effects: effects.map(e => e.state),
      providerReplies: outputs.length, providerRecords: outputs.filter(m => m.includes('"state"')).length, sensitive,
    };
    return result;
  }
  expect(turn).toMatchObject({ state: "completed", toolCalls: 1, steps: 2 });
  const key = await effectKey(id, turn!.id, 0);
  expect(markers).toEqual([{ key, state: "sending" }]);
  expect(fields).toEqual(narrow ? [["step"], []] : [["urn"], ["urn"]]);
  expect(outputs).toHaveLength(1);
  expect(JSON.parse(outputs[0]!)).toEqual(narrow ? { untrusted: true, data: { state: "running" } } : { urn, version: 8, state: "running" });
  expect(await store.effects(turn!.id)).toEqual([expect.objectContaining({ key, tool: name, state: "done", result: outputs[0] })]);
  expect((await store.get(id))?.untrustedFrom).toEqual({ app: jobs.manifest.id, tool: "status" });
  expect(charged).toEqual([0, 1].map(step => `turn:${turn!.id}:step:${step}`));
  expect(terminal).toEqual(["completed"]);
  expect(releases).toBe(1);
  expect(reads).toBe(1);
  expect([descriptions, requests, permitChecks, comparisons]).toEqual([+narrow, 1, +narrow, +narrow]);
  report("visible-" + mode, {
    mode, fields, shown: Object.keys(narrow ? JSON.parse(outputs[0]!).data : JSON.parse(outputs[0]!)),
    descriptions, requests, reads, permitChecks, comparisons, effectAtProduct: markers[0]!.state, effectAtClose: effects[0]!.state,
    sourceMarked: true, charges: charged.length, releases, terminal,
  });
}

export async function residentRecovery(w: DemoWorld, installation: Installation, agentId: string, modern: boolean) {
  const results = [];
  for (const stop of [...recoveryStops, ...transportStops]) {
    const result = await residentExample(w, installation, agentId, modern ? "per-request" : "projected", stop);
    if (!result || !("stop" in result)) throw Error("Missing recovery result");
    results.push(result);
  }
  const suffix = modern ? "per-request" : "handshake";
  report(suffix, results.slice(0, recoveryStops.length));
  report("transport-" + suffix, results.slice(recoveryStops.length));
  for (const result of results) {
    const { stop } = result;
    expect(result, stop).toMatchObject({
      reads: stop === "model" || stop === "claim" ? 0 : 1,
      charges: stop === "model" ? 0 : 1, releases: 1, winners: 1, modelResults: 0,
      state: "indeterminate", terminal: ["indeterminate"], turns: 1, steps: stop === "model" ? 0 : 1,
      effects: stop === "model" ? [] : [stop === "recorded" ? "done" : "indeterminate"],
    });
    expect(result.recorded, stop).toBe(result.cost);
  }
}

export async function residentControls(
  w: DemoWorld, installation: Installation, agentId: string, modern: boolean, reset: () => void,
) {
  const results = [];
  for (const control of negatives) {
    reset();
    const result = await residentExample(w, installation, agentId, modern ? "per-request" : "projected", undefined, control);
    if (!result || !("control" in result)) throw Error("Missing control result");
    results.push(result);
  }
  report(modern ? "controls-per-request" : "controls-handshake", results);
  for (const result of results) {
    const { control } = result;
    const read = ["missing", "wrong-record", "unreadable", "lost"].includes(control);
    const sent = read || ["revoked", "gateway-denied", "held"].includes(control);
    const offered = !["not-offered", "no-calls-left"].includes(control);
    const unknown = ["wrong-record", "lost", "unreadable", "held"].includes(control);
    const pages = ["unknown", "old-step"].includes(control) ? 2 : Number(offered);
    const marked = sent || ["old-step", "malformed", "change-target", "host-denied"].includes(control);
    expect(result, control).toMatchObject({
      offered: Number(offered), descriptions: pages,
      permitChecks: +(sent || control === "host-denied"), requests: +sent,
      policy: +(sent && control !== "revoked"), productCalls: +read, reads: +read,
      providerRecords: 0, sensitive: 0, comparisons: +(control === "wrong-record"),
      effects: marked ? [unknown ? "indeterminate" : "failed"] : [],
      state: unknown ? "indeterminate" : control === "paused" ? "fenced" : "completed",
    });
  }
}
