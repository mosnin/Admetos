import { expect, it } from "vitest";
import { MCP_ACCESS_KEY_GRANT, MCP_GROUP_GRANTS_TYPE, MCP_READ_RESOLUTION_TYPE, MCP_ORIGIN, mcpLimitFact, type ToolPolicyDeclaration } from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { createEvidence } from "../../apps/candor/src/evidence.js";
import { world } from "./mcp-products-world.js";
import { practiceData } from "./mcp-practice-data.js";
import discovery from "../../integrations/mcp/discovery.lock.json";
import policy from "../../apps/mcp/definitions.json";

const work = async (done: (fn: () => void) => void) => {
  const w = await world(false, true, "approvals");
  done(() => w.sqlite.close());
  return w;
};
type World = Awaited<ReturnType<typeof work>>;
type App = "research" | "candor";
const names = ["search_web", "extract_pages", "find_entities", "start_task", "catalog_call"];
const restricted = (tool: ToolPolicyDeclaration) => tool.facts?.filter(f => mcpLimitFact(tool, f.name)).map(f => f.argument) ?? [];

it("tracks all eligible fields in the eight product declarations and pinned listings", async () => {
  const actual = [];
  for (const { product } of (await practiceData(policy, discovery)).products) {
    for (const tool of product.tools) for (const argument of restricted(tool)) actual.push([product.id, tool.name, argument].join("."));
  }
  expect(actual.sort()).toEqual([
    "candor.evidence_set_tier.tier", "candor.evidence_restrict_tier.tier", "candor.review_submit.recipientDomain",
    "candor.review_submit.itemCount", "research.start_task.processor", ...names.map(n => "research." + n + ".maxCostMicros"),
  ].sort());
});

function host(w: World) {
  return createGatewayClient({ url: MCP_ORIGIN + "/acme", client: { name: "host", version: "1" },
    fetch: (url, init) => w.gateway.fetch(new Request(url, init)) });
}

async function key(w: World, scopes: string[]) {
  const form = new URLSearchParams({ org: "acme", name: "Review", days: "1", selection: "inherit" });
  for (const s of scopes) form.append("scope", s);
  const issued = await w.submit("/mcp-keys", form);
  const token = /value="(amk_[A-Za-z0-9]+)"/.exec(await issued.text())?.[1];
  if (!token) throw Error("No product key");
  return token;
}

const hidden = (html: string) => new URLSearchParams([...html.matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)]
  .map(m => [m[1]!, m[2]!]));

function control(w: World) {
  return async (app: App, tools: string[], fact: string, choices: Record<string, string>, target = "workspace") => {
    const path = "/mcp-inputs";
    const query = new URLSearchParams({ org: "acme", target, app });
    const page = await (await w.acme.owner.browser.fetch(path + "?" + query)).text();
    const tag = hidden(page);
    const form = new URLSearchParams({
      app, org: "acme", target, action: "set", step: "review", page: "1", fact, ...choices,
      binding: tag.get("binding")!, revision: tag.get("revision")!,
    });
    for (const tool of tools) form.append("tool", tool);
    const response = await w.submit(path, form);
    const review = await response.text();
    expect(response.status, [fact, review.slice(-400)].join(" ")).toBe(200);
    const apply = hidden(review);
    expect(apply.getAll("tool").sort()).toEqual(tools.slice().sort());
    expect(review).not.toContain('name="resume"');
    expect((await w.submit(path, apply)).status).toBe(200);
  };
}

it("combines research caps with an independent admin decision and captures one simulated charge", async ({ onTestFinished }) => {
  const w = await work(onTestFinished);
  const set = control(w), client = host(w);
  const token = await key(w, ["research:read", "research:run", "catalog:call"]);
  const auth = { token, signal: AbortSignal.timeout(20000) };
  const tool = "research_search_web";
  const args = { objective: "Test", queries: ["local"], maxCostMicros: 5000 };
  const change = { name: tool, arguments: args, idempotencyKey: "search-1" };
  const owner = w.acme.owner.browser;
  const admin = w.acme.member.id;
  w.sqlite.prepare("update member set role='admin' where organizationId=? and userId=?").run(w.acme.id, admin);
  const start = await owner.post("/mcp-safety", { org: "acme", target: "workspace", step: "review", revision: "0",
    changePeople: "0", changeAdmins: "0", irreversiblePeople: "1", irreversibleAdmins: "1" });
  expect((await w.submit("/mcp-safety", hidden(await start.text()))).status).toBe(200);
  await set("research", names, "maxCostMicros", { max: "9000" });
  await set("research", ["start_task"], "processor", { allow: "lite" });
  await set("research", ["search_web"], "maxCostMicros", { max: "6000" }, "me");

  const results = await client.search({ ...auth, app: "research", query: "start_task", includeSchemas: true });
  const task = results.hits.find(hit => hit.name === "research_start_task");
  expect(task?.arguments).toContain("processor");
  expect(task?.arguments).not.toContain("processor?");
  expect(task?.details?.inputSchema.required).not.toContain("processor");
  expect(JSON.stringify(results)).not.toMatch(/"max":|"allow":|6000|9000/);
  const report = await client.reviewChange({ ...auth, change, requireApprovalCheck: true });
  expect(report.check.restrictedInputs).toEqual([{ argument: "maxCostMicros", type: "amount" }]);
  expect(report.check.requiresApproval).toEqual({ people: 1, admins: 1 });
  expect(w.policy.requests).toHaveLength(0);
  expect((await w.call(tool, args, token, "search-unreviewed")).isError).toBe(true);
  const direct = (name: string, proposal: object) => w.rpc(token, "tools/call", { name: "admetos_describe",
    arguments: { name, idempotencyKey: "blocked", previewChange: { arguments: proposal } } });
  for (const bad of [6001, 9001, "5000", undefined]) expect((await direct(tool, { ...args, maxCostMicros: bad })).isError).toBe(true);
  for (const processor of ["base", "ultra", undefined]) expect((await direct("research_start_task",
    { input: "local", maxCostMicros: 5000, processor })).isError).toBe(true);
  const over = await client.reviewChange({ ...auth, change: { ...change, idempotencyKey: "over",
    arguments: { ...args, maxCostMicros: 6001 } } });
  const refused = await client.submitChange({ ...auth, review: over });
  expect(refused.status).not.toBe("pending_approval");
  expect(w.policy.requests.length + w.approvals.opened.length + w.paid.provider.calls.length).toBe(0);

  const pending = await client.submitChange({ ...auth, review: report });
  if (pending.status !== "pending_approval" || !pending.requiresApprovalCheck) throw Error(JSON.stringify(pending));
  expect(w.paid.meter.holds.size + w.paid.provider.calls.length).toBe(0);
  expect(w.approvals.vote(pending.approval.id, { principal: { kind: "person", id: admin, role: "admin" },
    decision: "approve", at: new Date().toISOString() })).toBe("approved");
  const inspection = await client.inspectApproval({ ...auth, pending });
  expect(inspection).toMatchObject({ status: "approved", canResume: true });
  const result = await client.resumeChange({ ...auth, inspection });
  expect(result.status, JSON.stringify(result)).toBe("returned");
  expect(w.paid.provider.calls).toEqual(["search"]);
  expect([...w.paid.meter.holds.values()]).toMatchObject([{ org: w.acme.id, captured: 5000 }]);
  const sent = w.seen.filter(s => s.method === "tools/call");
  expect(sent).toMatchObject([{ app: "research", permit: { purpose: "call", tool: "search_web", inputs: { fields: ["maxCostMicros"] } } }]);
  expect(JSON.stringify(sent)).not.toMatch(/"selection"|"approval"|"max":/);
  await expect(client.resumeChange({ ...auth, inspection })).rejects.toThrow();
  expect(w.paid.provider.calls).toHaveLength(1);
}, 30_000);

it("blocks a Candor publication, saves an allowed restriction and keeps reads on their normal route", async ({ onTestFinished }) => {
  const w = await work(onTestFinished);
  const set = control(w), client = host(w);
  const token = await key(w, ["drive:app"]);
  const auth = { token, signal: AbortSignal.timeout(20000) };
  const c = w.evidence, org = w.acme.id;
  const evidence = createEvidence({ db: c.d1, drive: c.drive.port, now: c.now });
  const added = await evidence.add({ org, kind: "person", id: w.acme.owner.id, app: null, role: "owner",
    issuedAt: 0, kid: null, scopes: ["drive:app"] },
    { driveUrn: c.drive.urn(c.drive.add({ org })), title: "Example", tier: "nda" });
  if (!added.ok) throw Error(added.message);
  const ref = added.value.evidence.urn;
  await set("candor", ["evidence_set_tier"], "tier", { allow: "nda" });
  await set("candor", ["evidence_restrict_tier"], "tier", { allow: "approval" });
  await set("candor", ["review_submit"], "domain", { domains: "allowed.example" });
  await set("candor", ["review_submit"], "count", { max: "5" });
  const check = (name: string, args: object) => w.rpc(token, "tools/call", { name: "admetos_describe",
    arguments: { name, idempotencyKey: "blocked", previewChange: { arguments: args } } });
  const publish = await check("candor_evidence_set_tier", { evidence: ref, tier: "public" });
  expect(publish.isError).toBe(true);
  for (const bad of [{ recipientDomain: "sub.allowed.example", itemCount: 1 }, { recipientDomain: "allowed.example", itemCount: 6 },
    { recipientDomain: "user@allowed.example", itemCount: 1 }, { itemCount: 1 }]) {
    const result = await check("candor_review_submit", { review: "r", ...bad });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("restricts change inputs");
  }
  expect(w.policy.requests).toHaveLength(0);
  expect(c.rows("select tier from evidence")).toEqual([{ tier: "nda" }]);
  const review = await client.reviewChange({ ...auth, change: { name: "candor_evidence_restrict_tier",
    idempotencyKey: "tier-1", arguments: { evidence: ref, tier: "approval" } } });
  expect(review.check.restrictedInputs).toEqual([{ argument: "tier", type: "enum" }]);
  const result = await client.submitChange({ ...auth, review });
  expect(result.status, JSON.stringify(result)).toBe("returned");
  expect(c.rows("select tier from evidence")).toEqual([{ tier: "approval" }]);
  expect(w.seen.filter(s => s.method === "tools/call")).toMatchObject([
    { app: "candor", permit: { purpose: "call", tool: "evidence_restrict_tier", inputs: { fields: ["tier"] } } },
  ]);
  expect((await w.call("candor_evidence_list", {}, token)).isError).not.toBe(true);
  expect(w.seen.at(-1)?.permit).not.toHaveProperty("inputs");
}, 30_000);

it("keeps limited app reads independent across private discovery, grouped grants and warmed caches", async ({ onTestFinished }) => {
  const w = await work(onTestFinished);
  const set = control(w);
  const token = await key(w, ["catalog:call", "drive:app", "research:read"]);
  const auth = { token, signal: AbortSignal.timeout(20000) };
  const reads = [{ name: "candor_evidence_list" }, { name: "candor_review_list" },
    { name: "research_catalog_search", arguments: { query: "publish backlinks" } }];
  const exchanges: (string | null)[] = [];
  const gateway = w.fresh(true, "credential", (input, init) => {
    const body = new URLSearchParams(String(init?.body));
    exchanges.push(body.get("requested_token_type") ?? body.get("grant_type"));
    return w.accountsFetch(input, init);
  }, true, undefined, true);
  const api = createGatewayClient({ url: MCP_ORIGIN + "/acme", client: { name: "test", version: "1" },
    fetch: (input, init) => gateway.fetch(new Request(input, init)) });
  const prepare = () => api.prepareReads({ ...auth, names: reads.map(r => r.name) });
  const first = await prepare();
  expect(first.complete).toBe(true);
  await set("candor", ["review_submit"], "domain", { domains: "secret.example" });
  await set("research", names, "maxCostMicros", { max: "57898" });
  const checked = await prepare();
  expect(checked.complete).toBe(true);
  for (const prepared of [first, checked]) {
    w.seen.length = exchanges.length = 0;
    Object.assign(w.counts, { directory: 0, exchanges: 0, product: 0 });
    const result = await api.readGroup({ ...auth, reads, prepared });
    expect(result).toMatchObject({ status: "returned", complete: true,
      outcomes: reads.map(r => ({ name: r.name, state: "success" })) });
    expect(exchanges).toEqual([MCP_ACCESS_KEY_GRANT, MCP_READ_RESOLUTION_TYPE, MCP_GROUP_GRANTS_TYPE]);
    expect(w.counts).toEqual({ directory: 0, exchanges: 3, product: 5 });
    expect(w.seen.filter(s => s.method === "tools/call")).toHaveLength(3);
    for (const { permit } of w.seen) {
      expect(permit).not.toHaveProperty("inputs");
      expect(permit).not.toHaveProperty("selection");
    }
    expect(JSON.stringify([result, prepared, w.seen, w.policy.requests])).not.toMatch(/inputLimits|secret\.example|57898/);
  }
  expect(w.paid.meter.holds.size + w.paid.provider.calls.length).toBe(0);
}, 30_000);
