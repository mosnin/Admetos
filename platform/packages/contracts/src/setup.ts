import { z } from "zod";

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

/** The AI clients setup can connect to the workspace's MCP address. */
export const AI_CLIENTS = ["claude", "codex", "grok"] as const;
export type AiClient = (typeof AI_CLIENTS)[number];

/** How many agent colours there are; an orb is an index into the app's palette. */
export const ORB_COUNT = 12;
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
