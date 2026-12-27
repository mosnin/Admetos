import { describe, expect, it } from "vitest";
import { orgClaim } from "@admetos/conformance";
import { AppManifest, compensationFor, MCP_TOOL_SCOPES_META, RECEIPT_ID_HEADER, UNTRUSTED_OUTPUT_META } from "@admetos/contracts";
import { localFloor } from "../src/mcp.js";
import { CANDOR_AUDIENCE } from "../src/ids.js";
import { TOOLS, toolDeclarations } from "../src/tools.js";
import { ADA, AGENT, BOB, ORG_A, ORG_B, manifest, world, type World } from "./harness.js";

/**
 * The MCP surface (ADR 0078 decision 8, "Invariants, as tests"): the
 * registry, the manifest and `tools/list` agree; schemas are plain objects;
 * gateway tokens are refused; an agent's call that did not come through
 * Govern is held to the floor; nothing returned is bytes or a URL.
 */

async function rpc(w: World, token: string, method: string, params?: unknown, headers: Record<string, string> = {}) {
  return w.call("POST", "/mcp", token, { jsonrpc: "2.0", id: 1, method, ...(params !== undefined ? { params } : {}) }, headers);
}
const callTool = (w: World, token: string, name: string, args: Record<string, unknown>, headers: Record<string, string> = {}) => rpc(w, token, "tools/call", { name, arguments: args }, headers);
const RECEIPT = { [RECEIPT_ID_HEADER]: "rcp_0123456789" };

async function seed(w: World, tier = "nda", org = ORG_A) {
  const f = w.drive.add({ org });
  const r = await w.call("POST", "/v1/evidence", await w.personToken(ADA, "admin", org), { driveUrn: w.drive.urn(f), title: "Pen test letter", tier });
  return r.body.evidence as { id: string; urn: string };
}

describe("one registry", () => {
  it("limits the list to the agent floor and the person's role", async () => {
    const w = await world();
    const names = async (token: string) => (await rpc(w, token, "tools/list")).body.result.tools.map((t: { name: string }) => t.name);
    const token = await w.agentToken();
    const caller = await w.verifier.verify(token);
    const accepted: string[] = [];
    for (const t of TOOLS) if ((await localFloor(caller, t, {})).decision === "allow") accepted.push(t.name);
    expect(accepted).toHaveLength(13);
    expect(await names(token)).toEqual(accepted);
    expect(toolDeclarations().filter(t => t.access?.principals.includes("agent")).map(t => t.name)).toEqual(accepted);
    expect(await names(await w.personToken(BOB, "member"))).toEqual(TOOLS.map(t => t.name).filter(n => ![
      "evidence_set_tier", "evidence_restrict_tier", "review_import", "review_submit",
      "review_archive", "access_revoke", "trust_page_rollback",
    ].includes(n)));
  });

  it("tools/list, the manifest's mcp.tools and the registry name the same tools in the same order", async () => {
    const w = await world();
    const listed = (await rpc(w, await w.personToken(ADA, "admin"), "tools/list")).body.result.tools as { name: string; inputSchema: Record<string, unknown>; annotations: Record<string, unknown>; _meta: Record<string, unknown> }[];
    const m = AppManifest.parse(manifest);
    expect(listed.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name));
    expect(m.mcp!.tools).toEqual(toolDeclarations());
    for (const t of listed) {
      expect(t.inputSchema.type, t.name).toBe("object");
      for (const k of ["anyOf", "oneOf", "allOf", "not", "if", "$ref"]) expect(t.inputSchema, `${t.name} ${k}`).not.toHaveProperty(k);
      expect(typeof t.annotations.readOnlyHint, t.name).toBe("boolean");
      expect(typeof t.annotations.destructiveHint, t.name).toBe("boolean");
      expect(t._meta[MCP_TOOL_SCOPES_META]).toEqual(["drive:app"]);
      expect(t.name.length).toBeLessThanOrEqual(64 - "candor_".length);
    }
  });

  it("declares every tool's output, reads as reads, and publishing as external with an inverse that never publishes", () => {
    for (const d of toolDeclarations()) expect(d.output, d.name).toBeDefined();
    const by = new Map(toolDeclarations().map((d) => [d.name, d]));
    expect(by.get("evidence_list")!.effect).toBe("read");
    expect(by.get("evidence_get")!.effect).toBe("read");
    expect(by.get("evidence_set_tier")!.effect).toBe("external");
    expect(by.get("evidence_restrict_tier")!.effect).toBe("write");
    expect(compensationFor(by.get("evidence_set_tier"), (t) => by.has(t))).toBe("inverse");
    expect(compensationFor(by.get("evidence_restrict_tier"), (t) => by.has(t))).toBe("manual");
    // No tool approves, decides, grants or hands out bytes: those are a person's (decision 7). The one tool that
    // submits is external and irreversible, and refuses every agent token (test/review.test.ts).
    for (const t of TOOLS) expect(t.name).not.toMatch(/approve|decide|grant|share|download|url|bytes/);
    expect(TOOLS.filter((t) => /submit/.test(t.name)).map((t) => t.name)).toEqual(["review_submit"]);
    expect(by.get("review_submit")).toMatchObject({ effect: "external", irreversible: true, compensation: "none" });
  });
});

describe("who reaches /mcp", () => {
  it("refuses the gateway's own token, and Candor's own audience is what it accepts", async () => {
    const w = await world();
    const gateway = await w.iss.accessToken({ audience: "urn:admetos:mcp", sub: ADA, org: orgClaim(ORG_A, "admin"), scope: "drive:app" });
    expect((await rpc(w, gateway, "tools/list")).status).toBe(401);
    const ours = await w.iss.accessToken({ audience: CANDOR_AUDIENCE, sub: ADA, org: orgClaim(ORG_A, "admin"), scope: "drive:app" });
    expect((await rpc(w, ours, "tools/list")).status).toBe(200);
  });
});

describe("an agent's calls", () => {
  it("reads evidence metadata, never bytes or a URL, and only in its own workspace", async () => {
    const w = await world();
    const ev = await seed(w);
    const other = await seed(w, "nda", ORG_B);
    const t = await w.agentToken();
    const list = await callTool(w, t, "evidence_list", {});
    expect(list.body.result.isError).toBeUndefined();
    expect(list.body.result.structuredContent.evidence.map((e: { id: string }) => e.id)).toEqual([ev.id]);
    const text = JSON.stringify(list.body);
    expect(text).not.toMatch(/https?:\/\/|\/c\/fil_|%PDF/);
    // Candor never labels its own output: the gateway does, from the declaration.
    expect(list.body.result._meta?.[UNTRUSTED_OUTPUT_META]).toBeUndefined();
    expect((await callTool(w, t, "evidence_get", { evidence: other.urn })).body.result).toMatchObject({ isError: true, structuredContent: { error: "not_found" } });
    expect((await callTool(w, t, "evidence_list", { bogus: 1 })).body.result).toMatchObject({ isError: true, structuredContent: { error: "invalid_request" } });
    // No byte was read from Drive for any of it.
    expect(w.drive.calls.some((c) => c.op === "read")).toBe(false);
  });

  it("without the gateway's receipt, is held to the floor: publishing is refused and nothing changes", async () => {
    const w = await world();
    const ev = await seed(w);
    const t = await w.agentToken();
    const r = await callTool(w, t, "evidence_set_tier", { evidence: ev.urn, tier: "public" });
    expect(r.body.result).toMatchObject({ isError: true, structuredContent: { error: "forbidden" } });
    // A malformed receipt is no receipt.
    expect((await callTool(w, t, "evidence_set_tier", { evidence: ev.urn, tier: "public" }, { [RECEIPT_ID_HEADER]: "not a receipt!" })).body.result.isError).toBe(true);
    expect(w.rows("SELECT tier FROM evidence")).toEqual([{ tier: "nda" }]);
    // Restricting is an ordinary reversible write: the floor lets it through.
    expect((await callTool(w, t, "evidence_restrict_tier", { evidence: ev.urn, tier: "approval" })).body.result.structuredContent).toEqual({ evidence: ev.urn, tier: "approval", previousTier: "nda" });
  });

  it("a receipt header does not lift the floor: a forged one, or a real one, never lets an agent publish", async () => {
    const w = await world();
    const ev = await seed(w);
    const t = await w.agentToken();
    // Any receipt-shaped value is accepted by the header's shape check; none of them is an authority.
    for (const receipt of [RECEIPT, { [RECEIPT_ID_HEADER]: "x" }, { [RECEIPT_ID_HEADER]: "rcp~forged" }]) {
      expect((await callTool(w, t, "evidence_set_tier", { evidence: ev.urn, tier: "public" }, receipt)).body.result).toMatchObject({ isError: true, structuredContent: { error: "forbidden" } });
    }
    expect(w.rows("SELECT tier FROM evidence")).toEqual([{ tier: "nda" }]);
    expect(w.rows("SELECT type FROM outbox WHERE type LIKE '%evidence.updated'")).toHaveLength(0);
    // Even past the floor, the service itself never lets an agent make an item public.
    const { createEvidence } = await import("../src/evidence.js");
    const direct = await createEvidence({ db: w.d1, drive: w.drive.port, now: w.now }).setTier({ org: ORG_A, kind: "agent", id: AGENT.id, app: null, scopes: ["drive:app"], role: null, issuedAt: 0, kid: null }, ev.urn, "public");
    expect(direct).toMatchObject({ ok: false, code: "forbidden" });
  });

  it("an owner sets the tier through the gateway, answers the previous one, and its declared inverse puts it back", async () => {
    const w = await world();
    const ev = await seed(w);
    const t = await w.personToken(ADA, "admin");
    const r = await callTool(w, t, "evidence_set_tier", { evidence: ev.urn, tier: "public" }, RECEIPT);
    expect(r.body.result.structuredContent).toEqual({ evidence: ev.urn, tier: "public", previousTier: "nda" });
    expect((await callTool(w, t, "evidence_get", { evidence: ev.urn })).body.result.structuredContent.tier).toBe("public");
    expect(w.rows("SELECT type FROM outbox WHERE type LIKE '%evidence.updated'")).toHaveLength(1);
    const back = await callTool(w, await w.agentToken(), "evidence_restrict_tier", { evidence: ev.urn, tier: r.body.result.structuredContent.previousTier });
    expect(back.body.result.structuredContent).toEqual({ evidence: ev.urn, tier: "nda", previousTier: "public" });
  });

  it("restricting never loosens: a lower tier is refused", async () => {
    const w = await world();
    const ev = await seed(w, "approval");
    const r = await callTool(w, await w.agentToken(), "evidence_restrict_tier", { evidence: ev.urn, tier: "nda" });
    expect(r.body.result).toMatchObject({ isError: true, structuredContent: { error: "conflict" } });
    expect((await callTool(w, await w.agentToken(), "evidence_restrict_tier", { evidence: ev.urn, tier: "public" })).body.result.isError).toBe(true);
    expect(w.rows("SELECT tier FROM evidence")).toEqual([{ tier: "approval" }]);
  });
});

describe("a person's calls through the gateway", () => {
  it("a member may read but not change a tier; an owner or admin may", async () => {
    const w = await world();
    const ev = await seed(w);
    const member = await w.personToken(BOB, "member");
    expect((await callTool(w, member, "evidence_list", {})).body.result.isError).toBeUndefined();
    expect((await callTool(w, member, "evidence_set_tier", { evidence: ev.urn, tier: "public" }, RECEIPT)).body.result).toMatchObject({ isError: true, structuredContent: { error: "forbidden" } });
    const admin = await w.personToken(ADA, "admin");
    expect((await callTool(w, admin, "evidence_set_tier", { evidence: ev.urn, tier: "approval" }, RECEIPT)).body.result.structuredContent.tier).toBe("approval");
  });
});
