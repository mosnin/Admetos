import * as z from "zod";

/**
 * Workspace setup (ADR 0051): the Admetos app's first-run flow reads and saves
 * it through Accounts, as the person, with a token at `ACCOUNTS_AUDIENCE`.
 *
 *   GET  /v1/orgs/:org/setup  (org:read, any member) -> WorkspaceSetup
 *   POST /v1/orgs/:org/setup  (org:read, owner or admin now, Idempotency-Key) -> { state: WorkspaceSetup }
 *
 * `:org` is the token's own workspace, by id or slug; any other is refused.
 * A save names the workspace, installs first-party products, makes the first
 * agent, records the AI client and sends invitations, once per key: a repeat
 * returns the same answer and does nothing again.
 */
export const ACCOUNTS_AUDIENCE = "urn:admetos:accounts";

/**
 * The scopes a token at `ACCOUNTS_AUDIENCE` may carry. Never `org:admin`: the app does not hold the
 * console's authority; a save is decided by the person's role in the workspace at that moment.
 */
export const ACCOUNTS_SCOPES = ["org:read"] as const;

/**
 * A member's role, read by a machine (ADR 0076 decision 14): who may speak to an org's resident is decided by
 * the person's role when the agent layer reads their message, so it asks Accounts then.
 *
 *   GET /v1/orgs/:org/members/:user/role  -> MemberRoleView
 *
 * Only with a machine token (client credentials, `org.role` `app`) at `ACCOUNTS_AUDIENCE`, scope `org:read`,
 * issued to an app in `MEMBER_ROLE_READERS` while it is installed in that workspace. A person's or an agent's
 * token is refused, and so is a workspace other than the token's. Each read is in the workspace's audit log.
 * `role` is null for someone who is not a member, so the answer never says whether an account exists.
 */
export const MEMBER_ROLE_READERS = ["agents"] as const;

export const MemberRoleView = z.object({ role: z.enum(["owner", "admin", "member"]).nullable() }).strict();
export type MemberRoleView = z.infer<typeof MemberRoleView>;

/** The AI clients setup can connect to the workspace's MCP address. */
export const AI_CLIENTS = ["claude", "codex", "grok"] as const;
export type AiClient = (typeof AI_CLIENTS)[number];

/**
 * The colours an agent may wear, by name, in the order of the app's orb palette
 * (apps/web/src/components/orb/palette.ts, held to this list by a test). An orb
 * is an index into it. Never re-order or edit an entry: that repaints agents.
 */
export const AGENT_COLORS = ["iris", "lagoon", "ember", "dawn", "citrus", "mint", "orchid", "glacier", "moss", "indigo", "rose", "tide"] as const;
export type AgentColor = (typeof AGENT_COLORS)[number];
export const AgentColor = z.enum(AGENT_COLORS);
/** How many agent colours there are. */
export const ORB_COUNT = AGENT_COLORS.length;

/**
 * The colour an agent wears: the one chosen for it, else the one its id gives
 * (FNV-1a of the id, as `orbIdentity` in the app's palette.ts), so every
 * surface that draws it agrees without a lookup.
 */
export function agentColorFor(agentId: string, chosen?: string | null): AgentColor {
  if (chosen && (AGENT_COLORS as readonly string[]).includes(chosen)) return chosen as AgentColor;
  let h = 0x811c9dc5;
  const seed = agentId || "agent";
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return AGENT_COLORS[(h >>> 0) % AGENT_COLORS.length]!;
}

/** The colour name for an orb index, or null for one out of range. */
export function orbColor(orb: number): AgentColor | null {
  return AGENT_COLORS[orb] ?? null;
}
/** The orb index for a colour name, or null for one that is not in the palette. */
export function colorOrb(color: string | null | undefined): number | null {
  const i = color ? AGENT_COLORS.indexOf(color as AgentColor) : -1;
  return i < 0 ? null : i;
}

/**
 * An agent's colour, set by an owner or admin of its workspace (ADR 0051):
 *
 *   PUT /v1/orgs/:org/agents/:agent/color  (org:read, owner or admin now) -> AgentColorState
 *
 * Accounts holds it, one per agent, and publishes `agent.updated` so every
 * surface that draws the agent (messaging's still face included) wears the
 * same one. `null` clears it: the agent wears the colour its id gives.
 */
export const AgentColorInput = z.object({ color: AgentColor.nullable() }).strict();
export type AgentColorInput = z.infer<typeof AgentColorInput>;
export const AgentColorState = z.object({ agentId: z.string(), color: AgentColor.nullable(), version: z.number().int().min(0) });
export type AgentColorState = z.infer<typeof AgentColorState>;
export const SETUP_NAME_MAX = 60;
export const SETUP_AGENT_NAME_MAX = 40;
export const SETUP_INVITES_MAX = 20;
export const SETUP_PRODUCTS_MAX = 20;
/** An idempotency key: what the app sends per intent. */
export const SetupIntentKey = z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/);

const name = (max: number) =>
  z
    .string()
    .transform((s) => s.trim())
    .pipe(z.string().min(1).max(max));

export const WorkspaceSetupInput = z
  .object({
    workspaceName: name(SETUP_NAME_MAX),
    products: z.array(z.string().regex(/^[a-z][a-z0-9-]{1,39}$/)).max(SETUP_PRODUCTS_MAX),
    agent: z.object({ name: name(SETUP_AGENT_NAME_MAX), orb: z.number().int().min(0).max(ORB_COUNT - 1) }).strict().nullable(),
    client: z.enum(AI_CLIENTS).nullable(),
    invites: z.array(z.string().trim().toLowerCase().pipe(z.email().max(254))).max(SETUP_INVITES_MAX),
  })
  .strict();
export type WorkspaceSetupInput = z.input<typeof WorkspaceSetupInput>;

export const WorkspaceSetup = z.object({
  /** The workspace finished setup, or was in use before setup existed (an app installed or an agent made). */
  done: z.boolean(),
  workspaceName: z.string(),
  /** App ids installed and active in the workspace. */
  products: z.array(z.string()),
  agent: z.object({ id: z.string(), name: z.string(), orb: z.number().int() }).nullable(),
  client: z.enum(AI_CLIENTS).nullable(),
  /** Pending invitations. */
  invited: z.number().int().min(0),
  /** The workspace's one MCP address (ADR 0012). */
  mcpUrl: z.string(),
});
export type WorkspaceSetup = z.infer<typeof WorkspaceSetup>;

const MemberRoleName = z.enum(["owner", "admin", "member"]);

/**
 * A workspace's people and teams, as its members page in Accounts shows them
 * to the caller (ADR 0042, 0051), for the Admetos app's Worker:
 *
 *   GET /v1/orgs/:org/members  (org:read, any member) -> WorkspaceMembers
 *
 * Every member sees every member's name, email, role and teams. Owners and
 * admins also see when each member was last active and the invitations still
 * waiting; for anyone else those are absent, never empty or null. A personal
 * workspace has no teams. Accounts does not keep presence, so this answer
 * never says who is here now.
 */
export const WorkspaceMember = z.object({
  /** The person's id: the `sub` of their tokens and the id Drive shares to. */
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: MemberRoleName,
  /** Team ids, sorted. Empty in a personal workspace. */
  teams: z.array(z.string()),
  /** When one of their sessions was last used. Owners and admins only; null when none is left. */
  lastActiveAt: z.iso.datetime().nullable().optional(),
});
export type WorkspaceMember = z.infer<typeof WorkspaceMember>;

export const WorkspaceMembers = z.object({
  /** Name choices for the signed-in Admetos sharing dialog only. */
  agents: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
  members: z.array(WorkspaceMember),
  teams: z.array(z.object({ id: z.string(), name: z.string(), members: z.number().int().min(0) })),
  /** Invitations not yet accepted. Owners and admins only. */
  invitations: z.array(z.object({ id: z.string(), email: z.string(), role: MemberRoleName })).optional(),
});
export type WorkspaceMembers = z.infer<typeof WorkspaceMembers>;

// A workspace-scoped summary, never the raw security log.
export const WorkspaceAudit = z.object({
  items: z.array(z.object({
    seq: z.number().int().positive(),
    at: z.string().datetime(),
    action: z.string().min(1),
    actor: z.object({
      kind: z.enum(["user", "agent", "app", "operator", "system", "anonymous"]),
      name: z.string().nullable(),
    }),
    target: z.null(),
    ok: z.boolean(),
    traceId: z.null(),
  })).max(50),
  next: z.string().regex(/^[1-9][0-9]{0,15}$/).nullable(),
});
