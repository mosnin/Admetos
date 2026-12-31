import * as z from "zod";
import { AgentId, Slug } from "./ids.js";
import { TeamIds } from "./teams.js";

export const ADMETOS_ISSUER = "https://accounts.admetos.org";

/** A person's role in an org. */
export const MemberRole = z.enum(["owner", "admin", "member"]);
export type MemberRole = z.infer<typeof MemberRole>;

/**
 * The role of an app's machine token (client credentials, from an
 * installation): never a person's role, so it grants nothing a role check
 * grants. Check roles positively (`role === "admin"`), never by exclusion.
 */
export const APP_ROLE = "app";

/**
 * The role of an agent token (ADR 0011): an agent Govern verified, acting in
 * its own name. Never a person's role either.
 */
export const AGENT_ROLE = "agent";

/**
 * A membership's version: a counter Accounts keeps per workspace and person
 * and moves forward on every change to that membership (added, role changed,
 * removed, erased). Nothing resets it, also not deleting the membership, so
 * one version is always newer than another. Accounts stamps it on the
 * lifecycle events (`membershipVersion` in their `data`) and on a person's
 * tokens (`org.membershipVersion`), and a product orders the two with
 * `membershipChangeApplies` (specs/tla/MemberLifecycle.tla).
 */
export const MembershipVersion = z.number().int().min(1);

/**
 * Whether a membership change stamped `version` may be applied on top of the
 * newest version the product already applied for that workspace and person
 * (`mark`, which the product keeps where deleting the membership does not
 * delete it). Older is refused: a role change delivered late, or a sign-in with
 * an ID token minted before a removal or a demotion. An unstamped change is
 * from before Accounts stamped them: it applies only while nothing stamped has.
 */
export function membershipChangeApplies(mark: number | undefined, version: number | undefined): boolean {
  if (version === undefined) return mark === undefined;
  return mark === undefined || version >= mark;
}

/** Accounts reuses an installation id. A return from removed to active starts a new generation. */
export const InstallationLifetime = z.strictObject({
  id: z.string().min(1).max(128),
  generation: z.number().int().positive(),
});
export type InstallationLifetime = z.infer<typeof InstallationLifetime>;

/** The org a token acts within. Every token is scoped to exactly one org. */
export const OrgClaim = z.object({
  id: z.string().min(1),
  slug: Slug,
  name: z.string().min(1).max(200),
  role: z.enum([...MemberRole.options, APP_ROLE, AGENT_ROLE]),
  /** Machine credentials for Events. Identifies a grant, conveys no additional authority. */
  installation: InstallationLifetime.optional(),
  /** A person's token: the version of their membership when it was minted (`MembershipVersion`). */
  membershipVersion: MembershipVersion.optional(),
  /**
   * A person's token: the teams they are in, in this workspace, when it was
   * minted (ADR 0042). Part of the footing `membershipVersion` versions: a
   * product applies it only when `membershipChangeApplies` lets it. Absent
   * when they are in none, and on agent and machine tokens.
   */
  teams: TeamIds.optional(),
});
export type OrgClaim = z.infer<typeof OrgClaim>;

/**
 * RFC 8693 actor claim. Present when an agent acts: `sub` stays the
 * accountable principal (the user or org that delegated) and `act.sub` is the
 * agent. Nested `act` records a delegation chain, outermost = most recent.
 */
export type ActClaim = { sub: string; act?: ActClaim };
export const ActClaim: z.ZodType<ActClaim> = z.lazy(() =>
  z.object({ sub: z.string().min(1), act: ActClaim.optional() }),
);

/** Access token claims (RFC 9068 `at+jwt`), as every Admetos resource server reads them. */
export const AccessTokenClaims = z.object({
  iss: z.string().url(),
  sub: z.string().min(1),
  aud: z.union([z.string(), z.array(z.string()).min(1)]),
  exp: z.number().int(),
  iat: z.number().int(),
  jti: z.string().min(8),
  client_id: z.string().min(1),
  /** The app the client belongs to, by manifest id. A web and a native client of one app share it; the event bus knows apps by it. */
  app: z.string().min(1).optional(),
  scope: z.string(),
  org: OrgClaim,
  act: ActClaim.optional(),
  /** Session id; back-channel logout revokes by it. */
  sid: z.string().optional(),
});
export type AccessTokenClaims = z.infer<typeof AccessTokenClaims>;

/** ID token claims beyond the OIDC core set. */
export const IdTokenClaims = z.object({
  iss: z.string().url(),
  sub: z.string().min(1),
  aud: z.union([z.string(), z.array(z.string())]),
  exp: z.number().int(),
  iat: z.number().int(),
  nonce: z.string().optional(),
  sid: z.string().optional(),
  email: z.string().email().optional(),
  email_verified: z.boolean().optional(),
  name: z.string().optional(),
  picture: z.string().url().optional(),
  org: OrgClaim.optional(),
});
export type IdTokenClaims = z.infer<typeof IdTokenClaims>;

/** OIDC Back-Channel Logout 1.0 logout token. */
export const LogoutTokenClaims = z.object({
  iss: z.string().url(),
  aud: z.union([z.string(), z.array(z.string())]),
  iat: z.number().int(),
  jti: z.string(),
  sid: z.string().optional(),
  sub: z.string().optional(),
  events: z.object({ "http://schemas.openid.net/event/backchannel-logout": z.object({}) }),
}).refine((v) => v.sid || v.sub, "logout token needs sid or sub");
export type LogoutTokenClaims = z.infer<typeof LogoutTokenClaims>;

/** Unified API key format: adm_<kind>_<random>. Only a SHA-256 hash is stored. */
export const API_KEY_PATTERN = /^adm_(live|test)_(org|agent|app)_[A-Za-z0-9]{32,64}$/;

/** What the bus's webhook signing secrets start with (`whsec_<64 hex>`), shown once at subscription. */
export const WEBHOOK_SECRET_PREFIX = "whsec_";

/**
 * Every prefix that marks a value as a credential, so anything that records
 * values (span attributes, paths) can refuse them by shape. One list: a
 * credential Admetos or a product mints with a new prefix goes here. Ids are
 * never here (`usr_`, `org_`, `agt_`, `apr_`, `sub_`): they name things and
 * grant nothing.
 */
export const CREDENTIAL_PREFIXES = [
  // Minted by Admetos.
  "adm_", // API keys (API_KEY_PATTERN)
  WEBHOOK_SECRET_PREFIX, // the bus's webhook signing secrets (Stripe's use it too)
  "ds_", // the agent layer's dock session handles (ADR 0027)
  "dc_", // the agent layer's one-time dock codes (ADR 0027)
  "rt_", // refresh tokens, where a server prefixes them (the conformance kit's bus does)
  "at_", // opaque access tokens, likewise
  // Minted by products on Admetos.
  "cua_", // Operate's agent API keys
  // Held by Admetos services and products for vendors they call.
  "sk_", // Stripe secret keys
  "rk_", // Stripe restricted keys
  "sk-", // OpenAI and Anthropic API keys
  "pat_",
  "github_pat_",
  "ghp_",
  "gho_",
  "ghs_",
  "ghu_",
  "ghr_",
  "xoxa-", // Slack tokens
  "xoxb-",
  "xoxe-",
  "xoxp-",
  "xoxr-",
  "xoxs-",
] as const;

/** Whether `value` starts with a known credential prefix (`CREDENTIAL_PREFIXES`), in any letter case. */
export function hasCredentialPrefix(value: string): boolean {
  const v = value.trimStart().toLowerCase();
  return CREDENTIAL_PREFIXES.some((p) => v.startsWith(p));
}

/**
 * Agent tokens (ADR 0011, specs/tokens.md "Agent tokens"). Accounts mints one
 * when Govern, the one agent authority, asks for an agent it vouches for, in
 * an org where Govern is installed, for one app that declared what agents may
 * do there. `sub` is the agent, namespaced so it can never equal a person's or
 * a client's subject.
 */
export const AGENT_SUBJECT_PREFIX = "agent:";

/** The token-endpoint grant Govern uses to mint an agent token (an RFC 6749 4.5 extension grant). */
export const AGENT_TOKEN_GRANT = "urn:admetos:params:oauth:grant-type:agent";

/** The only app whose backend may ask for agent tokens: Govern registers and verifies agents (ADR 0003). */
export const AGENT_AUTHORITY_APP = "govern";

/** Agent tokens live this long (seconds). Revocation does not reach issued ones. */
export const AGENT_TOKEN_TTL_SECONDS = 300;

export function agentSubject(agentId: string): string {
  return `${AGENT_SUBJECT_PREFIX}${agentId}`;
}

/**
 * The agent id an agent token's subject names (`agent:<agt_…>` to `agt_…`), or
 * null when the subject is not one. The one way to read the prefix: a
 * subject that merely starts with `agent:` but does not carry a valid agent
 * id is not an agent, and a bare `agt_…` is not an agent token's subject.
 * Event actors, presence and audit rows store the bare id.
 */
export function agentIdFromSubject(sub: string): string | null {
  if (!sub.startsWith(AGENT_SUBJECT_PREFIX)) return null;
  const id = sub.slice(AGENT_SUBJECT_PREFIX.length);
  return AgentId.safeParse(id).success ? id : null;
}

/** The agent an agent token speaks for: its Govern id and display handle. */
export const AgentClaim = z.object({ id: AgentId, name: z.string().min(1).max(200) });
export type AgentClaim = z.infer<typeof AgentClaim>;

export const AgentTokenClaims = z
  .object({
    iss: z.string().url(),
    sub: z.string().startsWith(AGENT_SUBJECT_PREFIX),
    /** Exactly one app: one token per audience. */
    aud: z.union([z.string().min(1), z.array(z.string().min(1)).length(1)]),
    exp: z.number().int(),
    iat: z.number().int(),
    jti: z.string().min(8),
    /** The client that asked: Govern's. */
    client_id: z.string().min(1),
    /** The app that asked, by manifest id: `AGENT_AUTHORITY_APP`. */
    app: z.string().min(1),
    scope: z.string(),
    org: OrgClaim.extend({ role: z.literal(AGENT_ROLE) }),
    agent: AgentClaim,
    /** An agent token is not delegated and belongs to no browser session. */
    act: z.undefined().optional(),
    sid: z.undefined().optional(),
  })
  .refine((c) => agentIdFromSubject(c.sub) === c.agent.id, "sub must be agent:<agent.id>");
export type AgentTokenClaims = z.infer<typeof AgentTokenClaims>;

/** Whether access-token claims are an agent token's, by either mark. Resource servers refuse these where only people (or apps) may call. */
export function isAgentToken(claims: { sub?: unknown; org?: { role?: unknown } }): boolean {
  return (typeof claims.sub === "string" && claims.sub.startsWith(AGENT_SUBJECT_PREFIX)) || claims.org?.role === AGENT_ROLE;
}
