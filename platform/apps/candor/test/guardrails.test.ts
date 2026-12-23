// Adapted from Atrium (Apache-2.0), mosnin/agentic-dataroom@aec71af — modified for Candor
/**
 * Agent guardrails, adapted from Atrium's `sim/policy-guardrails.sim.ts`.
 * Atrium enforced its own policy engine (allow / ask / block per tool, an
 * approvals inbox, per-agent scopes). In Candor, Govern decides each agent
 * call before the gateway forwards it, and Candor keeps a floor of its own
 * (ADR 0078 decisions 7, 8 and 13). The scenarios are Atrium's; what is
 * checked is Candor's version of each:
 *
 *   - reads are allowed by default            -> read tools pass the floor without a receipt
 *   - writes need approval, executed once     -> a person approves each item, at most once; no tool approves
 *   - destructive and exfiltrating are blocked-> no tool returns bytes or a URL; external tools are refused to agents, receipt or not; submit refuses every agent
 *   - agents cannot loosen their guardrails   -> no member write route answers an agent; restricting a tier never loosens it
 *   - suspension and revocation are immediate -> agent.revoked refuses the agent's next call
 *   - other workspaces are not found          -> an agent in one org sees nothing of another
 * Atrium's per-agent rate limit and gateway-secret scenarios are the
 * platform's (the SDK limiter, ADR 0062; the gateway's own audience, refused
 * here in test/mcp.test.ts).
 */
import { describe, expect, it } from "vitest";
import { RECEIPT_ID_HEADER } from "@admetos/contracts";
import { TOOLS } from "../src/tools.js";
import { ADA, AGENT, ORG_A, ORG_B, agentRevoked, world, type World } from "./harness.js";
import { POLICY, getReview, importReview } from "./review-kit.js";

const RECEIPT = { [RECEIPT_ID_HEADER]: "rcp_0123456789" };

async function rpc(w: World, token: string, method: string, params?: unknown, headers: Record<string, string> = {}) {
  return w.call("POST", "/mcp", token, { jsonrpc: "2.0", id: 1, method, ...(params !== undefined ? { params } : {}) }, headers);
}
const callTool = (w: World, token: string, name: string, args: Record<string, unknown>, headers: Record<string, string> = {}) => rpc(w, token, "tools/call", { name, arguments: args }, headers);

async function seed(w: World, tier = "nda", org = ORG_A) {
  const f = w.drive.add({ org });
  const r = await w.call("POST", "/v1/evidence", await w.personToken(ADA, "admin", org), { driveUrn: w.drive.urn(f), title: "Pen test letter", tier });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.evidence as { id: string; urn: string };
}

/** Every route that changes something, as Hono registered it, with sample ids in its parameters. */
function writeRoutes(w: World): { method: string; path: string }[] {
  const seen = new Set<string>();
  const out: { method: string; path: string }[] = [];
  for (const r of w.app.routes) {
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(r.method)) continue;
    if (!r.path.startsWith("/v1/") || r.path === "/v1/webhooks/events") continue;
    const path = r.path.replace(/:([a-z]+)/gi, (_m, name: string) => `${name}_0000000000000000000000`);
    const key = `${r.method} ${path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ method: r.method, path });
  }
  return out;
}

describe("agent guardrails", () => {
  it("reads are allowed by default: a read tool passes the floor without Govern's receipt", async () => {
    const w = await world();
    const ev = await seed(w);
    const t = await w.agentToken();
    const r = await callTool(w, t, "evidence_list", {});
    expect(r.body.result.isError).toBeUndefined();
    expect(r.body.result.structuredContent.evidence.map((e: { id: string }) => e.id)).toEqual([ev.id]);
  });

  it("no member write route answers an agent or a product's machine token, so an agent cannot approve, grant, publish or change settings", async () => {
    const w = await world();
    const routes = writeRoutes(w);
    // The routes a person approves, decides or loosens with are among them; if one is renamed this list must follow.
    for (const must of ["PUT /v1/settings", "POST /v1/access_requests/", "POST /v1/grants/", "POST /v1/trust_page/publish", "POST /v1/reviews/", "POST /v1/answers/", "POST /v1/viewers/"]) {
      expect(routes.some((r) => `${r.method} ${r.path}`.startsWith(must)), must).toBe(true);
    }
    expect(routes.length).toBeGreaterThanOrEqual(20);
    const agent = await w.agentToken();
    const product = await w.appToken();
    for (const r of routes) {
      for (const t of [agent, product]) {
        const res = await w.call(r.method, r.path, t, {});
        expect(res.status, `${r.method} ${r.path}`).toBe(403);
        expect(res.body.error, `${r.method} ${r.path}`).toBe("person_required");
      }
    }
  });

  it("no tool approves, decides, grants or hands out bytes", () => {
    for (const t of TOOLS) expect(t.name).not.toMatch(/approve|decide|grant|share|download|url|bytes|settings|policy/);
  });

  it("an item is approved by a person once; a second approval is a conflict and the answer does not change", async () => {
    const w = await world();
    const { res } = await importReview(w);
    const { items } = await getReview(w, res.body.review.id);
    const item = items.find((i) => i.rowId === "enc")!;
    const t = await w.personToken(ADA, "admin");
    const path = `/v1/reviews/${res.body.review.id}/items/${item.id}/approve`;
    expect((await w.call("POST", path, t, { text: "Yes, AES-256.", citations: [POLICY] })).status).toBe(200);
    const again = await w.call("POST", path, t, { text: "No.", citations: [POLICY] });
    expect(again.status).toBe(409);
    expect((await getReview(w, res.body.review.id)).items.find((i) => i.id === item.id)!.draft).toBe("Yes, AES-256.");
  });

  it("an external tool is refused to an agent with or without a receipt, and submitting refuses every agent", async () => {
    const w = await world();
    const ev = await seed(w);
    const t = await w.agentToken();
    expect((await callTool(w, t, "evidence_set_tier", { evidence: ev.urn, tier: "public" })).body.result).toMatchObject({ isError: true, structuredContent: { error: "forbidden" } });
    expect((await callTool(w, t, "evidence_set_tier", { evidence: ev.urn, tier: "public" }, RECEIPT)).body.result).toMatchObject({ isError: true, structuredContent: { error: "forbidden" } });
    expect(w.rows("SELECT tier FROM evidence")).toEqual([{ tier: "nda" }]);
    const { res } = await importReview(w);
    const submit = await callTool(w, t, "review_submit", { review: res.body.review.urn }, RECEIPT);
    expect(submit.body.result.isError).toBe(true);
    expect((await getReview(w, res.body.review.id)).review.state).not.toBe("submitted");
  });

  it("an agent cannot loosen a tier through the reversible tool", async () => {
    const w = await world();
    const ev = await seed(w, "approval");
    const t = await w.agentToken();
    for (const tier of ["nda", "public"]) expect((await callTool(w, t, "evidence_restrict_tier", { evidence: ev.urn, tier })).body.result.isError).toBe(true);
    expect(w.rows("SELECT tier FROM evidence")).toEqual([{ tier: "approval" }]);
  });

  it("revocation takes effect on the agent's next call", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const t = await w.agentToken();
    expect((await rpc(w, t, "tools/list")).status).toBe(200);
    expect((await w.deliver(agentRevoked(ORG_A, AGENT.id))).status).toBe(200);
    expect((await rpc(w, t, "tools/list")).status).toBe(401);
    expect((await rpc(w, await w.agentToken(), "tools/list")).status).toBe(401);
  });

  it("an agent in one workspace finds nothing of another", async () => {
    const w = await world();
    const theirs = await seed(w, "public", ORG_B);
    const t = await w.agentToken(AGENT, ORG_A);
    expect((await callTool(w, t, "evidence_get", { evidence: theirs.urn })).body.result).toMatchObject({ isError: true, structuredContent: { error: "not_found" } });
    expect((await callTool(w, t, "evidence_list", {})).body.result.structuredContent.evidence).toEqual([]);
  });
});
