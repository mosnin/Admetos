import { describe, expect, it } from "vitest";
import { entryOf, microsToUsd, tregCatalog } from "../src/catalog.js";
import { parallelProvider } from "../src/providers.js";
import { checkExtractUrl } from "../src/urls.js";
import { signStandardWebhook, verifyStandardWebhook } from "../src/webhook.js";

type Seen = { url: string; init: RequestInit };
function recorder(answer: (url: string, init: RequestInit) => Response) {
  const seen: Seen[] = [];
  return { seen, fetch: async (url: string, init: RequestInit = {}) => (seen.push({ url, init }), answer(url, init)) };
}
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", ...(init.headers as Record<string, string>) }, ...init });
const trace = { traceId: "4bf92f3577b34da6a3ce929d0e0e4736", org: "org_a", app: "scalar", agentId: "agt_0123456789abcdef" };
const signal = AbortSignal.timeout(1000);

describe("the Parallel adapter", () => {
  it("sends v1 bodies with the key in a header and translates results, dropping what is not a web page", async () => {
    const r = recorder(() => json({ search_id: "search_1", results: [{ url: "https://a.example/x", title: "A", publish_date: "2026-01-01", excerpts: ["one"] }, { url: "javascript:alert(1)", excerpts: [] }, { url: 7 }] }));
    const p = parallelProvider({ apiKey: "test-key", fetch: r.fetch });
    const out = await p.search({ objective: "o", queries: ["q"], mode: "fast", maxResults: 5, trace }, signal);
    expect(out).toEqual({ ref: "search_1", hits: [{ url: "https://a.example/x", title: "A", publishedAt: "2026-01-01", excerpts: ["one"] }] });
    expect(r.seen[0]!.url).toBe("https://api.parallel.ai/v1/search");
    expect(r.seen[0]!.init.redirect).toBe("manual");
    expect((r.seen[0]!.init.headers as Record<string, string>)["x-api-key"]).toBe("test-key");
    expect(JSON.parse(String(r.seen[0]!.init.body))).toEqual({ objective: "o", search_queries: ["q"], mode: "fast", advanced_settings: { max_results: 5 } });
  });

  it("starts a run with the trace in metadata and a webhook, and reads the result with its basis", async () => {
    const r = recorder((url) => {
      if (url.endsWith("/v1/tasks/runs")) return json({ run_id: "trun_1", status: "queued" });
      if (url.endsWith("/result")) return json({ run: { run_id: "trun_1", status: "completed" }, output: { type: "json", content: { ceo: "Ada" }, basis: [{ field: "ceo", citations: [{ url: "https://a.example/team", excerpts: ["Ada is CEO"] }, { url: "file:///etc/passwd" }], reasoning: "stated", confidence: "high" }] } });
      return json({ run_id: "trun_1", status: "completed" });
    });
    const p = parallelProvider({ apiKey: "k", fetch: r.fetch });
    const { ref } = await p.startTask({ input: "Who is CEO?", processor: "core", outputSchema: { type: "object", properties: { ceo: { type: "string" } } }, webhookUrl: "https://research.admetos.org/v1/webhooks/parallel", trace }, signal);
    expect(ref).toBe("trun_1");
    const sent = JSON.parse(String(r.seen[0]!.init.body));
    expect(sent).toMatchObject({ processor: "core", task_spec: { output_schema: { type: "json" } }, metadata: { admetos_org: "org_a", trace_id: trace.traceId }, webhook: { event_types: ["task_run.status"] } });
    const reading = await p.readTask("trun_1", signal);
    expect(reading).toEqual({ state: "completed", output: { ceo: "Ada" }, basis: [{ field: "ceo", citations: [{ url: "https://a.example/team", excerpts: ["Ada is CEO"] }], reasoning: "stated", confidence: "high" }] });
  });

  it("never hands a vendor error body to the caller", async () => {
    const p = parallelProvider({ apiKey: "k", fetch: async () => new Response("secret internal detail", { status: 500 }) });
    await expect(p.search({ objective: "o", queries: ["q"], mode: "fast", maxResults: 1, trace }, signal)).rejects.toThrow(/answered 500$/);
  });
});

describe("the treg.to adapter", () => {
  const entry = { id: "treg.web.backlinks.summary", provider: "treg", name: "Backlinks", summary: "s", method: "POST", path: "/web.backlinks.summary", scope: "", kind: "routed", cost: { usd: 0.013334 }, async: null, input: { bodyType: "json" } };

  it("reads catalog entries, treating any account scope as acting on an account", () => {
    expect(entryOf(entry)).toMatchObject({ id: entry.id, kind: "routed", ownAccount: false, method: "POST", costMicros: 13_334, async: false });
    expect(entryOf({ ...entry, scope: "own_account" })!.ownAccount).toBe(true);
    expect(entryOf({ ...entry, scope: "something_new" })!.ownAccount).toBe(true);
    expect(entryOf({ ...entry, id: "../x" })).toBeNull();
    expect(entryOf({ ...entry, kind: "mystery" })).toBeNull();
  });

  it("calls with the token, a USD ceiling, the idempotency key and tags, and reads the cost header", async () => {
    const r = recorder(() => json({ backlinks: 12 }, { headers: { "x-treg-cost-micro": "13334", "x-treg-call-id": "call_9" } }));
    const cat = tregCatalog({ token: "treg-test-token", fetch: r.fetch });
    const out = await cat.call({ entry: entryOf(entry)!, arguments: { target: "acme.com" }, ceilingMicros: 50_000, idempotencyKey: "rsr_abc", trace }, signal);
    expect(out).toEqual({ ok: true, status: 200, output: { backlinks: 12 }, ref: "call_9", costMicros: 13_334 });
    const h = r.seen[0]!.init.headers as Record<string, string>;
    expect(r.seen[0]!.url).toBe("https://treg.to/call/treg.web.backlinks.summary");
    expect(h).toMatchObject({ "x-treg-token": "treg-test-token", "x-treg-route-max-cost": "0.050000", "idempotency-key": "rsr_abc" });
    expect(h["x-treg-meta"]).toBe(`org=org_a, app=scalar, agent=agt_0123456789abcdef, trace=${trace.traceId}`);
    expect(Object.keys(h).some((k) => k.toLowerCase() === "x-treg-end-user")).toBe(false);
  });

  it("sends a GET tool's arguments as the query, and reports a ceiling refusal without a charge", async () => {
    const r = recorder(() => json({ error: "route_max_cost", max_cost_micro: 1, estimated_cost_micro: 2 }, { status: 402 }));
    const cat = tregCatalog({ token: "t", fetch: r.fetch });
    const out = await cat.call({ entry: entryOf({ ...entry, method: "GET" })!, arguments: { q: "a b", n: 3 }, ceilingMicros: 1, idempotencyKey: "k", trace }, signal);
    expect(out).toMatchObject({ ok: false, overCeiling: true, costMicros: 0 });
    expect(r.seen[0]!.url).toBe("https://treg.to/call/treg.web.backlinks.summary?q=a+b&n=3");
    expect(r.seen[0]!.init.body).toBeUndefined();
  });

  it("writes USD without floats", () => {
    expect(microsToUsd(50_000)).toBe("0.050000");
    expect(microsToUsd(2_400_001)).toBe("2.400001");
  });
});

describe("extract URL check", () => {
  it("lets public pages through", () => {
    for (const ok of ["https://example.com/a", "http://news.example.org:80/x", "https://93.184.216.34/"]) expect(checkExtractUrl(ok), ok).toBeNull();
  });
});

describe("Standard Webhooks", () => {
  const secret = `whsec_${btoa("a-test-secret-of-some-length!!")}`;
  it("accepts any listed v1 signature in the window and nothing else", async () => {
    const sig = await signStandardWebhook(secret, "msg_1", 1000, "{}");
    const h = (signature: string, timestamp = "1000") => ({ id: "msg_1", timestamp, signature });
    expect(await verifyStandardWebhook(secret, h(`v1,AAAA ${sig}`), "{}", 1100)).toBe(true);
    expect(await verifyStandardWebhook(secret, h(sig), "{ }", 1100)).toBe(false);
    expect(await verifyStandardWebhook(secret, h(sig), "{}", 1301)).toBe(false);
    expect(await verifyStandardWebhook(secret, h(sig.replace("v1,", "v2,")), "{}", 1000)).toBe(false);
    expect(await verifyStandardWebhook(secret, { id: null, timestamp: "1000", signature: sig }, "{}", 1000)).toBe(false);
  });
});
