export {
  createMcpEvidencePlan, signMcpObservation, sealMcpEvidence, verifyMcpEvidence,
  type McpEvidencePlan, type McpObservationInput, type McpEvidenceJournal, type McpEvidenceHistory, type McpEvidenceCheck,
} from "./mcp-evidence.js";
export { verifyMcpCommandOrder, type McpCommandSample } from "./mcp-command-order.js";
export { verifyMcpCommands, type McpCommandFixture } from "./mcp-commands.js";
export { verifyMcpReadRedemptions, type McpRedemptionFixture } from "./mcp-redemptions.js";
export { verifyMcpPolicyService } from "./mcp-policy-service.js";
export {
  verifyMcpMandateHistory, MCP_MANDATE_HISTORY, MCP_MANDATE_HISTORY_MAX, MCP_MANDATE_HISTORY_LOST,
  type McpMandateHistory, type McpMandateSample,
} from "./mcp-mandate-history.js";
export {
  MCP_POLICY_SERVICE_FORMAT, type McpPolicyActor, type McpPolicyGrant, type McpPolicyProfile,
  type McpPolicySandbox, type McpPolicyServices,
} from "./mcp-policy-profile.js";
export { verifyMcpOAuthTicketReceipt, type McpOAuthTicketExpectation, compareMcpReceipts, verifyMcpAgentReceipts, type McpAgentReceiptExpectation, verifyMcpReceipt, MCP_RECEIPT_BYTES, type McpReceiptFile, type McpReceiptExpectation } from "./mcp-receipts.js";
export {
  verifyMcpPilotReads, type McpPilotReadFixture, type McpPilotReadCase, type McpPilotSubject,
  verifyMcpPilotIsolation, TEST_MCP_OTHER_ORG_ID, type McpPilotIsolationFixture, type McpPilotIsolationCase,
} from "./mcp-reads.js";
export { prepareMcpGuide, verifyMcpGuide } from "./mcp-guide.js";
export { prepareMcpClientGuide } from "./mcp-client-guide.js";
export { buildMcpPilotListing } from "./mcp-pilot.js";
export { planMcpAdoption, resumeMcpAdoption, prepareMcpAdoption, prepareMcpPilot } from "./mcp-adoption.js";
export { verifyMcpDiscovery, type McpDiscoveryFixture, type McpDiscoveryCase } from "./mcp-discovery.js";
export { recordMcpRelease, upgradeMcpProduct } from "./mcp-release.js";
export { verifyMcpProposal, type McpProposalCheck } from "./mcp-proposal.js";
export { stageMcpProduct } from "./mcp-stage.js";
export {
  composeMcpServices, verifyMcpServices, McpServicePins, type McpServiceInputs, type McpServiceReview,
  composeMcpServiceDeployment, verifyMcpServiceDeployment, McpServiceDeploymentPins,
} from "./mcp-services.js";
export { compareMcpSources, MCP_SOURCE_BYTES, type McpSourceFile } from "./mcp-sources.js";
export { reviewMcpProduct } from "./mcp-review.js";
import {
  ACCOUNTS_EVENT_TYPES,
  EventEnvelope,
  EventObjectData,
  MCP_AUDIENCE,
  OBJECT_URN_PATTERN,
  accountsUrn,
  claimEventProblems,
  correctionsInClaimEvent,
  personGradersInClaimEvent,
  objectUrl,
  parseClaimEventType,
  parseProposalEventType,
  proposalEventProblems,
  parseUrn,
  type AppManifest,
} from "@admetos/contracts";
import { appAudience, checkManifest, createEvent, signWebhook } from "@admetos/sdk";
import { mockIssuer, TEST_ORG, type MockIssuer } from "./issuer.js";
import { deliver, installableScopes, is2xx, secretFor, signatureEvent, subscribesTo, type Check, type RunContext } from "./check.js";
import { INBOUND_CHECKS } from "./inbound.js";
import { OUTBOUND_CHECKS } from "./outbound.js";
import { POLICY_CHECKS } from "./policy.js";
import { CLIENT_CHECKS, CLIENT_PROFILES, type ClientProfileId, type McpEndpoint } from "./clients.js";

export { mockIssuer, orgClaim, RETIRING_KID, TEST_AGENT, TEST_ORG, type MockIssuer } from "./issuer.js";
export { FAKE_TOKEN_TTL_SECONDS, recordingBus, untracedRequests, type BusMode, type FakeSubscription, type IssuedToken, type RecordedRequest, type RecordingBus } from "./bus.js";
export { DELIVERY_TRACEPARENT, ENVELOPE_TRACEPARENT, SIGNATURE_WINDOW_SECONDS } from "./check.js";
export { byCausation, bySubject } from "./outbound.js";
export { agentHoldNotice, CONFORMANCE_TEAMS, ENDING_ORGS, GOVERN_AGENT_STATUS_CHANGED, HELD_AGENT, holdsAgents, holdsSessions, OTHER_ORG_ID, QUIET_SUBSCRIPTION, quietNotice, REVOKED_AGENT } from "./inbound.js";
export { RUNTIME_WORDS, touchesRuntime } from "./policy.js";
export { rateLimitedResponseProblems } from "./ratelimit.js";
export { authorizationResponseProblems, checkMcpClient, CLIENT_PROFILES, MODERN_PROTOCOL_VERSION, MODERN_UNSUPPORTED_VERSION_CODE, type ClientProfileId, type McpClientProfile, type McpEndpoint } from "./clients.js";
export { checkConnectionsProvider, checkDeveloperEvent, checkSlackChannelsChanged, fakeConnectionsProvider, fakeDirectConnector, type FakeConnectionsProvider, type FakeDirectConnector, type ProviderCheckResult, type ProviderUnderTest } from "./connections.js";
export { checkMessagingProvider, fakeMessagingProvider, FAKE_LINES, FAKE_MESSAGING_SECRET, type FakeMessagingProvider, type FakeSend, type MessagingCheckResult, type MessagingProviderUnderTest } from "./messaging.js";
export { checkDelivery, DELIVERY_RULES, type DeliveryRule, type DeliveryUnderTest, type PublisherUnderTest } from "./delivery.js";
export { claimDelivery, DEFAULT_DELIVERY_POLICY, DeadLetter, isDue, newDelivery, publishVerdict, redriveDelivery, retryDelayMs, settleDelivery, type DeliveryPolicy, type DeliveryState, type OutboxStatus, type PublishVerdict } from "@admetos/contracts";

export type MemberRole = "owner" | "admin" | "member";

/** Who a token authenticated the caller as: a person, an agent, or nobody (refused). */
export type Principal = "person" | "agent" | null;

/**
 * Which events the app sent are the work under test. `trigger` is the
 * delivery `react` handles; for `publish` it is undefined. See
 * `AppUnderTest.attribute`.
 */
export type Attribution = (event: EventEnvelope, trigger: EventEnvelope | undefined) => boolean;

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
  /**
   * For apps that declare `auth.agents`: resolve true only when the app
   * authenticates the caller as an agent, on a call agents may make. It is
   * not "the endpoint answered 2xx": where one endpoint serves people and
   * agents, a person token it accepts is still not an agent, and must resolve
   * false here (`token.agent-person-token-refused`). An adapter over such an
   * endpoint can resolve the principal instead: `"agent"` counts as accepted,
   * `"person"` and `null` as refused.
   */
  acceptsAgentToken?: (token: string) => Promise<boolean | Principal>;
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
  /**
   * The secret the app verifies deliveries with in this run. A string when
   * one secret verifies every delivery. A function when the bus hands out a
   * secret per subscription, as `/v1/subscriptions` does: it answers the
   * secret of the subscription a delivery of `event` goes out under, and the
   * suite signs each delivery with it. `recordingBus().secretFor` is such a
   * function for subscriptions the app made through that bus. In this form
   * the signature checks sign an event of a type the manifest subscribes to.
   */
  webhookSecret?: string | ((event: EventEnvelope) => string | undefined | Promise<string | undefined>);
  /**
   * Events the app publishes about its records, as it would send them: one of
   * each type is enough. Each must name its record by URN (`subject`) and
   * carry shared-model data that holds (ADR 0015).
   */
  objectEvents?: () => Promise<unknown[]>;
  /**
   * For an app that publishes claims (ADR 0030): one `claim.made` and one
   * `claim.graded` event of each type it declares, as it would send them.
   * Each must name the claim by URN, carry it whole, and, when graded, a
   * verdict by someone other than the agent that made it.
   */
  claimEvents?: () => Promise<unknown[]>;
  /**
   * For an app whose claims a person grades (ADR 0061): link a person to the
   * Admetos subject `subject` the way the app links one (Sign in with
   * Admetos, or its account linking, recorded in its own identity store),
   * have that person grade a claim as they would in the app (correct an
   * agent's work), and return the claim events it published. Every person
   * grader must be `subject`, so one human is one grader in every product.
   */
  linkedPersonClaimEvents?: (subject: string) => Promise<unknown[]>;
  /**
   * For an app that publishes change proposals (ADR 0048): one event of each
   * `proposal.*` type it declares, as it would send them. Each must name the
   * proposal by URN, carry it whole with the replay it was offered on, and an
   * acceptance must carry the version it made and a decider who could make it.
   */
  proposalEvents?: () => Promise<unknown[]>;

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
   * Change, as a person in the app could, what the first delivery of
   * `event` (an `inboundEvent`) did: restore the member it removed, reopen
   * the ticket it closed. `webhook.redelivery-idempotent` calls it between
   * the delivery and its redelivery, and the redelivery must leave the change
   * alone. Without it the rule cannot tell a dedupe record from an event
   * whose second application changes nothing anyway.
   */
  undoInbound?: (event: EventEnvelope) => Promise<void>;
  /**
   * Supply this when the app declares that it handles a record's events in
   * order. `events(key)` returns at least three events about one record, in
   * the order they were published; each key names a different record and the
   * same sequence otherwise. `state(subject)` is what the app holds for that
   * record. The suite numbers them with `subjectseq` from 1, as the bus does
   * for every event that has a subject, delivers one key's in order and the
   * other's out of order (one of them twice), and compares the two states.
   * Order is `subjectseq`'s: keep the highest one applied per subject and
   * drop an older one, or reorder with `SubjectSequencer`
   * (`@admetos/sdk/safety`). An event with no `subjectseq` has no subject,
   * so no order to keep: apply it as it arrives.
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
  /**
   * Whether the person `members.seed` signed in to `org` still has a live
   * session there: their next request would be let in. The org-end checks
   * seed a member in a workspace of their own (`ENDING_ORGS`), so `seed`
   * must honour `member.org`, and then ask this after `organization.deleted`
   * and `installation.removed`. When `acceptsToken` is supplied they also
   * mint a person token for that person and workspace (and an agent token
   * there, with `acceptsAgentToken`, for an app that declares
   * `auth.agents`); each must open the app before the event and be refused
   * after it.
   */
  sessionLive?: (org: string, userId: string) => Promise<boolean>;
  /**
   * The teams the app holds `userId` in, in `org` (ADR 0042): team ids, any
   * order; null or empty when none. For an app that subscribes to
   * `com.admetos.accounts.member.teams_changed`
   * (`lifecycle.team-footing-out-of-order`).
   */
  teams?: (org: string, userId: string) => Promise<string[] | null>;
  /**
   * Make the app hold this Govern agent in `org`, as its first call after
   * Govern provisioned it would. Leave it out when the app takes an agent on
   * its first valid token. The checks that refuse an agent (org end,
   * `agent.revoked`) call it before asking `acceptsAgentToken`.
   */
  seedAgent?: (org: string, agent: { id: string; name: string }) => Promise<void>;
  /**
   * The URN of the app's own record for this Govern agent in `org`, as its
   * agent cards name it (ADR 0055). Runs `registry.holds-honoured`: the
   * suite holds that record from the registry and expects the agent's token
   * refused, then released and accepted again.
   */
  agentUrn?: (org: string, agent: { id: string; name: string }) => Promise<string>;

  // ---- acting on events -------------------------------------------------

  /**
   * Run the app's handler for a signed delivery (the `inboundEvent`, as the
   * bus sends it, `traceparent` header included), with `platform` in place of
   * the real fetch and bus URL. The handler publishes its reaction through
   * `platform.fetch` to `platform.eventsUrl`. Rejecting is allowed: the bus
   * fails the first publish on purpose, and the suite delivers again.
   *
   * An app that publishes through an outbox may drain it in the adapter,
   * retries included, so long as the work under test reaches
   * `platform.fetch` before `react` resolves. Each delivery has a trace of
   * its own, so rows an earlier delivery queued, drained now on their own
   * traces and caused by something else, are not judged as the reaction, nor
   * are token requests on those traces. Every other event sent counts, unless
   * `attribute` names the reaction's events.
   */
  react?: (body: string, headers: Record<string, string>, platform: FakePlatform) => Promise<unknown>;

  // ---- calling Admetos on its own ------------------------------------------

  /**
   * Run the calls the app makes to Admetos on its own, not in reaction to a
   * delivery: publish an event about one of its records, ensure its
   * subscriptions, mint the machine token those need. Through
   * `platform.fetch`, to `platform.eventsUrl` and `platform.issuer`, as its
   * real code does them (a cron, a mutation's after-commit hook).
   * `trace.self-initiated-traceparent` checks every one carries a trace. As
   * with `react`, an outbox drained here counts in full unless `attribute`
   * names the events that are this work.
   */
  publish?: (platform: FakePlatform) => Promise<unknown>;
  /**
   * Which events sent through `platform.fetch` during `react` and `publish`
   * are the work under test. Without it, all of them. With it, the reaction
   * and trace rules ignore the other events and every publish request that
   * carried only those; token and subscription requests still count.
   * `byCausation` keeps a reaction's events by their `causationid`,
   * `bySubject(...)` by the records they are about.
   */
  attribute?: Attribution;

  // ---- the policy plane (ADR 0025) ---------------------------------------

  /** The app's MCP `tools/list` result (or its `tools` array), as its endpoint answers it. */
  mcpTools?: () => Promise<unknown>;
  /** Names of tools that spend money (pay, buy, top up). Each must be declared external, with the billing area. */
  spendingTools?: string[];
  /**
   * Call the app's own MCP tools in a sandbox, for
   * `policy.compensation-round-trip` (ADR 0032 decision 8). `arguments(tool)`
   * gives arguments for a real call of a tool that declares an inverse (a
   * new record each time it is asked); `call(tool, args)` runs one
   * `tools/call` as a principal the app serves both the tool and its inverse
   * to, and resolves the result (`{ isError?, structuredContent? }`).
   */
  roundTrip?: {
    arguments(tool: string): Promise<Record<string, unknown> | undefined>;
    call(tool: string, args: Record<string, unknown>): Promise<unknown>;
  };

  // ---- the clients a person connects with (ADR 0058) ----------------------

  /**
   * The app's own MCP endpoint, for the `clients.*` profile rules: each
   * replays what one client (Claude, Claude Code, ChatGPT, Grok, a browser
   * client, a client of the handshake-free revision) does when a person adds
   * it as a remote connector. Supply it for an endpoint people connect to
   * directly; an endpoint reached only through the gateway names
   * `CLIENT_PROFILE_RULES` not applicable instead.
   */
  mcpEndpoint?: McpEndpoint;

  // ---- accounting --------------------------------------------------------

  /**
   * Rules that do not apply to this app, each with the reason
   * (`{ "events.cause-carried": "publishes nothing in reaction" }`). A key
   * may also name a rule group (`RULE_GROUPS`: `{ REACTION_RULES: "publishes
   * nothing" }`), which stands for each of its rules with that reason; a rule
   * also listed by its own id keeps its own reason. Each
   * leaves a result, `ok` with `notApplicable` set to the reason. A listed
   * rule fails when its reason is empty, when the app supplies every adapter
   * it needs (so it would run), when the manifest promises it, or when no
   * rule or group has that name. `expandNotApplicable` returns the same
   * reading as one reason per rule.
   *
   * Supplying it, even `{}`, also turns on full accounting: every rule of
   * the suite (`RULE_IDS`) then leaves a result. A rule the manifest makes
   * inapplicable (no `mcp`, no subscription to a lifecycle event) is n/a with
   * the suite's reason, and one skipped for a missing adapter fails unless it
   * is listed here.
   */
  notApplicable?: Record<string, string>;
}

export interface CheckResult {
  id: string;
  ok: boolean;
  detail?: string;
  /** Set when the rule did not run because it does not apply: the reason. `ok` is true. */
  notApplicable?: string;
}

type TokenAdapter = "acceptsToken" | "acceptsPersonToken" | "acceptsAgentToken";

const RETIRED = ACCOUNTS_EVENT_TYPES.signingKeyRetired;

/**
 * Token checks mint for the app's audience as Accounts does: `appAudience(id)`
 * (`urn:admetos:app:<id>`), never the bare manifest id.
 */
const expectToken = (want: boolean, make: (iss: MockIssuer, audience: string) => Promise<string>, adapter: TokenAdapter = "acceptsToken"): Check["run"] =>
  async (app, iss, appId) => {
    const answer = await app[adapter]!(await make(iss, appAudience(appId)));
    const got = adapter === "acceptsAgentToken" ? answer === true || answer === "agent" : answer === true;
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
    const answer = await app[adapter]!(await make(iss, appAudience(appId), rest.join(" ")));
    const accepted = answer === true || (adapter === "acceptsAgentToken" && answer === "agent");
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
    // A key Accounts retired may be in the wrong hands. Its JWKS drops it at once, but a verifier's cached copy
    // still has it, so a product subscribed to signing_key.retired must refuse the kid when the event arrives.
    id: "token.retired-kid-refused",
    needs: ["acceptsToken", "receiveWebhook", "webhookSecret"],
    notFor: (m) => (subscribesTo(m, RETIRED) ? null : `the manifest does not subscribe to ${RETIRED}`),
    async run(app, iss, appId) {
      const kid = iss.retiringKid;
      const audience = appAudience(appId);
      if (!(await app.acceptsToken!(await iss.accessToken({ audience, kid })))) {
        return `a valid token signed with ${kid}, a key the issuer publishes, was refused before signing_key.retired arrived, so its retirement cannot be checked: build the verifier on the issuer's JWKS (issuerKeys(iss.issuer, { fetch: iss.jwksFetch })), fresh for each run`;
      }
      const event = createEvent({ source: "adm://accounts", type: RETIRED, subject: accountsUrn("signing_key", kid), orgid: TEST_ORG.id, actortype: "system", actorid: "accounts", data: { kid } });
      const status = await deliver(app, event);
      if (!is2xx(status)) return `signing_key.retired got ${status}; the bus would retry it and then dead-letter it`;
      const problems: string[] = [];
      if (await app.acceptsToken!(await iss.accessToken({ audience, kid }))) {
        problems.push(`a token signed with the retired ${kid} was still accepted, as a cached JWKS would have it; on signing_key.retired make the verifier forget the kid (forgetRetiredKey(event, verifier), @admetos/sdk/auth)`);
      }
      if (!(await app.acceptsToken!(await iss.accessToken({ audience })))) problems.push(`a token signed with the issuer's other key was refused after ${kid} was retired; refuse the retired kid alone`);
      return problems.length ? problems.join("; ") : null;
    },
  },
  {
    // The gateway's token is for the gateway alone; an app takes only the exchanged token for its own audience (ADR 0012).
    id: "mcp.gateway-token-refused",
    needs: ["acceptsToken"],
    notFor: (m) => (m.mcp ? null : "the manifest declares no mcp"),
    run: expectToken(false, (i) => i.accessToken({ audience: MCP_AUDIENCE })),
  },
  {
    id: "webhook.signed-accepted",
    needs: ["receiveWebhook", "webhookSecret"],
    async run(app, _iss, _appId, m) {
      const event = signatureEvent(app, m);
      const body = JSON.stringify(event);
      const status = await app.receiveWebhook!(body, { "admetos-signature": await signWebhook(await secretFor(app, event), body), "content-type": "application/json" });
      return status >= 200 && status < 300 ? null : `signed delivery got ${status}`;
    },
  },
  {
    id: "webhook.unsigned-refused",
    needs: ["receiveWebhook"],
    async run(app, _iss, _appId, m) {
      const status = await app.receiveWebhook!(JSON.stringify(signatureEvent(app, m)), { "content-type": "application/json" });
      return status >= 400 ? null : `unsigned delivery got ${status}`;
    },
  },
  {
    id: "webhook.tampered-refused",
    needs: ["receiveWebhook", "webhookSecret"],
    async run(app, _iss, _appId, m) {
      const event = signatureEvent(app, m);
      const body = JSON.stringify(event);
      const header = await signWebhook(await secretFor(app, event), body);
      const status = await app.receiveWebhook!(body.replace("task", "tusk"), { "admetos-signature": header, "content-type": "application/json" });
      return status >= 400 ? null : `tampered delivery got ${status}`;
    },
  },
  {
    id: "webhook.stale-refused",
    needs: ["receiveWebhook", "webhookSecret"],
    async run(app, _iss, _appId, m) {
      const event = signatureEvent(app, m);
      const body = JSON.stringify(event);
      const header = await signWebhook(await secretFor(app, event), body, Math.floor(Date.now() / 1000) - 3600);
      const status = await app.receiveWebhook!(body, { "admetos-signature": header, "content-type": "application/json" });
      return status >= 400 ? null : `replayed delivery got ${status}`;
    },
  },
  {
    // Every declared kind opens on the app's own hosts, with the record's id in the URL.
    id: "objects.urls-on-app-hosts",
    needs: [],
    notFor: (m) => (m.objects.length ? null : "the manifest declares no objects"),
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
    id: "claims.events-valid",
    needs: ["claimEvents"],
    notFor: (m) => (publishedClaimTypes(m).length ? null : "the manifest publishes no claim events"),
    required: (m) => (publishedClaimTypes(m).length ? `publishes ${publishedClaimTypes(m).join(", ")}` : null),
    async run(app, _iss, _appId, m) {
      const events = await app.claimEvents!();
      if (!events.length) return "claimEvents returned no events";
      const tools = new Set((m.mcp?.tools ?? []).map((t) => t.name));
      // A capability is a tool of the app's own: one its manifest declares, so the gateway checks calls to it.
      const undeclared = (e: unknown) => {
        const c = (e as { data?: { claim?: { capability?: { tool?: unknown } } } } | null)?.data?.claim?.capability;
        return typeof c?.tool === "string" && !tools.has(c.tool) ? [`the claim's capability ${c.tool} is not a tool mcp.tools declares`] : [];
      };
      const problems = events.flatMap((e, i) => [...objectEventProblems(m, e), ...claimEventProblems(e), ...correctionsInClaimEvent(e), ...personGradersInClaimEvent(e), ...undeclared(e)].map((p) => `events[${i}]: ${p}`));
      const seen = new Set(events.map((e) => (e as { type?: unknown } | null)?.type));
      const unseen = publishedClaimTypes(m).filter((t) => !seen.has(t));
      if (unseen.length) problems.push(`no event of ${unseen.join(", ")}`);
      return problems.length ? problems.join("; ") : null;
    },
  },
  {
    // A person the app has linked to Admetos grades as their Admetos subject, never as a product-local id (ADR 0061).
    id: "claims.linked-person-graded-by-subject",
    needs: ["linkedPersonClaimEvents"],
    notFor: (m) => (publishedClaimTypes(m).some((t) => parseClaimEventType(t)?.verb === "graded") ? null : "the manifest publishes no claim.graded events"),
    async run(app) {
      const events = await app.linkedPersonClaimEvents!(LINKED_SUBJECT);
      const graders = events.flatMap((e) => {
        const d = (e as { type?: unknown; data?: { verdict?: { grader?: { kind?: unknown; id?: unknown } } } } | null) ?? {};
        const g = d.data?.verdict?.grader;
        return typeof d.type === "string" && parseClaimEventType(d.type)?.verb === "graded" && g?.kind === "person" ? [String(g.id)] : [];
      });
      if (!graders.length) return "linkedPersonClaimEvents returned no claim.graded event a person graded";
      const wrong = graders.filter((id) => id !== LINKED_SUBJECT);
      return wrong.length ? `a person linked to ${LINKED_SUBJECT} graded as ${[...new Set(wrong)].join(", ")}; name a linked person by their Admetos subject` : null;
    },
  },
  {
    id: "proposals.events-valid",
    needs: ["proposalEvents"],
    notFor: (m) => (publishedProposalTypes(m).length ? null : "the manifest publishes no proposal events"),
    required: (m) => (publishedProposalTypes(m).length ? `publishes ${publishedProposalTypes(m).join(", ")}` : null),
    async run(app, _iss, _appId, m) {
      const events = await app.proposalEvents!();
      if (!events.length) return "proposalEvents returned no events";
      const problems = events.flatMap((e, i) => [...objectEventProblems(m, e), ...proposalEventProblems(e)].map((p) => `events[${i}]: ${p}`));
      const seen = new Set(events.map((e) => (e as { type?: unknown } | null)?.type));
      const unseen = publishedProposalTypes(m).filter((t) => !seen.has(t));
      if (unseen.length) problems.push(`no event of ${unseen.join(", ")}`);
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

/** The Admetos subject `claims.linked-person-graded-by-subject` asks the app to link a person to. */
export const LINKED_SUBJECT = "usr_conformance0061";

/** The claim event types a manifest publishes (`com.admetos.<id>.claim.made`, `.claim.graded`). */
const publishedProposalTypes = (m: AppManifest) => m.events.publishes.map((p) => p.type).filter((t) => parseProposalEventType(t)?.app === m.id);
const publishedClaimTypes = (m: AppManifest) => m.events.publishes.map((p) => p.type).filter((t) => parseClaimEventType(t)?.app === m.id);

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

const ALL_CHECKS: Check[] = [...CHECKS, ...INBOUND_CHECKS, ...OUTBOUND_CHECKS, ...POLICY_CHECKS, ...CLIENT_CHECKS];

/** Every rule id the suite has, in the order a run reports them. */
export const RULE_IDS: readonly string[] = ["manifest.valid", ...ALL_CHECKS.map((c) => c.id)];

/** Rules about person tokens on the app's own calls (`acceptsToken`, `acceptsPersonToken`), a retired signing key's kid among them. */
export const TOKEN_RULES = [
  "token.valid-accepted",
  "token.expired-refused",
  "token.wrong-audience-refused",
  "token.wrong-issuer-refused",
  "token.missing-org-refused",
  "token.id-token-refused",
  "token.unsigned-refused",
  "token.missing-scope-refused",
  "token.agent-refused-for-people",
  "token.retired-kid-refused",
  "mcp.gateway-token-refused",
] as const;
/** Rules about agent tokens (`acceptsAgentToken`), for apps that declare `auth.agents`. */
export const AGENT_TOKEN_RULES = ["token.agent-valid-accepted", "token.agent-missing-scope-refused", "token.agent-person-token-refused"] as const;
/** Rules about how a webhook delivery's signature is verified (`receiveWebhook`, `webhookSecret`). */
export const SIGNATURE_RULES = [
  "webhook.signed-accepted",
  "webhook.unsigned-refused",
  "webhook.tampered-refused",
  "webhook.stale-refused",
  "webhook.bad-signature-refused",
  "webhook.replay-outside-window-refused",
] as const;
/**
 * Rules about the Accounts lifecycle events (`members`, `sessionLive`):
 * which ones the manifest must subscribe to for what it holds, and that each
 * one ends or narrows what it should and nothing else.
 */
export const LIFECYCLE_RULES = [
  "lifecycle.member-removed-ends-access",
  "lifecycle.role-change-never-widens",
  "lifecycle.role-change-out-of-order",
  "lifecycle.person-erased-replaces-names",
  "lifecycle.cross-org-ignored",
  "lifecycle.org-end-declared",
  "lifecycle.agent-revoked-declared",
  "lifecycle.organization-deleted-ends-access",
  "lifecycle.installation-removed-ends-access",
  "lifecycle.other-app-removal-ignored",
  "lifecycle.agent-revoked-ends-access",
] as const;
/** Rules about what the app publishes in reaction to a delivery (`react`, `inboundEvent`). */
/** Rules about the agent registry's holds (ADR 0055). */
export const REGISTRY_RULES = ["registry.holds-declared", "registry.holds-honoured"] as const;
export const REACTION_RULES = ["events.idempotency-key-stable", "events.cause-carried", "events.hop-not-lowered", "trace.outbound-traceparent", "trace.inbound-continued"] as const;
/** Rules about the MCP tools the app lists against what its manifest declares (`mcpTools`, `spendingTools`). */
export const POLICY_RULES = [
  "policy.tools-declared",
  "policy.irreversible-declared",
  "policy.spend-declared",
  "policy.environment-declared",
  "policy.declarations-match-tools",
  "policy.untrusted-output-declared",
  "policy.compensation-round-trip",
] as const;

/** Rules about the tool list as the major MCP clients read it (`mcpTools`, ADR 0058). */
export const CLIENT_TOOL_RULES = ["clients.tool-names", "clients.tool-schemas", "clients.tool-annotations"] as const;
/** One rule per client profile, run against the app's own endpoint (`mcpEndpoint`, ADR 0058). */
export const CLIENT_PROFILE_RULES = Object.keys(CLIENT_PROFILES).map((id) => `clients.${id}`) as readonly `clients.${ClientProfileId}`[];

/**
 * The named rule groups. A group's name is a key `notApplicable` takes in
 * place of its rules, with one reason for all of them: each rule still
 * leaves its own result, and is validated as if it were listed alone.
 */
export const RULE_GROUPS = { TOKEN_RULES, AGENT_TOKEN_RULES, SIGNATURE_RULES, LIFECYCLE_RULES, REGISTRY_RULES, REACTION_RULES, POLICY_RULES, CLIENT_TOOL_RULES, CLIENT_PROFILE_RULES } as const;
export type RuleGroup = keyof typeof RULE_GROUPS;

/** What `notApplicable` lists, read once: each rule with its reason (and the group it came through), and each key that names no rule it can hold. */
function readNotApplicable(listed: Record<string, string>): { rules: Map<string, { reason: string; via?: RuleGroup }>; refused: { key: string; detail: string }[] } {
  const rules = new Map<string, { reason: string; via?: RuleGroup }>();
  const refused: { key: string; detail: string }[] = [];
  for (const [key, reason] of Object.entries(listed)) {
    if (Object.hasOwn(RULE_GROUPS, key)) continue;
    if (key === "manifest.valid") refused.push({ key, detail: "named not applicable, but manifest.valid always runs" });
    else if (!RULE_IDS.includes(key)) refused.push({ key, detail: "named not applicable, but the suite has no rule or rule group with this name" });
    else rules.set(key, { reason });
  }
  // A rule listed by its own id keeps its own reason.
  for (const [key, reason] of Object.entries(listed)) {
    if (!Object.hasOwn(RULE_GROUPS, key)) continue;
    for (const id of RULE_GROUPS[key as RuleGroup]) if (!rules.has(id)) rules.set(id, { reason, via: key as RuleGroup });
  }
  return { rules, refused };
}

/**
 * `notApplicable` as one reason per rule, in suite order: each rule group
 * expanded to its rules, a rule listed by its own id keeping its own reason.
 * The suite reads `notApplicable` the same way. Throws on a key that names
 * no rule or group, and on `manifest.valid`, which always runs. Reasons are
 * not judged here: an empty one, or a rule that would run, fails in
 * `runConformance`. Passing the result back as `notApplicable` means the same.
 */
export function expandNotApplicable(listed: Record<string, string>): Record<string, string> {
  const { rules, refused } = readNotApplicable(listed);
  if (refused.length) throw new Error(`notApplicable: ${refused.map((r) => `${r.key}: ${r.detail}`).join("; ")}`);
  return Object.fromEntries(RULE_IDS.filter((id) => rules.has(id)).map((id) => [id, rules.get(id)!.reason]));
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
  /** With `notApplicable` supplied, every rule is accounted for. */
  const accounting = app.notApplicable !== undefined;
  const { rules: listed, refused } = readNotApplicable(app.notApplicable ?? {});
  for (const check of ALL_CHECKS) {
    const missing = check.needs.filter((k) => subject[k] === undefined);
    const promised = check.required?.(manifest.manifest) ?? null;
    const inapplicable = check.notFor?.(manifest.manifest) ?? null;
    const entry = listed.get(check.id);
    if (entry) {
      const { reason } = entry;
      const named = entry.via ? `named not applicable through ${entry.via}` : "named not applicable";
      if (typeof reason !== "string" || !reason.trim()) results.push({ id: check.id, ok: false, detail: `${named} with no reason; say why it does not apply` });
      else if (promised) results.push({ id: check.id, ok: false, detail: `${named} (${reason}), but the manifest ${promised}, so it applies` });
      else if (!missing.length && !inapplicable) results.push({ id: check.id, ok: false, detail: `${named} (${reason}), but every adapter it needs is supplied, so it would run: take it out of notApplicable` });
      else results.push({ id: check.id, ok: true, notApplicable: reason });
      continue;
    }
    if (inapplicable) {
      if (accounting) results.push({ id: check.id, ok: true, notApplicable: inapplicable });
      continue;
    }
    if (missing.length) {
      if (promised) results.push({ id: check.id, ok: false, detail: `manifest ${promised} but no ${missing.join(", ")} adapter was supplied` });
      else if (accounting) results.push({ id: check.id, ok: false, detail: `skipped: no ${missing.join(", ")} adapter; supply it, or name the rule in notApplicable with the reason it does not apply` });
      continue;
    }
    try {
      const problem = await check.run(subject, iss, appId, manifest.manifest, ctx);
      results.push(problem ? { id: check.id, ok: false, detail: problem } : { id: check.id, ok: true });
    } catch (err) {
      results.push({ id: check.id, ok: false, detail: err instanceof Error ? err.message : String(err) });
    }
  }
  for (const { key, detail } of refused) results.push({ id: key, ok: false, detail });
  return { ok: results.every((r) => r.ok), results };
}

/** One line per rule, `ok   <id>`, `n/a  <id>: <reason>` or `FAIL <id>: <detail>`, for a CI log. */
export function formatResults(results: readonly CheckResult[]): string {
  return results.map((r) => (!r.ok ? `FAIL ${r.id}: ${r.detail ?? ""}` : r.notApplicable !== undefined ? `n/a  ${r.id}: ${r.notApplicable}` : `ok   ${r.id}`)).join("\n");
}
