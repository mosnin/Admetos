import {
  AppManifest, MCP_ACCESS_KEY_CLIENT, MCP_STATELESS_VERSION, MemberRole, Scope, ToolName,
  admitsTool, canonicalJson, mcpDigest, mcpListCatalog, mcpPermit, type McpListSelection, type ToolPolicyDeclaration,
} from "@admetos/contracts";
import { appAudience } from "@admetos/sdk/auth";
import { openSession, walkProductListing } from "@admetos/sdk/mcp-downstream";
import { MAX_PRODUCT_TOOL_BYTES, readJson, record, statelessParams, utf8Chunks } from "@admetos/sdk/mcp-wire";
import { z } from "zod";
import { FixtureDeadline, personFields, withinFixture } from "./mcp-fixture.js";
import { mockIssuer, TEST_ORG, type MockIssuer } from "./issuer.js";
import { reviewedListingDigest, reviewMcpProduct } from "./mcp-review.js";

const unique = (values: string[]) => new Set(values).size === values.length;
const shape = {
  scopes: z.array(Scope).min(1).max(Scope.options.length).refine(unique),
  expected: z.array(ToolName).max(500).refine(unique).optional(),
};
const probe = z.discriminatedUnion("principal", [
  z.strictObject({ ...shape, principal: z.literal("person"), ...personFields }),
  z.strictObject({ ...shape, principal: z.literal("agent") }),
]);
export type McpDiscoveryCase = z.infer<typeof probe>;

export interface McpDiscoveryFixture {
  manifest: unknown;
  /** Full deduplicated product-level tools/list, independent of the run. */
  listing: unknown;
  /** Return a trusted in-process product with isolated test data. The
   * library supplies only the local issuer URL and its verification keys.
   * publicJwks is a fresh copy for an isolated adapter in another runtime.
   * Do not use global fetch or a deployed service as this callback. */
  create: (keys: Pick<MockIssuer, "issuer" | "jwks" | "publicJwks">, index: number, signal: AbortSignal) =>
    { fetch(request: Request): Response | Promise<Response> } |
    Promise<{ fetch(request: Request): Response | Promise<Response> }>;
  /** Replace the generated scope cases for a product with a dynamic ACL.
   * Expected lists may narrow what the manifest permits. */
  cases?: readonly McpDiscoveryCase[];
  /** Per case, including the factory and all pages. Up to 8 seconds. */
  timeoutMs?: number;
}

function defaultCases(tools: ToolPolicyDeclaration[]): McpDiscoveryCase[] {
  const result: McpDiscoveryCase[] = [];
  for (const principal of ["person", "agent"] as const) {
    const needs = tools.flatMap(t => t.access?.principals.includes(principal) ? [t.access.scopes] : []);
    if (!needs.length) continue;
    const seen = new Set<string>();
    for (const group of [needs.flat(), ...needs]) {
      const scopes = [...new Set(group)].sort();
      const key = scopes.join(" ");
      if (seen.has(key)) continue;
      seen.add(key);
      if (principal === "agent") result.push({ principal, scopes });
      else if (tools.some(t => t.access?.personRoles)) {
        for (const role of ["member", "admin", "owner"] as const) result.push({ principal, role, scopes });
      } else result.push({ principal, role: "admin", scopes });
    }
  }
  return result;
}

class Mismatch extends Error {
  constructor(public readonly reason: "metadata" | "unexpected" | "missing" | "selection", public readonly tool?: string) {
    super(reason);
  }
}

async function runCase(
  fixture: McpDiscoveryFixture, auth: MockIssuer, index: number, example: McpDiscoveryCase,
  id: string, url: string, registered: ToolPolicyDeclaration[], tools: ToolPolicyDeclaration[], expected: ReadonlySet<string>,
  reviewed: ReadonlyMap<string, string>, signal: AbortSignal,
) {
  const product = await fixture.create({
    issuer: auth.issuer, jwks: auth.jwks, publicJwks: structuredClone(auth.publicJwks),
  }, index, signal);
  signal.throwIfAborted();
  const permit = await mcpPermit({ id, mcp: url, protocolVersion: MCP_STATELESS_VERSION, tools, scopes: example.scopes });
  if (permit.purpose !== "list") throw Error();
  const names = [...reviewed.keys()].sort();
  const catalog = mcpListCatalog(id, registered);
  const tokenFor = (selection?: McpListSelection) => {
    const grant = { audience: appAudience(id), listing: permit, selection, scope: example.scopes.join(" "), expiresIn: "60s" };
    return example.principal === "agent" ? auth.agentToken(grant)
      : auth.accessToken({
        ...grant, clientId: example.connection === "access-key" ? MCP_ACCESS_KEY_CLIENT : "local-conformance",
        org: { ...TEST_ORG, role: example.role, membershipVersion: example.membershipVersion },
      });
  };
  // Start wider than production on purpose. This tests the product's
  // independent scope, principal, role and ACL enforcement in isolation.
  const all = await catalog.issue(names);
  const pages = await check(all, expected);
  // The same product and scopes see two disjoint signed subsets in
  // succession. Every visible name must disappear and reappear exactly
  // where selected. No reset between requests can hide stale results.
  const ordered = [...expected].sort();
  if (ordered.length > 1) {
    for (const parity of [0, 1]) {
      const selected = ordered.filter((_, i) => (i & 1) === parity);
      await check(await catalog.issue(selected), new Set(selected));
    }
  }
  if (ordered.length) {
    await denied();
    await denied({ ...all, catalog: await mcpDigest(["another-catalog", names]) });
  }
  return pages;

  async function denied(selection?: McpListSelection) {
    signal.throwIfAborted();
    const token = await tokenFor(selection);
    const response = await product.fetch(new Request(url, {
      method: "POST", signal, redirect: "manual", headers: {
        authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream",
        "mcp-protocol-version": MCP_STATELESS_VERSION, "mcp-method": "tools/list",
      }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: statelessParams({}) }),
    }));
    // The product profiles send an empty authentication refusal. A
    // response that includes catalog data under that status fails review.
    if ([401, 403].includes(response.status)) {
      try {
        for await (const _ of utf8Chunks(response, 0, signal)) { /* zero bytes allowed */ }
      } catch { throw new Mismatch("selection"); }
      return;
    }
    // Stateless Worker adapters use HTTP 400 for JSON-RPC errors.
    // An unrelated protocol error cannot satisfy this check.
    if (response.status === 200 || response.status === 400) {
      const msg = await readJson(response, 4096, signal).catch(() => null);
      if (record(msg) && msg.id === 1 && msg.jsonrpc === "2.0" && Object.keys(msg).length === 3 &&
          record(msg.error) && msg.error.code === -32001 && typeof msg.error.message === "string" &&
          Object.keys(msg.error).length === 2) return;
    } else await response.body?.cancel();
    throw new Mismatch("selection");
  }

  async function check(selection: McpListSelection, required: ReadonlySet<string>) {
    const token = await tokenFor(selection);
    const session = await openSession(async (address, init) => {
      signal.throwIfAborted();
      if (address !== url || new Headers(init.headers).get("mcp-method") !== "tools/list") throw Error();
      return product.fetch(new Request(address, init));
    }, url, token, signal, MCP_STATELESS_VERSION);

    const missing = new Set(required);
    const { pages } = await walkProductListing(session, signal, item => {
      if (!record(item) || typeof item.name !== "string" || !missing.delete(item.name)) throw new Mismatch("unexpected");
      if (new TextEncoder().encode(JSON.stringify(item)).length > MAX_PRODUCT_TOOL_BYTES ||
          canonicalJson(item) !== reviewed.get(item.name)) throw new Mismatch("metadata", item.name);
    });
    if (missing.size) throw new Mismatch("missing", missing.values().next().value);
    return pages;
  }
}

type Failure = "selection" | "review" | "cases" | "fixture" | "deadline" | "metadata" | "unexpected" | "missing" | "coverage";
const failed = (reason: Failure, index?: number, tool?: string) => ({
  ok: false as const, reason, ...(index === undefined ? {} : { index }), ...(tool ? { tool } : {}),
});

/** Locally attest only that the real listing path agrees with a reviewed
 * artifact for these principals. Never follow a URL, invoke a tool,
 * return a bearer, print tool text, or imply deployment approval. */
export async function verifyMcpDiscovery(fixture: McpDiscoveryFixture) {
  let index: number | undefined;
  try {
    const review = await reviewMcpProduct(fixture.manifest, { listing: fixture.listing });
    if (!review.ok || !review.listingChecked) return failed("review");
    const mcp = AppManifest.parse(fixture.manifest).mcp!;
    const list = record(fixture.listing) ? fixture.listing.tools : fixture.listing;
    if (!Array.isArray(list)) return failed("review");
    const reviewed = new Map<string, string>(list.map(item => [item.name, canonicalJson(item)]));
    // Fingerprint the approved tool JSON as a set ordered by stable local
    // name, independent of page boundaries or the order a handler returns.
    const digest = await reviewedListingDigest(list);
    const inputs = z.array(probe).min(1).max(128).safeParse(fixture.cases ?? defaultCases(mcp.tools));
    const timeout = fixture.timeoutMs ?? 8_000;
    if (!inputs.success || !Number.isSafeInteger(timeout) || timeout < 1 || timeout > 8_000) return failed("cases");
    const possible = new Set(mcp.tools.flatMap(t => t.access!.principals.map(p => p + "/" + t.name)));
    // Every restricted name needs a signed listing for every role,
    // including negative cases with all its scopes present. A narrower
    // record ACL cannot substitute for a positive case for a declared role.
    const roles = new Set(mcp.tools.flatMap(t => t.access!.personRoles ? MemberRole.options.map(r => r + "/" + t.name) : []));
    const planned = [];
    for (const [i, example] of inputs.data.entries()) {
      const scoped = mcp.tools.filter(t => admitsTool(t, example.scopes, example.principal === "person" ? "people" : "agent"));
      const tools = example.principal === "person" ?
        scoped.filter(t => admitsTool(t, example.scopes, "person", example.role)) : scoped;
      const allowed = new Set(tools.map(t => t.name));
      const needed = new Set(scoped.flatMap(t => t.access!.scopes));
      const expected = new Set(example.expected ?? allowed);
      if (!scoped.length || example.scopes.some(s => !needed.has(s)) ||
          [...expected].some(name => !allowed.has(name))) return failed("cases", i);
      for (const name of expected) possible.delete(example.principal + "/" + name);
      if (example.principal === "person") {
        for (const t of scoped) {
          if (t.access?.personRoles && t.access.personRoles.includes(example.role) === expected.has(t.name)) {
            roles.delete(example.role + "/" + t.name);
          }
        }
      }
      planned.push({ example, tools, expected });
    }
    // No missing positive coverage can be excused by a narrow custom case.
    if (possible.size || roles.size) return failed("coverage");
    const auth = await mockIssuer("https://accounts.example.invalid");
    const observations = [];
    for (const [i, { example, tools, expected }] of planned.entries()) {
      index = i;
      try {
        const pages = await withinFixture(timeout, signal =>
          runCase(fixture, auth, i, example, review.app, mcp.url, mcp.tools, tools, expected, reviewed, signal));
        const { expected: _, ...grant } = example;
        // An omitted option and an explicit undefined sign identical claims.
        // Keep the observation encodable as canonical JSON in either case.
        if (grant.principal === "person") {
          if (grant.membershipVersion === undefined) delete grant.membershipVersion;
          if (grant.connection === undefined) delete grant.connection;
        }
        observations.push({ ...grant, pages, tools: expected.size, namesDigest: await mcpDigest([...expected].sort()) });
      } catch (err) {
        if (err instanceof FixtureDeadline) return failed("deadline", i);
        // Include a name only when known independently from the manifest.
        if (err instanceof Mismatch) return failed(err.reason, i, err.tool);
        return failed("fixture", i);
      }
    }
    return { ok: true as const, version: 1 as const, app: review.app, registeredBinding: review.registeredBinding,
      listingDigest: digest, tools: review.toolCount, pairs: mcp.tools.reduce((n, t) => n + t.access!.principals.length, 0),
      observations, callsChecked: false as const, approved: false as const };
  } catch {
    return failed("fixture", index);
  }
}
