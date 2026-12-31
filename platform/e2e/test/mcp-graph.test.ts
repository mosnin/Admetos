import { describe, expect, it } from "vitest";
import { createLocalJWKSet, decodeJwt, type JSONWebKeySet } from "jose";
import {
  EVENTS_AUDIENCE, MCP_GRAPH_AUDIENCE, MCP_GRAPH_TTL_SECONDS, MCP_ORIGIN, McpGraphPermit,
  type McpGraphTool,
} from "@admetos/contracts";
import { admetosVerifier, createEvent, memoryProvider } from "@admetos/sdk";
import { ISSUER, manifest, org, register, setup } from "@admetos/accounts/test/helpers.js";
import { createApp, type QueueMessage } from "@admetos/events/src/app.js";
import { graphStatements } from "@admetos/events/src/graph.js";
import { testD1 } from "@admetos/events/test/d1.js";
import { httpAccounts } from "@admetos/mcp/src/accounts.js";
import { createGateway, gatewayTokenVerifier } from "@admetos/mcp/src/gateway.js";
import { httpGraph } from "@admetos/mcp/src/graph.js";
import { memoryPolicy } from "@admetos/mcp/src/policy.js";

const keyUrn = "urn:admetos:operate:task:release";
const secretUrn = "urn:admetos:operate:task:private";
const nextUrn = "urn:admetos:drive:doc:checklist";
const bus = "https://events.example.org";
type Json = Record<string, unknown>;

// Three real HTTP handlers, local JWKS, Accounts SQLite and the bus D1
// migrations. No network, no acceptance of a pre-decoded identity.
async function world(cleanup: (close: () => void) => void) {
  const env = await setup();
  cleanup(() => { env.sqlite.close(); });
  const acme = await org(env, "acme");
  const client = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const jwks = createLocalJWKSet(await (await env.app.request(ISSUER + "/.well-known/jwks.json")).json() as JSONWebKeySet);
  const subject = { issuer: ISSUER, jwks };
  const verify = admetosVerifier({ ...subject, audience: [EVENTS_AUDIENCE, MCP_GRAPH_AUDIENCE] });
  const { d1, raw } = testD1();
  cleanup(() => raw.close());
  const unused = async (): Promise<never> => { throw Error("Unexpected dependency"); };
  const events = createApp({
    db: d1, queue: { send: unused, sendBatch: unused } as unknown as Queue<QueueMessage>,
    realtime: memoryProvider(), verify: (t, req) => verify.verifyAccessToken(t, [], req),
    secretKey: unused, installations: { grant: unused, removedGrant: unused },
  });
  async function publish(subject: string, title: string, extra: Json = {}, orgid = acme.id) {
    const app = subject.split(":")[2]!;
    const e = createEvent({
      source: "adm://" + app, type: `com.admetos.${app}.item.created`, orgid,
      actortype: "user", actorid: acme.owner.id, subject,
      data: { object: { is: "work", state: "open", title }, ...extra },
    });
    const stmts = graphStatements(d1, e, app, Date.now());
    expect(stmts.length).toBeGreaterThan(0);
    await d1.batch(stmts);
  }
  await publish(nextUrn, "Rollout checklist");
  await publish(secretUrn, "Confidential plan", { audience: { principals: [acme.owner.id] } });
  await publish(keyUrn, "Release review", { links: [
    { rel: "mentions", urn: secretUrn, title: "Confidential plan" },
    { rel: "mentions", urn: nextUrn },
  ] });
  await publish(keyUrn, "Another workspace", {}, "org_other123456");

  const permits: McpGraphPermit[] = [];
  const reads: { req: Request; status: number }[] = [];
  const accounts = httpAccounts({
    issuer: ISSUER, clientId: client.clientId, clientSecret: client.clientSecret!, requireAccessVersion: true,
    async fetch(input, init) {
      const form = new URLSearchParams(String(init?.body));
      if (form.get("resource") === MCP_GRAPH_AUDIENCE) {
        permits.push(McpGraphPermit.parse(JSON.parse(form.get("admetos_mcp")!)));
      }
      return env.app.request(String(input), init);
    },
  });
  const graph = httpGraph({
    eventsUrl: bus,
    async fetch(input, init) {
      const req = new Request(input, init);
      const res = await events.request(req);
      reads.push({ req, status: res.status });
      return res;
    },
  });
  const gateway = createGateway({
    origin: MCP_ORIGIN, issuer: ISSUER, verify: gatewayTokenVerifier(subject), accounts, graph,
    fetch: unused, resolve: unused, enterprise: true, policy: memoryPolicy(), log: () => undefined,
  });
  const browser = acme.owner.browser;
  async function mint(scope: string) {
    const form = new URLSearchParams({ name: "Local graph", org: "acme", days: "1", selection: "inherit", scope });
    const minted = await browser.fetch("/mcp-keys", {
      method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    const key = /value="(amk_[A-Za-z0-9]+)"/.exec(await minted.text())?.[1];
    expect(key).toBeTruthy();
    return key!;
  }
  const key = await mint("events:read");
  let id = 0;
  async function invoke(name: McpGraphTool, args: Json = { urn: keyUrn }, bearer = key) {
    const res = await gateway.fetch(new Request(MCP_ORIGIN + "/acme", {
      method: "POST", headers: {
        "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + bearer,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }),
    }));
    expect(res.status).toBe(200);
    const reply = await res.json() as { result?: { isError?: boolean; structuredContent?: Json } };
    expect(reply.result, JSON.stringify(reply)).toBeDefined();
    expect(JSON.stringify(reply)).not.toMatch(/Confidential plan|Another workspace|amk_|eyJhb/);
    return reply.result!;
  }
  const keyId = (env.sqlite.prepare("select id from mcpAccessKey").get() as { id: string }).id;
  const target = "key:" + keyId;
  const save = (target: string, revision: number, tools: string[], intent = "save") => {
    const form = new URLSearchParams({ org: "acme", target, preset: "custom", revision: String(revision), intent });
    for (const tool of tools) form.append("graph", tool);
    return browser.fetch("/mcp-permissions", {
      method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
  };
  const current = async () => {
    const res = await browser.fetch("/mcp-permissions/current?org=acme&target=" + encodeURIComponent(target));
    expect(res.status).toBe(200);
    return res.text();
  };
  return { acme, browser, env, events, invoke, mint, permits, reads, target, current, save };
}

describe("one gateway credential through Accounts and the Events graph", () => {
  it("applies partial choices to an existing key, live reviews and the next exchange without a reconnect", async ({ onTestFinished }) => {
    const w = await world(onTestFinished);
    const object = "admetos_object", related = "admetos_related", brief = "admetos_brief", fitness = "admetos_fitness";
    const preview = await w.save(w.target, 0, [fitness, object], "preview");
    expect(preview.status).toBe(200);
    const html = await preview.text();
    expect(html).toContain("Workspace graph · On → 2 of 4");
    expect(html).toContain("Graph after · Record cards, Agent fitness");
    expect((await w.invoke(brief)).isError).not.toBe(true);
    expect((await w.save(w.target, 0, [fitness, object])).status).toBe(200);
    const first = await w.current();
    expect(first).toContain("Graph reads · Record cards, Agent fitness");
    expect(first).toContain("admetos_object · admetos_fitness");
    for (const invalid of [[object, object], ["on", object], ["on"], ["admetos_search"], [""]]) {
      expect((await w.save(w.target, 1, invalid)).status).toBe(400);
    }
    expect((await w.save(w.target, 0, [brief])).status).toBe(409);
    const before = w.reads.length;
    for (const denied of [brief, related] as const) {
      expect((await w.invoke(denied)).isError).toBe(true);
    }
    expect(w.reads.length).toBe(before);
    expect((await w.invoke(object)).isError).not.toBe(true);
    expect((await w.invoke(fitness, {})).isError).not.toBe(true);
    const swap = await w.save(w.target, 1, [related, object], "preview");
    const changes = await swap.text();
    expect(changes).toContain("Graph before · Record cards, Agent fitness");
    expect(changes).toContain("Graph after · Record cards, Linked records");
    expect(changes).toContain("Graph access includes data across apps");
    expect((await w.save("workspace", 0, [related, brief, fitness])).status).toBe(200);
    expect((await w.save("me", 0, [related, fitness])).status).toBe(200);
    expect((await w.current())).toContain("Graph reads · Agent fitness");
    expect((await w.invoke(object)).isError).toBe(true);
    expect((await w.invoke(fitness, {})).isError).not.toBe(true);
    // Stale child selection must not claim a newly forbidden parent read.
    expect((await w.save(w.target, 1, [object, related])).status).toBe(400);
    expect((await w.save(w.target, 1, [related])).status).toBe(200);
    expect((await w.invoke(fitness, {})).isError).toBe(true);
    expect((await w.invoke(related)).isError).not.toBe(true);
    const last = w.reads.length;
    expect((await w.save("workspace", 1, [brief])).status).toBe(200);
    for (const tool of [brief, object, related, fitness] as const) expect((await w.invoke(tool)).isError).toBe(true);
    expect(w.reads).toHaveLength(last);
    expect(await w.current()).not.toContain("Graph reads ·");
  }, 30_000);

  it("binds all four reads with machine visibility, one exchange per tool and one grant shared by both halves of a brief", async ({ onTestFinished }) => {
    const w = await world(onTestFinished);
    const object = await w.invoke("admetos_object");
    expect(object.structuredContent).toMatchObject({ urn: keyUrn, card: { title: "Release review" } });
    const links = await w.invoke("admetos_related");
    expect(links.structuredContent).toMatchObject({ outgoing: [{ urn: nextUrn }], incoming: [] });
    const brief = await w.invoke("admetos_brief");
    expect(brief.isError, JSON.stringify(brief)).not.toBe(true);
    expect(JSON.stringify(brief)).toContain("Release review");
    expect(JSON.stringify(brief)).not.toContain(secretUrn);
    const fitness = await w.invoke("admetos_fitness", { days: 7, limit: 5 });
    expect(fitness.structuredContent).toMatchObject({ days: 7, agents: [] });
    expect(w.permits.map(p => p.tool)).toEqual(["admetos_object", "admetos_related", "admetos_brief", "admetos_fitness"]);
    expect(w.reads.map(r => r.status)).toEqual([200, 200, 200, 200, 200]);
    const grants = new Set();
    for (const [i, { req }] of w.reads.entries()) {
      const raw = req.headers.get("authorization")!.slice(7);
      grants.add(raw);
      const claims = decodeJwt(raw);
      expect(claims).toMatchObject({
        aud: MCP_GRAPH_AUDIENCE, sub: "mcp", scope: "events:read", org: { id: w.acme.id, role: "app" },
        admetos_mcp: w.permits[[0, 1, 2, 2, 3][i]!],
      });
      expect(claims.exp! - claims.iat!).toBeLessThanOrEqual(MCP_GRAPH_TTL_SECONDS);
      expect(JSON.stringify(claims)).not.toContain(w.acme.owner.id);
      const other = await w.events.request(bus + "/v1/events", { headers: req.headers });
      expect(other.status).toBe(401);
    }
    expect(grants.size).toBe(4);
    // The signed-in owner is a named reader. The gateway is not.
    expect((await w.invoke("admetos_object", { urn: secretUrn })).isError).toBe(true);
    expect(w.reads.at(-1)?.status).toBe(404);
    const withoutScope = await w.mint("context:read");
    expect((await w.invoke("admetos_object", { urn: keyUrn }, withoutScope)).isError).toBe(true);
    expect(w.reads).toHaveLength(6);
  }, 30_000);
});
