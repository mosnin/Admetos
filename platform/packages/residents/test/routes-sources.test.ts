import { describe, expect, it } from "vitest";
import { WEBHOOK_SIGNATURE_HEADER, residentUrn } from "@admetos/contracts";
import { residentsClient } from "@admetos/sdk/agents";
import { createEvent } from "@admetos/sdk/events";
import { signWebhook } from "@admetos/sdk/webhooks";
import { ResidentHost, memoryAlarms, memoryFloor, memoryStore, residentRoutes, type Caller } from "../src/index.js";
import { EXTERNAL_EVENT_TYPES, MAX_SOURCE_AGENTS, a2aSource, anthropicSource, externalUrn, lettaSource, openaiSource, syncSource } from "../src/sources.js";

const ORG = "org_aaaaaaaa";
const SECRET = "whsec_test_only";

function app() {
  const host = new ResidentHost({
    store: memoryStore(),
    alarms: memoryAlarms(),
    floor: memoryFloor(),
    model: { complete: async () => ({ text: "", toolCalls: [], usage: { inputTokens: 0, outputTokens: 0 } }) },
    gateway: { listTools: async () => [], call: async () => ({ kind: "refused", message: "no" }) },
    wallet: { hold: async () => ({ id: "h" }), capture: async () => undefined, release: async () => undefined },
    principals: { provision: async () => ({ agentId: "agt_x1" }), token: async () => "tok" },
    bus: { publish: async () => undefined },
    prices: { "anthropic/m": { input: 1, output: 1 } },
    clock: () => Date.UTC(2026, 11, 8, 9),
  });
  const people: Record<string, Caller | "not_a_person"> = {
    ada: { kind: "person", sub: "usr_ada", role: "member", org: ORG },
    bob: { kind: "person", sub: "usr_bob", role: "member", org: ORG },
    app: "not_a_person",
  };
  const routes = residentRoutes({
    host: () => host,
    caller: async (c) => people[(c.req.header("authorization") ?? "").replace("Bearer ", "")] ?? null,
    webhookSecrets: async (org) => (org === ORG ? [SECRET] : []),
  });
  const call = (method: string, path: string, who: string | null, body?: unknown, headers: Record<string, string> = {}) =>
    routes.request(path, { method, headers: { ...(who ? { authorization: `Bearer ${who}` } : {}), "content-type": "application/json", ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { call, routes, host };
}

const spec = { name: "Scout", instructions: "Watch the deals.", owner: { kind: "person", sub: "usr_ada" }, model: { via: "admetos", model: "anthropic/m" }, wakes: [{ kind: "mention" }] };

describe("the resident API", () => {
  it("serves the SDK across draft, version, ownership, activation and stop", async () => {
    const { routes } = app();
    const client = (subject: string) => residentsClient({
      url: "https://agents.example", token: () => subject,
      fetch: (async (input, init) => routes.request(String(input), init)) as typeof fetch,
    });
    const owner = client("ada");
    await expect(client("app").list()).rejects.toMatchObject({ status: 403 });
    const { resident: first } = await owner.create(spec, "first");
    expect((await owner.create(spec, "first")).resident.id).toBe(first.id);
    expect((await owner.get(first.id)).resident.state).toBe("draft");
    await expect(client("bob").get(first.id)).rejects.toMatchObject({ status: 404 });
    expect((await client("bob").list()).residents).toHaveLength(0);
    const { resident: changed } = await owner.update(first.id, { ...spec, name: "Changed" }, first.version);
    await expect(owner.update(first.id, spec, first.version)).rejects.toMatchObject({ status: 409 });
    expect((await owner.move(first.id, "activate", changed.version)).resident.state).toBe("active");
    expect((await owner.turns(first.id)).turns).toEqual([]);
    expect((await owner.proposals(first.id)).proposals).toEqual([]);
    expect((await owner.move(first.id, "stop")).resident.state).toBe("stopped");
    expect((await owner.list()).residents[0]?.state).toBe("stopped");
  });

  it("creates, reads, updates under If-Match and moves a resident; another member sees nothing", async () => {
    const { call } = app();
    expect((await call("POST", "/v1/residents", null, spec)).status).toBe(401);
    expect((await call("POST", "/v1/residents", "app", spec)).status).toBe(403);
    const made = await call("POST", "/v1/residents", "ada", spec, { "idempotency-key": "first" });
    expect(made.status).toBe(201);
    const r = ((await made.json()) as { resident: { id: string; version: number; memory: string } }).resident;
    expect(r.memory).toBe("");
    expect((await call("GET", `/v1/residents/${r.id}`, "bob")).status).toBe(404);
    expect((await call("PUT", `/v1/residents/${r.id}`, "ada", { ...spec, name: "Scout 2" })).status).toBe(428);
    expect((await call("PUT", `/v1/residents/${r.id}`, "ada", { ...spec, name: "Scout 2" }, { "if-match": String(r.version) })).status).toBe(200);
    expect((await call("PUT", `/v1/residents/${r.id}`, "ada", { ...spec, name: "Scout 3" }, { "if-match": String(r.version) })).status).toBe(409);
    expect((await call("POST", `/v1/residents/${r.id}/activate`, "ada")).status).toBe(200);
    expect((await call("POST", `/v1/residents/${r.id}/explode`, "ada")).status).toBe(404);
    const list = (await (await call("GET", "/v1/residents", "ada")).json()) as { residents: { state: string; health: string }[] };
    expect(list.residents).toEqual([expect.objectContaining({ state: "active", health: "unknown" })]);
  });

  it("accepts the bus's webhook only when signed, and wakes on it", async () => {
    const { call, routes } = app();
    const made = (await (await call("POST", "/v1/residents", "ada", spec)).json()) as { resident: { id: string } };
    await call("POST", `/v1/residents/${made.resident.id}/activate`, "ada");
    const e = createEvent({ source: "adm://podium", type: "com.admetos.podium.message.created", orgid: ORG, subject: "urn:admetos:podium:message:m1", actortype: "user", actorid: "usr_c", data: { links: [{ rel: "mentions", urn: residentUrn(made.resident.id) }] } });
    const body = JSON.stringify(e);
    const forged = await routes.request("/v1/bus", { method: "POST", body, headers: { [WEBHOOK_SIGNATURE_HEADER]: await signWebhook("whsec_wrong", body) } });
    expect(forged.status).toBe(401);
    const headers = { [WEBHOOK_SIGNATURE_HEADER]: await signWebhook(SECRET, body) };
    const altered = await routes.request("/v1/bus", { method: "POST", body: "\uFEFF" + body, headers });
    expect(altered.status).toBe(401);
    const large = JSON.stringify({ ...e, data: { ...e.data, note: "雪".repeat(180_000) } });
    const over = await routes.request("/v1/bus", { method: "POST", body: large, headers: { [WEBHOOK_SIGNATURE_HEADER]: await signWebhook(SECRET, large) } });
    expect(over.status).toBe(401);
    const malformed = new Uint8Array([0xff]);
    const unreadable = await routes.request("/v1/bus", { method: "POST", body: malformed, headers });
    expect(unreadable.status).toBe(401);
    const ok = await routes.request("/v1/bus", { method: "POST", body, headers });
    expect(await ok.json()).toEqual({ woken: 1 });
  });
});

function fakeFetch(routes: Record<string, unknown | ((url: URL) => unknown)>) {
  const seen: { url: string; headers: Headers }[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    seen.push({ url: url.toString(), headers: new Headers(init?.headers) });
    const key = Object.keys(routes).find((k) => url.toString().startsWith(k));
    if (!key) return new Response("", { status: 404 });
    const v = routes[key];
    const body = typeof v === "function" ? (v as (u: URL) => unknown)(url) : v;
    return body instanceof Response ? body : Response.json(body);
  }) as typeof fetch;
  return { f, seen };
}

describe("external agents (ADR 0055)", () => {
  const signal = () => AbortSignal.timeout(1000);

  it("reads OpenAI's list page by page with the beta header", async () => {
    const { f, seen } = fakeFetch({
      "https://api.openai.com/v1/agents": (u: URL) =>
        u.searchParams.get("after") ? { data: [{ id: "asst_2", name: "Two" }], has_more: false, last_id: "asst_2" } : { data: [{ id: "asst_1", name: "One" }], has_more: true, last_id: "asst_1" },
    });
    const agents = await openaiSource({ key: async () => "sk-test", fetch: f }).list(signal());
    expect(agents.map((a) => a.id)).toEqual(["asst_1", "asst_2"]);
    expect(seen[0]!.headers.get("openai-beta")).toBe("agents=v1");
  });

  it("reads Anthropic's and Letta's lists, archived as stopped", async () => {
    const anth = fakeFetch({ "https://api.anthropic.com/v1/agents": { data: [{ id: "agent_01", name: "Ops", archived_at: "2026-12-01T00:00:00Z" }], next_page: null } });
    expect(await anthropicSource({ key: async () => "k", fetch: anth.f }).list(signal())).toEqual([expect.objectContaining({ id: "agent_01", status: "stopped" })]);
    expect(anth.seen[0]!.headers.get("anthropic-beta")).toBe("managed-agents-2026-04-01");
    const letta = fakeFetch({ "https://api.letta.com/v1/agents/": [{ id: "agent-1", name: "Mem" }] });
    expect((await lettaSource({ key: async () => "k", fetch: letta.f }).list(signal())).map((a) => a.name)).toEqual(["Mem"]);
  });

  it("refuses an A2A card on a private address", async () => {
    await expect(a2aSource({ baseUrl: "https://127.0.0.1", fetch: fakeFetch({}).f }).list(signal())).rejects.toThrow(/refused/);
    const ok = fakeFetch({ "https://agent.example.com/.well-known/agent-card.json": { name: "Helper", version: "1" } });
    expect(await a2aSource({ baseUrl: "https://agent.example.com", fetch: ok.f }).list(signal())).toEqual([expect.objectContaining({ platform: "a2a", id: "agent.example.com" })]);
  });

  it("publishes a card per agent, the same ids when nothing changed, and deletes only on a complete listing", async () => {
    const now = Date.UTC(2026, 11, 8);
    const one = { platform: "letta" as const, list: async () => [{ platform: "letta" as const, id: "agent-1", name: "Mem" }] };
    const a = await syncSource(ORG, one, new Set(), now, signal());
    const b = await syncSource(ORG, one, a.seen, now + 1000, signal());
    expect(a.events.map((e) => e.id)).toEqual(b.events.map((e) => e.id));
    expect(a.events[0]!.subject).toBe(await externalUrn({ platform: "letta", id: "agent-1" }));
    const none = { platform: "letta" as const, list: async () => [] };
    const gone = await syncSource(ORG, none, a.seen, now, signal());
    expect(gone.events.map((e) => e.type)).toEqual([EXTERNAL_EVENT_TYPES.deleted]);
    // A failing source publishes nothing: an outage is not a deletion.
    const down = { platform: "letta" as const, list: async () => Promise.reject(new Error("503")) };
    await expect(syncSource(ORG, down, a.seen, now, signal())).rejects.toThrow();
    // A listing at the cap is partial: nothing is deleted.
    const many = { platform: "letta" as const, list: async () => Array.from({ length: MAX_SOURCE_AGENTS }, (_, i) => ({ platform: "letta" as const, id: `a${i}`, name: `A${i}` })) };
    const capped = await syncSource(ORG, many, new Set([...a.seen]), now, signal());
    expect(capped.events.some((e) => e.type === EXTERNAL_EVENT_TYPES.deleted)).toBe(false);
  });
});
