// The app's one data port (ADR 0051). Screens call this interface and nothing else: no fetch, no
// vendor SDK, no token. Two adapters implement it: `http` (the app's own Worker at /api, which holds
// the person's tokens) and `fake` (deterministic fixtures, for tests, previews and surfaces whose
// backend has not landed). Which adapter serves which surface is the SURFACES table, so a surface
// moves from fake to real by changing one line, and production never shows fixture data.
import type {
  Agent,
  AgentRun,
  Approval,
  AuditEntry,
  Card,
  ChatMessage,
  Connection,
  DriveItem,
  Home,
  LiveWork,
  Mandate,
  Member,
  Policy,
  SetupInput,
  SetupLedgerEntry,
  SetupState,
  Team,
  Viewer,
  Wallet,
  WorkItem,
} from "./types";

export type WorkFilter = "everything" | "mine" | "agents";

export interface Page<T> {
  items: T[];
  /** Opaque; absent on the last page. */
  next: string | null;
}

export interface AdmetosClient {
  viewer(): Promise<Viewer>;
  home(): Promise<Home>;
  agents(): Promise<Agent[]>;
  agent(id: string): Promise<{ agent: Agent; runs: AgentRun[]; mandates: Mandate[]; connections: Connection[] }>;
  /** Pause or resume an agent; the gateway refuses its next call at once (ADR 0011 kill switch, per agent). */
  setAgentPaused(id: string, paused: boolean): Promise<Agent>;
  /** An owner or admin gives an agent a colour (an ORB_PALETTE index), or null for the one its id gives. Accounts holds it. */
  setAgentColor(id: string, orb: number | null): Promise<{ orb: number | null }>;
  approvals(which: "waiting" | "decided"): Promise<Approval[]>;
  /** One vote on a held call (ADR 0026). Idempotent on (handle, viewer): a repeat returns the same state. */
  decide(handle: string, vote: "approve" | "deny", idempotencyKey: string): Promise<Approval>;
  work(filter: WorkFilter, cursor?: string): Promise<Page<WorkItem>>;
  /** Every piece of work the viewer's agents are doing or did, across products, newest first. */
  records(): Promise<LiveWork[]>;
  connections(): Promise<Connection[]>;
  cards(): Promise<Card[]>;
  wallet(): Promise<Wallet>;
  mandates(): Promise<Mandate[]>;
  revokeMandate(id: string, idempotencyKey: string): Promise<Mandate>;
  policies(): Promise<Policy[]>;
  audit(cursor?: string): Promise<Page<AuditEntry>>;
  members(): Promise<{ members: Member[]; teams: Team[] }>;
  drive(folder?: string): Promise<DriveItem[]>;
  chat(agentId: string): Promise<ChatMessage[]>;
  send(agentId: string, text: string, idempotencyKey: string): Promise<ChatMessage[]>;
  /** What setup knows about the workspace: its name, installs, first agent, client and invitations. */
  setup(): Promise<SetupState>;
  /** Apply setup's answers in one step. Idempotent on the key: a repeat returns the same ledger. */
  saveSetup(input: SetupInput, idempotencyKey: string): Promise<{ state: SetupState; ledger: SetupLedgerEntry[] }>;
}

/** Why a call failed, as a closed set. Screens choose their error copy from the code, never from server text. */
export type ClientErrorCode = "unauthenticated" | "forbidden" | "not_found" | "conflict" | "offline" | "unavailable" | "pending";

export class ClientError extends Error {
  constructor(
    readonly code: ClientErrorCode,
    /** For `pending`: the ADR whose backend this surface waits on. */
    readonly waitingOn?: string,
  ) {
    super(code);
    this.name = "ClientError";
  }
}

export type Surface = keyof AdmetosClient;

/**
 * Which backend answers each surface today. `live`: the http adapter calls a platform API that exists
 * on this branch. `pending`: no person-facing API exists yet; in production the screen says it is not
 * connected (ClientError "pending"), in previews and tests the fake answers. The note names the ADR or
 * service it waits on, and is what the report lists as pending.
 */
export const SURFACES: Record<Surface, { status: "live" | "pending"; source: string }> = {
  viewer: { status: "live", source: "BFF session: ID token claims (Accounts, ADR 0001); workspaces list pending ADR 0051 /v1/me" },
  home: { status: "pending", source: "composed by the BFF from approvals, agents and activity (ADR 0051)" },
  agents: { status: "pending", source: "agent registry across Govern, products and federation (ADRs 0054, 0055)" },
  agent: { status: "pending", source: "ADRs 0054 (always-on), 0047 to 0049 (scorecards), 0031 (mandates)" },
  setAgentPaused: { status: "pending", source: "Govern per-agent pause for a person token (ADR 0051)" },
  setAgentColor: { status: "live", source: "Accounts PUT /v1/orgs/:org/agents/:agent/color (accounts audience, owner or admin; ADR 0051)" },
  approvals: { status: "pending", source: "Govern approvals for a person token (ADR 0026, 0051)" },
  decide: { status: "pending", source: "Govern vote for a person token (ADR 0026, 0051)" },
  work: { status: "live", source: "events GET /v1/activity (events:read) and /v1/links cards" },
  records: { status: "pending", source: "run cards across products from the links graph, by agent (ADR 0029, 0051)" },
  connections: { status: "pending", source: "connections person read (ADR 0035 decision 7, 0045, 0046, 0051)" },
  cards: { status: "pending", source: "card vault person read (ADR 0036, 0051)" },
  wallet: { status: "live", source: "billing GET /v1/wallet, /v1/ledger, /v1/budgets (wallet:read)" },
  mandates: { status: "pending", source: "mandate store person read (ADR 0031, 0040, 0051)" },
  revokeMandate: { status: "pending", source: "mandate revoke for a person token (ADR 0040, 0051)" },
  policies: { status: "pending", source: "Govern policy read (ADR 0025, 0051)" },
  audit: { status: "pending", source: "Accounts audit log JSON (console spec, ADR 0051)" },
  members: { status: "pending", source: "Accounts members and teams JSON (ADR 0042, 0051)" },
  drive: { status: "live", source: "Drive service binding, DriveStore.list (ADR 0053)" },
  chat: { status: "pending", source: "agent layer conversation (ADR 0027, 0054) with the shared OpenUI layer" },
  send: { status: "pending", source: "agent layer conversation (ADR 0027, 0054)" },
  setup: { status: "live", source: "Accounts GET /v1/orgs/:org/setup (accounts audience, org:read; ADR 0051)" },
  saveSetup: { status: "live", source: "Accounts POST /v1/orgs/:org/setup (accounts audience, org:admin, owner or admin; ADR 0051)" },
};

/**
 * Compose the client: live surfaces from `live`, pending ones from `fallback` (the fake in previews and
 * tests), or a refusal in production. A surface is never silently served by fixtures in production.
 */
export function composeClient(live: AdmetosClient, fallback: AdmetosClient | null): AdmetosClient {
  const out = {} as Record<Surface, unknown>;
  for (const name of Object.keys(SURFACES) as Surface[]) {
    const entry = SURFACES[name];
    if (entry.status === "live") out[name] = (live[name] as (...a: unknown[]) => unknown).bind(live);
    else if (fallback) out[name] = (fallback[name] as (...a: unknown[]) => unknown).bind(fallback);
    else out[name] = () => Promise.reject(new ClientError("pending", entry.source));
  }
  return out as unknown as AdmetosClient;
}
