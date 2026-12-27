import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { z } from "zod";
import {
  AGENT_ROLE, AppManifest, ETAG_META, MCP_CALL_TTL_SECONDS, MCP_STATELESS_VERSION,
  MemberRole, ToolName, admitsTool, agentSubject, canonicalJson, isMcpPilotRead, mcpPermit,
  strongEtag, type ToolPolicyDeclaration,
} from "@admetos/contracts";
import { appAudience } from "@admetos/sdk/auth";
import {
  createMcpProduct, defineMcpCatalog, type McpCatalog, type McpProductOptions,
  type McpRequestOptions, type McpTool,
} from "@admetos/sdk/mcp";
import { openSession } from "@admetos/sdk/mcp-downstream";
import {
  MAX_RESPONSE_BYTES, argumentNamesMatch, parseJson, record, statelessParams,
} from "@admetos/sdk/mcp-wire";
import { TEST_AGENT, TEST_ORG } from "./issuer.js";
import { FixtureDeadline, withinFixture } from "./mcp-fixture.js";
import { reviewMcpProduct, reviewedListingDigest } from "./mcp-review.js";

const object = z.record(z.string(), z.json());
const fields = {
  tool: ToolName, arguments: object, expected: object,
  etag: z.string().refine(s => strongEtag(s) === s).optional(),
  deniedArguments: object.optional(),
};
const example = z.discriminatedUnion("principal", [
  z.strictObject({ ...fields, principal: z.literal("person"), role: MemberRole }),
  z.strictObject({ ...fields, principal: z.literal("agent") }),
]);
export type McpPilotReadCase = z.infer<typeof example>;

type Access = Pick<McpProductOptions, "authorize" | "loadAuthorization"> |
  Pick<McpRequestOptions, "authorize" | "loadAuthorization">;
export type McpPilotSubject = Access & {
  catalog: McpCatalog;
  /** Remove the permission from this isolated test subject. Do not switch
   * product instances. The next request must see the change. */
  revoke(): void | Promise<void>;
};
export interface McpPilotReadFixture {
  manifest: unknown;
  listing: unknown;
  cases: readonly McpPilotReadCase[];
  /** Local SDK catalog backed by disposable synthetic data only. Never
   * import a real database, linked account, provider client or network. */
  create(index: number, signal: AbortSignal): McpPilotSubject | Promise<McpPilotSubject>;
  /** Per case, including setup, calls and revocation. Up to 8 seconds. */
  timeoutMs?: number;
}

// A private, in-process issuer with no caller-supplied signing key, bearer,
// URL or transport. Sign only the exact local read for the reviewed pilot.
async function localIssuer() {
  const issuer = "https://accounts.example.invalid";
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const header = { alg: "ES256", typ: "at+jwt", kid: "local-read" };
  const jwks = createLocalJWKSet({ keys: [{ ...await exportJWK(publicKey), kid: header.kid, alg: header.alg, use: "sig" }] });
  return {
    issuer, jwks,
    async read(catalog: McpCatalog, tool: ToolPolicyDeclaration, test: McpPilotReadCase, args: object) {
      if (!isMcpPilotRead(tool) || !tool.access || !admitsTool(tool, tool.access.scopes, test.principal, test.principal === "person" ? test.role : undefined)) throw Error();
      const scopes = tool.access.scopes;
      const params = statelessParams({ name: tool.name, arguments: args });
      const permit = await mcpPermit({
        id: catalog.appId, mcp: catalog.mcp.url, protocolVersion: MCP_STATELESS_VERSION, scopes, tools: [tool],
      }, { params });
      const identity = test.principal === "agent"
        ? { client_id: "govern", app: "govern", agent: TEST_AGENT, org: { ...TEST_ORG, role: AGENT_ROLE } }
        : { client_id: "local-conformance", org: { ...TEST_ORG, role: test.role } };
      const token = await new SignJWT({ ...identity, scope: scopes.join(" "), admetos_mcp: permit })
        .setProtectedHeader(header).setIssuer(issuer).setSubject(test.principal === "agent" ? agentSubject(TEST_AGENT.id) : "usr_test0001")
        .setAudience(appAudience(catalog.appId)).setJti(crypto.randomUUID()).setIssuedAt()
        .setExpirationTime(`${MCP_CALL_TTL_SECONDS}s`).sign(privateKey);
      return { params, token };
    },
  };
}

type Reason = "review" | "ineligible" | "cases" | "coverage" | "catalog" | "fixture" | "deadline" |
  "result" | "object" | "revocation";
const failed = (reason: Reason, index?: number) => ({
  ok: false as const, reason, ...(index === undefined ? {} : { index }),
});
type Authority = Awaited<ReturnType<typeof localIssuer>>;
const policy = (t: ToolPolicyDeclaration) => canonicalJson({ ...t, output: t.output ?? "untrusted" });
const denial = canonicalJson({ isError: true, content: [{ type: "text", text: "Access denied. Nothing ran." }] });

async function run(subject: McpPilotSubject, manifest: AppManifest, digest: string, auth: Authority,
  test: McpPilotReadCase, signal: AbortSignal): Promise<Reason | undefined> {
  signal.throwIfAborted();
  const { catalog, authorize, loadAuthorization } = subject;
  const mcp = manifest.mcp!;
  const declarations = new Map(mcp.tools.map(t => [t.name, policy(t)]));
  if (catalog.appId !== manifest.id || catalog.mcp.url !== mcp.url || catalog.mcp.protocolVersion !== MCP_STATELESS_VERSION ||
      catalog.tools.length !== declarations.size || catalog.tools.some(t => declarations.get(t.declaration.name) !== policy(t.declaration)) ||
      await reviewedListingDigest(catalog.tools.map(t => t.wire)) !== digest) return "catalog";
  if (typeof subject.revoke !== "function" || !!authorize === !!loadAuthorization) return "fixture";

  // Observe actual execution after parsing and live authorization. A
  // handler that runs on a denied path cannot pass by hiding its output.
  let executions = 0;
  const tools = catalog.tools.map((tool): McpTool => ({
    ...tool,
    prepare(args) {
      const execute = tool.prepare(args);
      if (!execute) return null;
      return async ctx => { executions++; return execute(ctx); };
    },
  }));
  const checked = defineMcpCatalog(catalog.appId, mcp.url, tools);
  const server = createMcpProduct({
    catalog: checked, issuer: auth.issuer, jwks: auth.jwks, version: "1",
    ...(authorize ? { authorize } : { loadAuthorization: loadAuthorization! }),
  });
  const declaration = mcp.tools.find(t => t.name === test.tool)!;
  const call = async (args: object) => {
    signal.throwIfAborted();
    const { token, params } = await auth.read(checked, declaration, test, args);
    signal.throwIfAborted();
    const session = await openSession(async (url, init) => {
      signal.throwIfAborted();
      if (url !== mcp.url || new Headers(init.headers).get("mcp-method") !== "tools/call") throw Error();
      return server.fetch(new Request(url, init));
    }, mcp.url, token, signal, MCP_STATELESS_VERSION);
    const result = await session.request("tools/call", params);
    signal.throwIfAborted();
    return result;
  };

  const actual = await call(test.arguments);
  if (executions !== 1 || !record(actual) || canonicalJson(actual) !== canonicalJson({
    structuredContent: test.expected,
    content: [{ type: "text", text: JSON.stringify(actual.structuredContent) }],
    ...(test.etag ? { _meta: { [ETAG_META]: test.etag } } : {}),
  })) return "result";
  if (test.deniedArguments && (canonicalJson(await call(test.deniedArguments)) !== denial || executions !== 1)) return "object";
  await subject.revoke();
  if (canonicalJson(await call(test.arguments)) !== denial || executions !== 1) return "revocation";
}
/** Verify only reviewed, entirely read-only SDK pilots. Every tool and
 * principal must have a positive case followed by live revocation. Cases
 * and results are bounded local fixtures and never part of the report. */
export async function verifyMcpPilotReads(fixture: McpPilotReadFixture) {
  let index: number | undefined;
  try {
    const review = await reviewMcpProduct(fixture.manifest, { listing: fixture.listing });
    if (!review.ok || !review.listingChecked) return failed("review");
    const manifest = AppManifest.parse(fixture.manifest);
    const tools = manifest.mcp!.tools;
    if (!tools.length || !tools.every(isMcpPilotRead)) return failed("ineligible");
    const list = record(fixture.listing) ? fixture.listing.tools : fixture.listing;
    if (!Array.isArray(list)) return failed("review");
    const digest = await reviewedListingDigest(list);
    const schemas = new Map(list.map(t => [t.name, t.inputSchema]));
    const timeout = fixture.timeoutMs ?? 8_000;
    if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 8_000 || !Array.isArray(fixture.cases) ||
        !fixture.cases.length || fixture.cases.length > 1_000) return failed("cases");
    const pairs = new Set(tools.flatMap(t => t.access!.principals.map(p => p + "/" + t.name)));
    const covered = new Set<string>();
    const cases: McpPilotReadCase[] = [];
    let bytes = 0;
    for (const [i, item] of fixture.cases.entries()) {
      index = i;
      try {
        const text = JSON.stringify(item);
        const size = new TextEncoder().encode(text).length;
        bytes += size;
        if (size > 128 * 1024 || bytes > MAX_RESPONSE_BYTES) return failed("cases", i);
        parseJson(text);
        const test = example.parse(item);
        const key = test.principal + "/" + test.tool;
        const schema = schemas.get(test.tool);
        if (!pairs.has(key) || !argumentNamesMatch(schema, test.arguments) ||
            (test.deniedArguments && (!argumentNamesMatch(schema, test.deniedArguments) ||
              canonicalJson(test.arguments) === canonicalJson(test.deniedArguments)))) return failed("cases", i);
        covered.add(key);
        cases.push(test);
      } catch { return failed("cases", i); }
    }
    if (covered.size !== pairs.size) return failed("coverage");
    index = undefined;
    const auth = await localIssuer();
    const observations = [];
    for (const [i, test] of cases.entries()) {
      index = i;
      const reason = await withinFixture(timeout, async signal =>
        run(await fixture.create(i, signal), manifest, digest, auth, test, signal));
      if (reason) return failed(reason, i);
      observations.push({ tool: test.tool, principal: test.principal,
        ...(test.principal === "person" ? { role: test.role } : {}),
        objectDenial: !!test.deniedArguments, revoked: true as const });
    }
    return {
      ok: true as const, version: 1 as const, app: review.app,
      registeredBinding: review.registeredBinding, listingDigest: digest,
      tools: tools.length, pairs: pairs.size, executions: cases.length,
      denials: cases.length + observations.filter(o => o.objectDenial).length,
      observations, approved: false as const,
    };
  } catch (err) {
    return failed(err instanceof FixtureDeadline ? "deadline" : "fixture", index);
  }
}
