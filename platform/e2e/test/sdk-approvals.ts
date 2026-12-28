import { expect } from "vitest";
import { ISSUER } from "@admetos/accounts/test/helpers.js";
import type { Installation } from "@admetos/accounts/src/installations.js";
import { MCP_AUDIENCE } from "@admetos/contracts";
import { setAgentStatus } from "@admetos/accounts/src/agents.js";
import { memoryPolicy } from "@admetos/mcp/src/policy.js";
import { defineApp, serveApp } from "@admetos/sdk/app";
import { connectGateway } from "@admetos/sdk/gateway";
import { mcp20260728 } from "@admetos/sdk/mcp";
import { commitLog } from "@admetos/sdk/records";
import { memoryStore } from "@admetos/sdk/storage";
import { openNoteTurn, resumeNoteEdit } from "../../packages/conformance/templates/notes/src/agent.js";
import { notes } from "../../packages/conformance/templates/notes/src/contract.js";
import { noteHandlers, registry } from "../../packages/conformance/templates/notes/src/server.js";
import type { DemoWorld } from "./demo.test.js";

// Exercise both a local floor and an additional workspace rule.
export const heldNotes = defineApp({
  manifest: { ...notes.manifest, mcp: { url: notes.manifest.mcp.url } },
  tools: { ...notes.tools, sensitive: { ...notes.tools.save, policy: { ...notes.tools.save.policy, areas: ["billing"] } } },
});

interface Scenario { modern: boolean; orgId: string; agentId: string; installation: Installation }

export async function approvalExample(w: DemoWorld, { modern, orgId, agentId, installation }: Scenario) {
  const mcp = modern ? mcp20260728 : undefined;
  const store = memoryStore();
  store.transaction((tx) => {
    registry.install(tx, { orgId, accountsId: installation.id, scopes: installation.scopes, expectedRevision: 0 });
    registry.admitAgent(tx, orgId, agentId);
  });
  const allowed = noteHandlers({ store, current: registry.authorize });
  let saves = 0, sensitive = 0, posts = 0, lose = false;
  const service = serveApp(heldNotes, {
    issuer: ISSUER, jwks: w.jwks, mcp,
    authorize: (req) => store.transaction((tx) => registry.authorize(tx, req)),
    handlers: {
      ...allowed,
      save(ctx, input) { saves++; return allowed.save(ctx, input); },
      sensitive() { sensitive++; throw new Error("The app floor must refuse first"); },
    },
  });
  w.appsByHost[new URL(heldNotes.manifest.mcp.url).host] = service.fetch;
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const reply = await w.gateway.fetch(new Request(url, init));
    if (typeof init?.body === "string" && JSON.parse(init.body).params?.name === "admetos_approval") {
      posts++;
      if (lose) {
        lose = false;
        throw new Error("Lost the reply after the app committed");
      }
    }
    return reply;
  };
  let deny = false;
  w.policy.decide = memoryPolicy({ rule(req) {
    if (req.action.tool !== "save") return;
    if (deny) return { decision: "deny", reasons: [{ code: "policy.denied" }] };
    return { decision: "require_approval", reasons: [{ code: "policy.requires_approval" }] };
  } }).decide;
  const token = (await w.governMints("acme", MCP_AUDIENCE)).access_token;
  const host = {
    issuer: ISSUER, jwks: w.jwks, token: () => token, agentId, orgId, slug: "acme", fetch, mcp,
    durationMs: 10_000, catalogCheck: "page" as const, store: memoryStore(),
  };
  const client = await connectGateway({ mcp, token, fetch, slug: "acme", mode: "all" });
  const caller = { client, orgId, principal: { kind: "agent" as const, id: agentId }, store: host.store };
  const log = commitLog(heldNotes, caller);
  const urn = "urn:admetos:fieldnotes:note:held";
  const edit = (version: number, requestId: string) => ({ urn, requestId, version, value: { text: "Review " + requestId } });
  const vote = (id: string) => expect(w.decisions.vote(id, {
    principal: { kind: "person", id: "usr_admin0001", role: "admin" },
    decision: "approve", at: new Date().toISOString(),
  })).toBe("approved");
  async function propose(change: ReturnType<typeof edit>) {
    const turn = await openNoteTurn(host, change);
    const answer = await turn.submit("save", change, { expectedVersion: change.version, idempotencyKey: change.requestId });
    expect(answer).toMatchObject({ kind: "attempted", outcome: { kind: "pending_approval" } });
    expect(turn.status().phase).toBe("closed");
    const handle = log.lookup(urn, change.requestId)?.approval;
    if (!handle) throw new Error("Missing handle");
    expect(await log.inspect(urn, change.requestId)).toMatchObject({ kind: "held", hold: { id: handle, status: "pending" } });
    return handle;
  }
  const first = edit(0, "first");
  const held = await propose(first);
  expect(await resumeNoteEdit(host, first, () => { throw new Error("Too early"); }))
    .toMatchObject({ kind: "held", hold: { status: "pending" } });
  vote(held);
  expect(await resumeNoteEdit(host, first, () => false)).toMatchObject({ kind: "blocked", reason: "declined" });
  expect([posts, saves]).toEqual([0, 0]);
  const permit = (r: { hold: { id: string } }) => r.hold.id === held;
  expect(await resumeNoteEdit(host, first, permit)).toMatchObject({ kind: "confirmed", via: "resume", receipt: { version: 1 } });
  expect(await log.inspect(urn, first.requestId)).toMatchObject({ kind: "held", hold: { status: "finished" } });
  expect(await resumeNoteEdit(host, first, permit)).toMatchObject({ kind: "confirmed", via: "receipt", receipt: { version: 1 } });
  expect([posts, saves]).toEqual([1, 1]);

  const second = edit(1, "second");
  const waiting = await propose(second);
  vote(waiting);
  lose = true;
  const continueSecond = () => resumeNoteEdit(host, second, r => r.hold.id === waiting && r.expected.version === 2);
  expect(await continueSecond()).toMatchObject({ kind: "indeterminate" });
  expect(await continueSecond()).toMatchObject({ kind: "confirmed", via: "receipt", receipt: { version: 2 } });
  expect([posts, saves]).toEqual([2, 2]);

  const third = edit(2, "third");
  const changed = await propose(third);
  vote(changed);
  deny = true;
  expect(await resumeNoteEdit(host, third, r => r.hold.id === changed)).toMatchObject({ kind: "indeterminate" });
  expect(w.waitpoints.calls.get(changed)?.reason).toBe("policy_denied");
  expect(await log.inspect(urn, third.requestId)).toMatchObject({ kind: "held", hold: { status: "closed" } });
  expect([posts, saves]).toEqual([3, 2]);

  const fourth = edit(2, "sensitive");
  await log.submit("sensitive", fourth, { expectedVersion: 2 });
  const local = log.lookup(urn, fourth.requestId)!.approval!;
  vote(local);
  const result = await log.resume("sensitive", fourth, {
    expectedVersion: 2, receipt: { tool: "receipt", keyArgument: "requestId" }, permit: r => r.hold.id === local,
  });
  expect(result.kind).toBe("indeterminate");
  expect(w.waitpoints.calls.get(local)?.status).toBe("failed");
  expect([posts, saves, sensitive]).toEqual([4, 2, 0]);
  expect(await client.call(notes, "get", { urn })).toMatchObject({ kind: "result", value: { version: 2, value: second.value } });
  const renewed = await connectGateway({
    mcp, token: (await w.governMints("acme", MCP_AUDIENCE)).access_token, fetch, slug: "acme",
  });
  expect(await renewed.approval(held)).toMatchObject({ kind: "approval", state: { status: "executed" } });
  await setAgentStatus((await w.env.auth.$context).adapter, agentId, "revoked");
  for (const gateway of [client, renewed]) {
    await expect(gateway.approval(held)).rejects.toMatchObject({ code: "unauthenticated" });
    if (!gateway.recordHold) throw new Error("missing record observation");
    await expect(gateway.recordHold(held)).rejects.toMatchObject({ code: "unauthenticated" });
    expect(await gateway.resume(held)).toMatchObject({ kind: "refused", code: 401 });
    expect(await gateway.call(notes, "get", { urn })).toMatchObject({ kind: "refused", code: 401 });
  }
  expect([posts, saves, sensitive]).toEqual([6, 2, 0]);
  const persisted = JSON.stringify(host.store.snapshotForTests());
  for (const privateData of [token, "https://", first.value.text, second.value.text]) expect(persisted.includes(privateData)).toBe(false);
}
