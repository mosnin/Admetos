import { EventEnvelope, EventObjectData, MCP_AUDIENCE, OBJECT_URN_PATTERN, objectUrl, parseUrn, type AppManifest } from "@admetos/contracts";
import { appAudience, checkManifest, signWebhook } from "@admetos/sdk";
import { createEvent } from "@admetos/sdk";
import { mockIssuer, TEST_ORG, type MockIssuer } from "./issuer.js";
import { installableScopes, type Check, type RunContext } from "./check.js";
import { INBOUND_CHECKS } from "./inbound.js";
import { OUTBOUND_CHECKS } from "./outbound.js";
import { POLICY_CHECKS } from "./policy.js";

export { mockIssuer, TEST_AGENT, TEST_ORG, type MockIssuer } from "./issuer.js";
export { FAKE_TOKEN_TTL_SECONDS, recordingBus, untracedRequests, type FakeSubscription, type IssuedToken, type RecordedRequest, type RecordingBus } from "./bus.js";
export { DELIVERY_TRACEPARENT, ENVELOPE_TRACEPARENT, SIGNATURE_WINDOW_SECONDS } from "./check.js";
export { OTHER_ORG_ID } from "./inbound.js";

export type MemberRole = "owner" | "admin" | "member";

/** A person the lifecycle checks ask the app to hold, as if they had signed in and done some work. */
export interface SeededMember {
  org: string;
  userId: string;
  role: MemberRole;
  /** `${givenName} ${familyName}`, as the ID token's `name` carries it. */
  name: string;
  givenName: string;
  familyName: string;
  email: string;
}

/**
 * The fake platform an app's outbound calls talk to: hand these to the code
 * under test in place of the real ones. `fetch` answers the bus at
 * `eventsUrl` and the token endpoint at `${issuer}/oauth2/token`
 * (`recordingBus`); nothing leaves the process.
 */
export interface FakePlatform {
  fetch: typeof fetch;
  eventsUrl: string;
  issuer: string;
}

/**
 * The offline conformance suite. An app passes it before it can be listed.
 * Each check is a named, independent assertion so a failure says exactly what
 * to fix. The app supplies adapters; the suite supplies hostile inputs.
 */
export interface AppUnderTest {
  manifest: unknown;
  /** Resolve true if the app accepts this bearer token for a protected call. */
  acceptsToken?: (token: string) => Promise<boolean>;
  /**
   * Resolve true if the app accepts this token on a call only people may make.
   * Defaults to `acceptsToken` when the manifest declares no `auth.agents`: an
   * app that accepts no agents must refuse agent tokens everywhere.
   */
  acceptsPersonToken?: (token: string) => Promise<boolean>;
  /** Resolve true if the app accepts this agent token on a call agents may make (apps that declare `auth.agents`). */
  acceptsAgentToken?: (token: string) => Promise<boolean>;
  /**
   * The scopes the call behind `acceptsToken` needs, at least one of them.
   * Runs `token.missing-scope-refused`: a person token granting every
   * declared scope except these must be refused. Name one scope to check it
   * alone. Every token the suite expects accepted carries all of `auth.scopes`.
   */
  requiredScopes?: string[];
  /** As `requiredScopes`, for `acceptsAgentToken`, from `auth.agents.scopes` (`token.agent-missing-scope-refused`). */
  requiredAgentScopes?: string[];
  /** Hand a webhook delivery to the app; resolve its HTTP status. */
  receiveWebhook?: (body: string, headers: Record<string, string>) => Promise<number>;
  /**
   * Hand a back-channel logout token to the app; resolve its HTTP status.
   * Accounts addresses logout tokens to the app's OAuth client id; this suite
   * uses the manifest id in its place, so verify with
   * `admetosVerifier({ audience, clientId })` and pass the manifest id as
   * `clientId` here.
   */
  receiveLogout?: (logoutToken: string) => Promise<number>;
  /** Secret the app uses to verify webhooks in this run. */
  webhookSecret?: string;
  /**
   * Events the app publishes about its records, as it would send them: one of
   * each type is enough. Each must name its record by URN (`subject`) and
   * carry shared-model data that holds (ADR 0015).
   */
  objectEvents?: () => Promise<unknown[]>;

  // ---- receiving events (ADR 0024, specs/events.md) ----------------------

  /**
   * Everything the app holds, as JSON. The redelivery, cross-org and erasure
   * checks compare it before and after a delivery, and search it for an
   * erased person's name.
   */
  snapshot?: () => Promise<unknown>;
  /**
   * Top-level keys of `snapshot` that are delivery bookkeeping, not domain
   * state: a ledger of the (org, event id) pairs received, so a redelivery is
   * recognised whatever it asked for, and its retry counters. The redelivery
   * and cross-org checks compare the snapshot without them; the erasure check
   * still searches them for names. Only bookkeeping may be listed here:
   * memberships, profiles, sessions, tokens and work records are domain
   * state, and a change to them is exactly what those checks look for.
   */
  bookkeeping?: string[];
  /**
   * An event the app acts on, of a type its manifest subscribes to, in
   * `TEST_ORG`. A new event (its own id) on every call. The suite signs and
   * delivers it through `receiveWebhook`, and hands it to `react`.
   */
  inboundEvent?: () => Promise<unknown>;
  /**
   * Supply this when the app declares that it handles a record's events in
   * order. `events(key)` returns at least three events about one record, in
   * the order they were published; each key names a different record and the
   * same sequence otherwise. `state(subject)` is what the app holds for that
   * record. The suite numbers them (`subjectseq`), delivers one key's in
   * order and the other's out of order, and compares the two states.
   */
  ordering?: { events(key: string): Promise<unknown[]>; state(subject: string): Promise<unknown> };
  /**
   * For the Accounts lifecycle events the manifest subscribes to.
   * `seed` makes the app hold a member with one work record of theirs (a
   * task, a document); `role` is the role it holds for them, null when they
   * have no access; `workRecords` counts the org's work records.
   */
  members?: {
    seed(member: SeededMember): Promise<void>;
    role(org: string, userId: string): Promise<MemberRole | null>;
    workRecords(org: string): Promise<number>;
  };

  // ---- acting on events -------------------------------------------------

  /**
   * Run the app's handler for a signed delivery (the `inboundEvent`, as the
   * bus sends it, `traceparent` header included), with `platform` in place of
   * the real fetch and bus URL. The handler publishes its reaction through
   * `platform.fetch` to `platform.eventsUrl`. Rejecting is allowed: the bus
   * fails the first publish on purpose, and the suite delivers again.
   */
  react?: (body: string, headers: Record<string, string>, platform: FakePlatform) => Promise<unknown>;

  // ---- calling Admetos on its own ------------------------------------------

  /**
   * Run the calls the app makes to Admetos on its own, not in reaction to a
   * delivery: publish an event about one of its records, ensure its
   * subscriptions, mint the machine token those need. Through
   * `platform.fetch`, to `platform.eventsUrl` and `platform.issuer`, as its
   * real code does them (a cron, a mutation's after-commit hook).
   * `trace.self-initiated-traceparent` checks every one carries a trace.
   */
  publish?: (platform: FakePlatform) => Promise<unknown>;

  // ---- the policy plane (ADR 0025) ---------------------------------------

  /** The app's MCP `tools/list` result (or its `tools` array), as its endpoint answers it. */
  mcpTools?: () => Promise<unknown>;
  /** Names of tools that spend money (pay, buy, top up). Each must be declared external, with the billing area. */
  spendingTools?: string[];
}

export interface CheckResult {
  id: string;
  ok: boolean;
  detail?: string;
}

type TokenAdapter = "acceptsToken" | "acceptsPersonToken" | "acceptsAgentToken";

/**
 * Token checks mint for the app's audience as Accounts does: `appAudience(id)`
 * (`urn:admetos:app:<id>`), never the bare manifest id.
 */
const expectToken = (want: boolean, make: (iss: MockIssuer, audience: string) => Promise<string>, adapter: TokenAdapter = "acceptsToken"): Check["run"] =>
  async (app, iss, appId) => {
    const got = await app[adapter]!(await make(iss, appAudience(appId)));
    return got === want ? null : want ? "valid token was refused" : "token was accepted but must be refused";
  };

/**
 * The scopes Accounts would grant this app: a person consents to every scope
 * in `auth.scopes`; an agent holds `auth.agents.scopes`. An app that declares
 * no agents gets its installable scopes on the agent tokens it must refuse,
 * so it refuses them for being agents, not for lacking a scope.
 */
export function grantedScopes(m: AppManifest): { person: string[]; agent: string[] } {
  const installable = installableScopes(m);
  return { person: [...m.auth.scopes], agent: m.auth.agents ? [...m.auth.agents.scopes] : installable.length ? installable : ["org:read"] };
}

/**
 * The issuer as the checks use it: a token a check does not scope carries the
 * scopes Accounts would grant, so an app that enforces scopes passes the
 * accepting checks and refuses the hostile tokens for the flaw each one has.
 */
function grantingIssuer(iss: MockIssuer, m: AppManifest): MockIssuer {
  const g = grantedScopes(m);
  return {
    ...iss,
    accessToken: (o) => iss.accessToken({ ...o, scope: o.scope ?? g.person.join(" ") }),
    agentToken: (o) => iss.agentToken({ ...o, scope: o.scope ?? g.agent.join(" ") }),
  };
}

/** A token granting every declared scope but the required ones must be refused. */
const missingScope =
  (adapter: TokenAdapter, required: (app: AppUnderTest) => string[], declared: (m: AppManifest) => readonly string[], where: string, make: (iss: MockIssuer, audience: string, scope: string) => Promise<string>): Check["run"] =>
  async (app, iss, appId, m) => {
    const needs = required(app);
    if (!needs.length) return "no required scopes were named; name the scopes the call needs";
    const undeclared = needs.filter((s) => !declared(m).includes(s));
    if (undeclared.length) return `${undeclared.join(", ")} not in ${where}, so no token Accounts mints for this app grants it`;
    const rest = declared(m).filter((s) => !needs.includes(s));
    const accepted = await app[adapter]!(await make(iss, appAudience(appId), rest.join(" ")));
    return accepted ? `a token granting ${rest.length ? rest.join(" ") : "no scope"} and none of ${needs.join(", ")} was accepted; enforce the call's scopes` : null;
  };

const CHECKS: Check[] = [
  { id: "token.valid-accepted", needs: ["acceptsToken"], run: expectToken(true, (i, a) => i.accessToken({ audience: a })) },
  { id: "token.expired-refused", needs: ["acceptsToken"], run: expectToken(false, (i, a) => i.accessToken({ audience: a, expiresIn: Math.floor(Date.now() / 1000) - 120 })) },
  { id: "token.wrong-audience-refused", needs: ["acceptsToken"], run: expectToken(false, (i) => i.accessToken({ audience: appAudience("some-other-app") })) },
  { id: "token.wrong-issuer-refused", needs: ["acceptsToken"], run: expectToken(false, (i, a) => i.accessToken({ audience: a, issuer: "https://accounts.evil.example" })) },
  { id: "token.missing-org-refused", needs: ["acceptsToken"], run: expectToken(false, (i, a) => i.accessToken({ audience: a, org: null })) },
  { id: "token.id-token-refused", needs: ["acceptsToken"], run: expectToken(false, (i, a) => i.accessToken({ audience: a, typ: "JWT" })) },
  {
    id: "token.unsigned-refused",
    needs: ["acceptsToken"],
    run: expectToken(false, async (i, a) => {
      const [, payload] = (await i.accessToken({ audience: a })).split(".");
      const header = btoa(JSON.stringify({ alg: "none", typ: "at+jwt" })).replace(/=+$/, "");
      return `${header}.${payload}.`;
    }),
  },
  {
    id: "token.missing-scope-refused",
    needs: ["acceptsToken", "requiredScopes"],
    run: missingScope("acceptsToken", (a) => a.requiredScopes!, (m) => m.auth.scopes, "auth.scopes", (i, audience, scope) => i.accessToken({ audience, scope })),
  },
  { id: "token.agent-refused-for-people", needs: ["acceptsPersonToken"], run: expectToken(false, (i, a) => i.agentToken({ audience: a }), "acceptsPersonToken") },
  { id: "token.agent-valid-accepted", needs: ["acceptsAgentToken"], run: expectToken(true, (i, a) => i.agentToken({ audience: a }), "acceptsAgentToken") },
  {
    id: "token.agent-missing-scope-refused",
    needs: ["acceptsAgentToken", "requiredAgentScopes"],
    run: missingScope("acceptsAgentToken", (a) => a.requiredAgentScopes!, (m) => m.auth.agents?.scopes ?? [], "auth.agents.scopes", (i, audience, scope) => i.agentToken({ audience, scope })),
  },
  {
    id: "token.agent-person-token-refused",
    needs: ["acceptsAgentToken"],
    run: expectToken(false, (i, a) => i.accessToken({ audience: a }), "acceptsAgentToken"),
  },
  {
    // The gateway's token is for the gateway alone; an app takes only the exchanged token for its own audience (ADR 0012).
    id: "mcp.gateway-token-refused",
    needs: ["acceptsToken"],
    when: (m) => m.mcp !== undefined,
    run: expectToken(false, (i) => i.accessToken({ audience: MCP_AUDIENCE })),
  },
  {
    id: "webhook.signed-accepted",
    needs: ["receiveWebhook", "webhookSecret"],
    async run(app) {
      const body = JSON.stringify(sampleEvent());
      const status = await app.receiveWebhook!(body, { "admetos-signature": await signWebhook(app.webhookSecret!, body), "content-type": "application/json" });
      return status >= 200 && status < 300 ? null : `signed delivery got ${status}`;
    },
  },
  {
    id: "webhook.unsigned-refused",
    needs: ["receiveWebhook"],
    async run(app) {
      const status = await app.receiveWebhook!(JSON.stringify(sampleEvent()), { "content-type": "application/json" });
      return status >= 400 ? null : `unsigned delivery got ${status}`;
    },
  },
  {
    id: "webhook.tampered-refused",
    needs: ["receiveWebhook", "webhookSecret"],
    async run(app) {
      const body = JSON.stringify(sampleEvent());
      const header = await signWebhook(app.webhookSecret!, body);
      const status = await app.receiveWebhook!(body.replace("task", "tusk"), { "admetos-signature": header, "content-type": "application/json" });
      return status >= 400 ? null : `tampered delivery got ${status}`;
    },
  },
  {
    id: "webhook.stale-refused",
    needs: ["receiveWebhook", "webhookSecret"],
    async run(app) {
      const body = JSON.stringify(sampleEvent());
      const header = await signWebhook(app.webhookSecret!, body, Math.floor(Date.now() / 1000) - 3600);
      const status = await app.receiveWebhook!(body, { "admetos-signature": header, "content-type": "application/json" });
      return status >= 400 ? null : `replayed delivery got ${status}`;
    },
  },
  {
    // Every declared kind opens on the app's own hosts, with the record's id in the URL.
    id: "objects.urls-on-app-hosts",
    needs: [],
    when: (m) => m.objects.length > 0,
    async run(_app, _iss, appId, m) {
      const hosts = new Set([m.homepage, ...m.auth.redirectUris].map((u) => new URL(u).host));
      const problems = m.objects.flatMap((o) => {
        const url = objectUrl(`urn:admetos:${appId}:${o.kind}:conformance-1`, m.objects);
        if (!url) return [`${o.kind}: no url`];
        const u = new URL(url);
        if (u.protocol !== "https:" || !hosts.has(u.host)) return [`${o.kind}: ${url} is not on the app's hosts`];
        return url.includes("conformance-1") ? [] : [`${o.kind}: ${url} does not carry the id`];
      });
      return problems.length ? problems.join("; ") : null;
    },
  },
  {
    id: "objects.events-name-their-record",
    needs: ["objectEvents"],
    async run(app, _iss, _appId, m) {
      const events = await app.objectEvents!();
      if (!events.length) return "objectEvents returned no events";
      const problems = events.flatMap((e, i) => objectEventProblems(m, e).map((p) => `events[${i}]: ${p}`));
      return problems.length ? problems.join("; ") : null;
    },
  },
  {
    id: "logout.backchannel-accepted",
    needs: ["receiveLogout"],
    required: (m) => (m.auth.backchannelLogoutUri ? "declares backchannelLogoutUri" : null),
    async run(app, iss, appId) {
      const status = await app.receiveLogout!(await iss.logoutToken({ audience: appId, sid: "sess_test" }));
      return status === 200 || status === 204 ? null : `logout got ${status}`;
    },
  },
];

/**
 * What is wrong with an event an app publishes about one of its records:
 * a valid envelope in its own namespace, of a type it declares, whose subject
 * is the URN of a kind it declares, and whose data holds the shared model
 * (a card of the declared universal kind, links with closed relations).
 */
export function objectEventProblems(m: AppManifest, input: unknown): string[] {
  const parsed = EventEnvelope.safeParse(input);
  if (!parsed.success) return parsed.error.issues.map((i) => `${i.path.join(".") || "(envelope)"}: ${i.message}`);
  const e = parsed.data;
  const problems: string[] = [];
  if (!e.type.startsWith(`com.admetos.${m.id}.`) || !e.source.match(new RegExp(`^adm://${m.id}(/|$)`))) problems.push(`${e.type} from ${e.source} is outside ${m.id}`);
  else if (!m.events.publishes.some((p) => p.type === e.type)) problems.push(`${e.type} is not in events.publishes`);
  if (!e.subject || !OBJECT_URN_PATTERN.test(e.subject)) return [...problems, "subject is not an object urn (urn:admetos:<app>:<kind>:<id>)"];
  const urn = parseUrn(e.subject);
  if (!urn || urn.app !== m.id) return [...problems, `subject ${e.subject} is not a record of ${m.id}`];
  const decl = m.objects.find((o) => o.kind === urn.kind);
  if (!decl) problems.push(`subject kind ${urn.kind} is not declared in objects`);
  const data = EventObjectData.safeParse(e.data ?? {});
  if (!data.success) return [...problems, ...data.error.issues.map((i) => `data.${i.path.join(".")}: ${i.message}`)];
  if (decl && data.data.object && data.data.object.is !== decl.is) problems.push(`data.object is ${data.data.object.is}, but ${urn.kind} is declared ${decl.is}`);
  return problems;
}

function sampleEvent() {
  return createEvent({ source: "adm://conformance", type: "com.admetos.conformance.task.created", orgid: TEST_ORG.id, actortype: "system", actorid: "conformance", data: { task: "t1" } });
}

export async function runConformance(app: AppUnderTest, opts: { issuer?: MockIssuer } = {}): Promise<{ ok: boolean; results: CheckResult[] }> {
  const results: CheckResult[] = [];
  const manifest = checkManifest(app.manifest);
  results.push(manifest.ok ? { id: "manifest.valid", ok: true } : { id: "manifest.valid", ok: false, detail: manifest.problems.join("; ") });
  if (!manifest.ok) return { ok: false, results };

  const iss = grantingIssuer(opts.issuer ?? (await mockIssuer()), manifest.manifest);
  const appId = manifest.manifest.id;
  const subject: AppUnderTest = { ...app, acceptsPersonToken: app.acceptsPersonToken ?? (manifest.manifest.auth.agents ? undefined : app.acceptsToken) };
  const memos = new Map<string, Promise<unknown>>();
  const ctx: RunContext = {
    iss,
    appId,
    manifest: manifest.manifest,
    memo: <T>(key: string, fn: () => Promise<T>) => {
      if (!memos.has(key)) memos.set(key, fn());
      return memos.get(key) as Promise<T>;
    },
  };
  for (const check of [...CHECKS, ...INBOUND_CHECKS, ...OUTBOUND_CHECKS, ...POLICY_CHECKS]) {
    const missing = check.needs.filter((k) => subject[k] === undefined);
    if (missing.length) {
      const reason = check.required?.(manifest.manifest);
      if (reason) results.push({ id: check.id, ok: false, detail: `manifest ${reason} but no ${missing.join(", ")} adapter was supplied` });
      continue;
    }
    if (check.when && !check.when(manifest.manifest)) continue;
    try {
      const problem = await check.run(subject, iss, appId, manifest.manifest, ctx);
      results.push(problem ? { id: check.id, ok: false, detail: problem } : { id: check.id, ok: true });
    } catch (err) {
      results.push({ id: check.id, ok: false, detail: err instanceof Error ? err.message : String(err) });
    }
  }
  return { ok: results.every((r) => r.ok), results };
}

/** One line per rule, `ok  <id>` or `FAIL <id>: <detail>`, for a CI log. */
export function formatResults(results: readonly CheckResult[]): string {
  return results.map((r) => (r.ok ? `ok   ${r.id}` : `FAIL ${r.id}: ${r.detail ?? ""}`)).join("\n");
}
