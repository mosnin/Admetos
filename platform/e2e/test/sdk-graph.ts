import { expect } from "vitest";
import { ISSUER } from "@admetos/accounts/test/helpers.js";
import type { Installation } from "@admetos/accounts/src/installations.js";
import { MCP_AUDIENCE, RECORD_VIEW_PATH, UNTRUSTED_INPUT_META, type EventEnvelope } from "@admetos/contracts";
import type { AgentReview } from "@admetos/sdk/agent";
import { createEvent } from "@admetos/sdk/events";
import { connectGateway } from "@admetos/sdk/gateway";
import { workspaceGraph } from "@admetos/sdk/graph";
import { mcp20260728 } from "@admetos/sdk/mcp";
import { memoryStore } from "@admetos/sdk/storage";
import {
  linkedAccess, linkedNotes, linkedService, linkedPublisher, draftFromTask,
} from "../../packages/conformance/templates/notes/src/graph.js";
import type { DemoWorld } from "./demo.test.js";

interface Scenario {
  modern: boolean;
  bus: string;
  orgId: string;
  agentId: string;
  product: Awaited<ReturnType<DemoWorld["register"]>>;
  installation: Installation;
  withdraw(): Promise<void>;
}

export async function linkedExample(w: DemoWorld, s: Scenario) {
  const { orgId, agentId, product, installation } = s;
  const mcp = s.modern ? mcp20260728 : undefined;
  const task = "urn:admetos:operate:task:launch";
  const note = "urn:admetos:fieldnotes:note:followup";
  const hidden = "urn:admetos:operate:task:draft";
  const alias = "urn:admetos:operate:task:aka";
  const sibling = "urn:admetos:operate:task:other";
  const pair = { orgId, agentId, note, task };
  const store = memoryStore();
  store.transaction(tx => {
    linkedAccess.install(tx, { orgId, accountsId: installation.id, scopes: installation.scopes, expectedRevision: 0 });
    expect(linkedAccess.admitAgent(tx, orgId, agentId)).toBe(true);
  });
  const service = linkedService(pair, { store, issuer: ISSUER, jwks: w.jwks, mcp });
  w.appsByHost[new URL(linkedNotes.manifest.mcp.url).host] = service.fetch;
  const published: EventEnvelope[] = [];
  const publisher = linkedPublisher({
    store, issuer: ISSUER, eventsUrl: s.bus, clientId: product.clientId, clientSecret: product.clientSecret!,
    fetch: async (url, init) => {
      if (String(url).startsWith(ISSUER + "/")) return w.accountsFetch(url, init);
      if (String(url) !== s.bus + RECORD_VIEW_PATH) throw new Error("Expected an explicit record view");
      published.push(...JSON.parse(String(init?.body)).events);
      return w.busFetch(url, init);
    },
    onRequest() {},
  });
  const publish = (subject: string, title: string, extra: Record<string, unknown> = {}) =>
    w.publishAs(w.operate, orgId, createEvent({
      source: "adm://operate", type: "com.admetos.operate.task.updated", subject, orgid: orgId,
      actortype: "system", actorid: "operate", data: { object: { is: "work", title, state: "open" }, ...extra },
    }));
  // The bus reads as the gateway's machine, never as this particular agent.
  await publish(hidden, "Private draft", { audience: { principals: [agentId] } });
  await publish(sibling, "Other work");
  await publish(task, "Schedule rehearsal", { links: [
    { rel: "about", urn: sibling }, { rel: "about", urn: hidden, title: "Private hint" },
    { rel: "part_of", urn: sibling },
  ] });
  const token = (await w.governMints("acme", MCP_AUDIENCE)).access_token;
  const requests: string[] = [];
  const labels: unknown[] = [];
  let lose = false;
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const { params } = JSON.parse(String(init?.body));
    const response = await w.gateway.fetch(new Request(url, init));
    if (params?.name) requests.push(params.name);
    if (params?.name === "fieldnotes_save") labels.push(params._meta?.[UNTRUSTED_INPUT_META]);
    if (lose && params?.name === "admetos_object") throw new Error("lost Graph response");
    return response;
  };
  const options = { slug: "acme", token, fetch, mcp, onRequest() {} };
  const client = await connectGateway({ ...options, mode: "all" });
  const reader = workspaceGraph(client, { issuer: ISSUER });
  expect((await reader.object(task)).value.card.title).toBe("Schedule rehearsal");
  for (const unavailable of [hidden, note]) {
    await expect(reader.object(unavailable)).rejects.toMatchObject({ code: "unavailable", sent: true });
    await expect(reader.brief(unavailable)).rejects.toMatchObject({ code: "unavailable", sent: true });
  }
  const first = await reader.related(task, { limit: 1 });
  expect(first.value.outgoing).toMatchObject([{ urn: sibling, rel: "about", card: { title: "Other work" } }]);
  expect(first.value.incoming).toEqual([]);
  expect(first.more.incoming).toBeUndefined();
  expect(first.more.outgoing).toBeTypeOf("function");
  // The continuation observes a change to the linked card without losing its position.
  await publish(sibling, "Updated work");
  const next = await first.more.outgoing!();
  expect(next.value.outgoing).toMatchObject([{ urn: sibling, rel: "part_of", card: { title: "Updated work" } }]);
  expect(next.more).toEqual({});
  lose = true;
  const before = requests.length;
  await expect(reader.object(task)).rejects.toMatchObject({ code: "unavailable", sent: true });
  expect(requests.length).toBe(before + 1);
  lose = false;

  const text = "Reserve the rehearsal room";
  const reviews: AgentReview[] = [];
  const intent = { requestId: "example-1", version: 0 };
  const host = { ...options, issuer: ISSUER, jwks: w.jwks, token: () => token,
    durationMs: 15_000, catalogCheck: "page" as const, store: memoryStore() };
  const turn = await draftFromTask(pair, host, intent, (draft, review) => {
    reviews.push(review);
    return draft === text;
  });
  expect(JSON.parse(turn.context!.content)).toEqual({
    untrusted: true, hasAliases: false, truncated: false, data: { kind: "work", title: "Schedule rehearsal" },
  });
  const offer = turn.offer(["save"]);
  const tool = offer.tools[0]!;
  const { step } = tool.inputSchema.properties as { step: { enum: [string] } };
  const proposal = await offer.respond([{ name: tool.name, id: "proposal", arguments: { step: step.enum[0], value: { text } } }]);
  expect(proposal).toMatchObject({ kind: "write", submission: { kind: "attempted", outcome: { kind: "result",
    value: { principal: { kind: "agent", id: agentId }, version: 1 } } } });
  expect(reviews).toMatchObject([{ brief: { urn: task, id: task }, action: { target: note }, untrusted: { tool: "admetos_brief" } }]);
  expect(labels).toEqual([reviews[0]!.brief!.untrusted]);
  expect(await client.call(linkedNotes, "get", { urn: note })).toMatchObject({ kind: "result", value: { value: { text } } });
  // The record is committed. Other products cannot see it before publication.
  await expect(reader.object(note)).rejects.toMatchObject({ code: "unavailable" });
  expect(await publisher.drain()).toMatchObject({ sent: 1 });
  expect(published).toMatchObject([{ subject: note, data: { revision: 1, visibility: "workspace",
    object: { title: "Task follow-up" }, links: [{ rel: "from", urn: task }] } }]);
  expect(JSON.stringify(published)).not.toContain(text);
  const card = await reader.object(note);
  expect(card.value.card).toEqual({ is: "document", title: "Task follow-up" });
  const around = await reader.brief(task);
  expect(around.value.neighbours.map(n => n.urn)).toEqual([note, sibling]);
  expect(around.value.links).toContainEqual([note, "from", task]);
  for (const omitted of [text, hidden, "Private draft", "Private hint"]) expect(JSON.stringify(around)).not.toContain(omitted);

  await publish(alias, "Other name", { links: [{ rel: "same_as", urn: task }] });
  expect((await reader.object(task)).value.card.title).toBe("Schedule rehearsal");
  expect((await reader.brief(task)).value).toMatchObject({ urn: task, id: alias, alsoKnownAs: [task] });
  await expect(draftFromTask(pair, host, { version: 1, requestId: "example-2" }, () => false))
    .rejects.toMatchObject({ code: "precondition_failed" });
  expect(labels).toHaveLength(1);
  expect(w.graphReads.length).toBeGreaterThan(10);
  for (const record of w.graphReads) expect(record).toEqual({ app: "mcp", scope: "events:read", role: "app", orgId });
  const reached = w.graphReads.length;
  await s.withdraw();
  // The original signed credential still exists. New reads including a saved cursor need a live grant.
  await expect(reader.object(task)).rejects.toMatchObject({ code: "unavailable" });
  await expect(first.more.outgoing!()).rejects.toMatchObject({ code: "unavailable" });
  expect(w.graphReads).toHaveLength(reached);
}
