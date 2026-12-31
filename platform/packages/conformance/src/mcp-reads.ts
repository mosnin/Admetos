import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { z } from "zod";
import {
  AGENT_ROLE, AppManifest, ETAG_META, MCP_CALL_TTL_SECONDS, MCP_STATELESS_VERSION,
  MemberRole, MembershipVersion, ToolName, admitsTool, agentSubject, canonicalJson, isMcpPilotRead, mcpPermit,
  MCP_ACCESS_KEY_CLIENT, RECEIPT_ID_HEADER, mcpFixedReadProof, strongEtag, type ToolPolicyDeclaration,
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
import { orgClaim, TEST_AGENT, TEST_ORG } from "./issuer.js";
import { FixtureDeadline, personFields, withinFixture } from "./mcp-fixture.js";
import { reviewMcpProduct, reviewedListingDigest } from "./mcp-review.js";

const object = z.record(z.string(), z.json());
const fields = {
  tool: ToolName, arguments: object, expected: object,
  etag: z.string().refine(s => strongEtag(s) === s).optional(),
  deniedArguments: object.optional(),
};
const example = z.discriminatedUnion("principal", [
  z.strictObject({ ...fields, principal: z.literal("person"), ...personFields }),
  z.strictObject({ ...fields, principal: z.literal("agent") }),
]);
export type McpPilotReadCase = z.infer<typeof example>;

/** Same test subject, role and request, a distinct tenant. */
export const TEST_MCP_OTHER_ORG_ID = "org_test0002";
const other = z.discriminatedUnion("access", [
  z.strictObject({ access: z.literal("deny") }),
  z.strictObject({ access: z.literal("allow"), expected: object, etag: fields.etag }),
]);
const isolated = z.discriminatedUnion("principal", [
  example.options[0].extend({ other, otherMembershipVersion: MembershipVersion.optional() }),
  example.options[1].extend({ other }),
]);
export type McpPilotIsolationCase = z.infer<typeof isolated>;
type Trial = McpPilotReadCase | McpPilotIsolationCase;
const hasPeer = (test: Trial): test is McpPilotIsolationCase => "other" in test;

type Access = Pick<McpProductOptions, "authorize" | "loadAuthorization"> |
  Pick<McpRequestOptions, "authorize" | "loadAuthorization" | "includeReadContext">;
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

export interface McpPilotIsolationFixture extends Omit<McpPilotReadFixture, "cases"> {
  /** One or more examples for every allowed role and tool. In each
   * disposable fixture, revoke only the first workspace's access. */
  cases: readonly McpPilotIsolationCase[];
}

type TrialGrant = "ordinary" | "fixed" | "metered" | "both";

// A private, in-process issuer with no caller-supplied signing key, bearer,
// URL or transport. Sign only the exact local read for the reviewed pilot.
async function localIssuer() {
  const issuer = "https://accounts.example.invalid";
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const header = { alg: "ES256", typ: "at+jwt", kid: "local-read" };
  const jwks = createLocalJWKSet({ keys: [{ ...await exportJWK(publicKey), kid: header.kid, alg: header.alg, use: "sig" }] });
  return {
    issuer, jwks,
    async read(catalog: McpCatalog, tool: ToolPolicyDeclaration, test: Trial, args: object, peer: boolean, mode: TrialGrant) {
      if (!isMcpPilotRead(tool) || !tool.access || !admitsTool(tool, tool.access.scopes, test.principal, test.principal === "person" ? test.role : undefined)) throw Error();
      const scopes = tool.access.scopes;
      const params = statelessParams({ name: tool.name, arguments: args });
      const limited = mode === "both" || mode === "metered";
      const fixed = mode === "both" || mode === "fixed";
      const receipt = tool.readTicket ? crypto.randomUUID() : undefined;
      const fixedInput = fixed ? await mcpFixedReadProof(crypto.randomUUID(), catalog.appId, tool.name, args) : undefined;
      if (fixed && !fixedInput) throw Error();
      const permit = await mcpPermit({
        id: catalog.appId, mcp: catalog.mcp.url, protocolVersion: MCP_STATELESS_VERSION, scopes, tools: [tool],
      }, { params, receipt, fixedInput });
      const role = test.principal === "agent" ? AGENT_ROLE : test.role;
      const org = peer ? orgClaim(TEST_MCP_OTHER_ORG_ID, role) : { ...TEST_ORG, role };
      if (test.principal === "person") {
        const version = peer && hasPeer(test) && test.otherMembershipVersion !== undefined
          ? test.otherMembershipVersion : test.membershipVersion;
        if (version !== undefined) org.membershipVersion = version;
      }
      // OAuth tickets always carry both restrictions and the issuer marker.
      // For weaker fixed-only and metered-only probes use a key, the
      // credential class which can carry these individual restrictions.
      const oauth = test.principal === "person" && test.connection === "oauth";
      const key = test.principal === "person" &&
        (test.connection === "access-key" || (!!tool.readTicket && (!oauth || mode === "fixed" || mode === "metered")));
      const identity = test.principal === "agent"
        ? { client_id: "govern", app: "govern", agent: TEST_AGENT, org,
          ...(fixed && { admetos_agent_input: limited ? "once" : true }) }
        : { client_id: key ? MCP_ACCESS_KEY_CLIENT : "local-conformance", org,
          ...(oauth && mode === "both" && { admetos_oauth_ticket: true }) };
      const id = crypto.randomUUID().replaceAll("-", "");
      const token = await new SignJWT({ ...identity, scope: scopes.join(" "),
        admetos_mcp: limited ? { ...permit, singleUse: true } : permit })
        .setProtectedHeader(header).setIssuer(issuer).setSubject(test.principal === "agent" ? agentSubject(TEST_AGENT.id) : "usr_test0001")
        .setAudience(appAudience(catalog.appId)).setJti(id).setIssuedAt()
        .setExpirationTime(`${MCP_CALL_TTL_SECONDS}s`).sign(privateKey);
      return { params, token, id, receipt };
    },
  };
}

type Reason = "review" | "ineligible" | "cases" | "coverage" | "catalog" | "fixture" | "deadline" | "ticket" |
  "result" | "object" | "revocation" | "workspace" | "overlap" | "neighbor";
const failed = (reason: Reason, index?: number) => ({
  ok: false as const, reason, ...(index === undefined ? {} : { index }),
});
type Authority = Awaited<ReturnType<typeof localIssuer>>;
const policy = (t: ToolPolicyDeclaration) => canonicalJson({ ...t, output: t.output ?? "untrusted" });
const denial = canonicalJson({ isError: true, content: [{ type: "text", text: "Access denied. Nothing ran." }] });

async function run(subject: McpPilotSubject, manifest: AppManifest, digest: string, auth: Authority,
  test: Trial, signal: AbortSignal): Promise<Reason | undefined> {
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
  const executions = new Map<string, string[]>();
  const tools = catalog.tools.map((tool): McpTool => ({
    ...tool,
    prepare(args, validated) {
      const execute = tool.prepare(args, validated);
      if (!execute) return null;
      return async ctx => {
        const { tokenId, org } = ctx.principal;
        const entries = executions.get(tokenId) ?? [];
        entries.push(org.id);
        executions.set(tokenId, entries);
        return execute(ctx);
      };
    },
  }));
  const checked = defineMcpCatalog(catalog.appId, mcp.url, tools);
  // Per synthetic subject only. Shared storage has a separate,
  // provider-specific conformance test and must be verified independently.
  const spent = new Set<string>();
  const server = createMcpProduct({
    redemptions: { async redeem(ticket) {
      if (spent.has(ticket)) return false;
      spent.add(ticket);
      return true;
    } },
    catalog: checked, issuer: auth.issuer, jwks: auth.jwks, version: "1",
    ...(authorize ? { authorize } : {
      loadAuthorization: loadAuthorization!,
      ...("includeReadContext" in subject && subject.includeReadContext ? { includeReadContext: true as const } : {}),
    }),
  });
  const declaration = mcp.tools.find(t => t.name === test.tool)!;
  const ticket = declaration.readTicket;
  const grant: TrialGrant = !ticket ? "ordinary" :
    ticket === "single-use" && test.principal === "person" && test.connection !== "oauth" ? "metered" : "both";
  const prepare = async (args: object, peer: boolean, value: { expected: object; etag?: string } | null, weak?: TrialGrant) => {
    signal.throwIfAborted();
    const { token, params, id, receipt } = await auth.read(checked, declaration, test, args, peer, weak ?? grant);
    signal.throwIfAborted();
    const session = await openSession(async (url, init) => {
      signal.throwIfAborted();
      if (url !== mcp.url || new Headers(init.headers).get("mcp-method") !== "tools/call") throw Error();
      return server.fetch(new Request(url, init));
    }, mcp.url, token, signal, MCP_STATELESS_VERSION);
    return async (replay = false) => {
      signal.throwIfAborted();
      const actual = await session.request("tools/call", params, receipt ? { [RECEIPT_ID_HEADER]: receipt } : undefined);
      signal.throwIfAborted();
      const entries = executions.get(id);
      if (weak || replay) {
        const text = replay ? "Read grant unavailable. Do not repeat this request." :
          "This read requires a stronger grant. Nothing ran.";
        return (entries?.length ?? 0) === Number(replay) &&
          canonicalJson(actual) === canonicalJson({ isError: true, content: [{ type: "text", text }] });
      }
      if (!value) return !entries && canonicalJson(actual) === denial;
      return entries?.length === 1 && entries[0] === (peer ? TEST_MCP_OTHER_ORG_ID : TEST_ORG.id) &&
        record(actual) && canonicalJson(actual) === canonicalJson({
          structuredContent: value.expected,
          content: [{ type: "text", text: JSON.stringify(actual.structuredContent) }],
          ...(value.etag ? { _meta: { [ETAG_META]: value.etag } } : {}),
        });
    };
  };
  const call = async (...args: Parameters<typeof prepare>) => {
    const send = await prepare(...args);
    return send();
  };
  if (ticket) {
    for (const weak of weaker(ticket, test.principal)) {
      if (!await call(test.arguments, false, null, weak) || spent.size) return "ticket";
    }
  }
  const first = await prepare(test.arguments, false, test);
  if (!await first()) return "result";
  if (ticket && (!await first(true) || spent.size !== 1)) return "ticket";
  if (test.deniedArguments && !await call(test.deniedArguments, false, null)) return "object";
  if (hasPeer(test)) {
    const peer = test.other.access === "allow" ? test.other : null;
    if (!await call(test.arguments, true, peer)) return "workspace";
    // Finish signing both grants before starting either read on this
    // handler. Reverse send order after revoking just the first workspace.
    const [sendHere, sendThere] = await Promise.all([prepare(test.arguments, false, test), prepare(test.arguments, true, peer)]);
    const before = await Promise.all([sendHere(), sendThere()]);
    if (!before.every(Boolean)) return "overlap";
    await subject.revoke();
    const [verifyPeer, verifyRevoked] = await Promise.all([prepare(test.arguments, true, peer), prepare(test.arguments, false, null)]);
    const [unchanged, stopped] = await Promise.all([verifyPeer(), verifyRevoked()]);
    if (!stopped) return "revocation";
    if (!unchanged) return "neighbor";
    return;
  }
  await subject.revoke();
  if (!await call(test.arguments, false, null)) return "revocation";
}

function weaker(ticket: ToolPolicyDeclaration["readTicket"], principal: Trial["principal"]): TrialGrant[] {
  if (!ticket) return [];
  const grants: TrialGrant[] = ["ordinary"];
  if (principal === "agent" || ticket === "fixed-single-use") grants.push("fixed");
  if (principal === "person" && ticket === "fixed-single-use") grants.push("metered");
  return grants;
}

/** Verify only reviewed, entirely read-only SDK pilots. Every tool and
 * principal must have a positive case followed by live revocation. Cases
 * and results are bounded local fixtures and never part of the report. */
export async function verifyMcpPilotReads(fixture: McpPilotReadFixture) {
  return verify(fixture, false);
}

/** Exercise every eligible pilot role on two local workspaces. Refuse
 * indistinguishable positive outcomes. Never return arguments or records. */
export async function verifyMcpPilotIsolation(fixture: McpPilotIsolationFixture) {
  return verify(fixture, true);
}

async function verify(fixture: McpPilotReadFixture, isolation: boolean) {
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
        !fixture.cases.length || fixture.cases.length > (isolation ? 2_000 : 1_000)) return failed("cases");
    const pairs = new Set(tools.flatMap(t => t.access!.principals.map(p => p + "/" + t.name)));
    const roles = new Set(tools.flatMap(t => t.access!.principals.flatMap(p =>
      (p === "agent" ? [AGENT_ROLE] : t.access!.personRoles ?? MemberRole.options).map(role => role + "/" + t.name))));
    const covered = new Set<string>();
    const tested = new Set<string>();
    const cases: Trial[] = [];
    let bytes = 0;
    for (const [i, item] of fixture.cases.entries()) {
      index = i;
      try {
        const text = JSON.stringify(item);
        const size = new TextEncoder().encode(text).length;
        bytes += size;
        if (size > 128 * 1024 || bytes > MAX_RESPONSE_BYTES) return failed("cases", i);
        parseJson(text);
        const test = isolation ? isolated.parse(item) : example.parse(item);
        const key = test.principal + "/" + test.tool;
        const actor = (test.principal === "agent" ? AGENT_ROLE : test.role) + "/" + test.tool;
        if (isolation && (!roles.has(actor) || (hasPeer(test) && test.other.access === "allow" &&
            canonicalJson(test.expected) === canonicalJson(test.other.expected)))) return failed("cases", i);
        const schema = schemas.get(test.tool);
        if (!pairs.has(key) || !argumentNamesMatch(schema, test.arguments) ||
            (test.deniedArguments && (!argumentNamesMatch(schema, test.deniedArguments) ||
              canonicalJson(test.arguments) === canonicalJson(test.deniedArguments)))) return failed("cases", i);
        covered.add(key);
        tested.add(actor);
        cases.push(test);
      } catch { return failed("cases", i); }
    }
    if (covered.size !== pairs.size || (isolation && tested.size !== roles.size)) return failed("coverage");
    index = undefined;
    const auth = await localIssuer();
    const observations = [];
    let executions = 0, denials = 0;
    for (const [i, test] of cases.entries()) {
      index = i;
      const reason = await withinFixture(timeout, async signal =>
        run(await fixture.create(i, signal), manifest, digest, auth, test, signal));
      if (reason) return failed(reason, i);
      const peerVisible = hasPeer(test) && test.other.access === "allow";
      executions += isolation ? (peerVisible ? 5 : 2) : 1;
      denials += 1 + Number(!!test.deniedArguments) + (isolation && !peerVisible ? 3 : 0);
      const ticket = tools.find(t => t.name === test.tool)?.readTicket;
      const weakerRejected = weaker(ticket, test.principal).length;
      if (ticket) denials += weakerRejected + 1;
      observations.push({ tool: test.tool, principal: test.principal,
        ...(ticket && { readTicket: ticket, weakerRejected, replayRejected: true as const }),
        ...(test.principal === "person" ? {
          role: test.role,
          ...(test.connection && { connection: test.connection }),
          ...(test.membershipVersion !== undefined && { membershipVersion: test.membershipVersion }),
          ...(hasPeer(test) && test.otherMembershipVersion !== undefined && { otherMembershipVersion: test.otherMembershipVersion }),
        } : {}),
        ...(hasPeer(test) ? { otherAccess: test.other.access } : {}),
        objectDenial: !!test.deniedArguments, revoked: true as const });
    }
    return {
      ok: true as const, version: 1 as const, app: review.app,
      registeredBinding: review.registeredBinding, listingDigest: digest,
      tools: tools.length, pairs: pairs.size, executions, denials,
      ...(isolation ? { isolation: 1 as const, rolePairs: tested.size, parallelPairs: 2 * cases.length } : {}),
      observations, approved: false as const,
    };
  } catch (err) {
    return failed(err instanceof FixtureDeadline ? "deadline" : "fixture", index);
  }
}
