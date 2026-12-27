import {
  CONNECTIONS_CATALOG,
  CONNECTIONS_EVENT_TYPES,
  SlackChannelsChanged,
  DEVELOPER_EVENT_TYPES,
  developerEventData,
  type DirectConnector,
  type DirectExecuteInput,
  type DirectToolkit,
  providerToolSlug,
  toolkitOf,
  type ConnectionStatus,
  type ConnectionsProvider,
  type ProviderAccount,
  type ProviderExecuteInput,
  type ProviderExecution,
  type ToolSchema,
} from "@admetos/contracts";

/**
 * Connections providers (ADR 0035): a deterministic fake to build and test
 * against, and the offline checks any provider adapter must pass. The checks
 * drive the port only, so they run the same against the fake and against a
 * real adapter pointed at a recorded or emulated API.
 */

export interface FakeConnectionsProvider extends ConnectionsProvider {
  /** The person finished signing in at the provider: the account becomes active. */
  complete(accountId: string): void;
  /** The provider refused or the person gave up: the account fails. */
  fail(accountId: string): void;
  /** Every call to `execute`, in order. */
  readonly calls: ProviderExecuteInput[];
  /** Accounts as the provider holds them, with the user each belongs to. */
  readonly accounts: Map<string, ProviderAccount & { userId: string }>;
  /** What the next Instant calls cost, in micro-dollars; undefined: the provider reports no charge. */
  instantChargeMicros: number | undefined;
  /** Make the next `execute` fail with this code. */
  failNext(code: NonNullable<ProviderExecution["error"]>): void;
  /** Make every call throw as if the provider did not answer, until set back. */
  down: boolean;
  /** What a connected account's call to a tool answers, by provider slug; unset tools answer their name and account. */
  readonly answers: Map<string, (input: ProviderExecuteInput) => ProviderExecution>;
}

/** Arguments the catalog's compensation and observe templates read, so the fake's schemas carry them. */
const KNOWN_ARGUMENTS: Record<string, string[]> = {
  GMAIL_MOVE_TO_TRASH: ["message_id"],
  GMAIL_UNTRASH_MESSAGE: ["message_id"],
  LINEAR_CREATE_LINEAR_ISSUE: ["title"],
  EXA_SEARCH: ["query"],
  GITHUB_LIST_REPOSITORY_ISSUES: ["owner", "repo"],
};

function schemaFor(slug: string): Record<string, unknown> {
  const props = Object.fromEntries((KNOWN_ARGUMENTS[slug] ?? []).map((a) => [a, { type: "string" }]));
  return { type: "object", properties: props, additionalProperties: true };
}

export function fakeConnectionsProvider(opts: { instantChargeMicros?: number } = {}): FakeConnectionsProvider {
  const accounts = new Map<string, ProviderAccount & { userId: string }>();
  const calls: ProviderExecuteInput[] = [];
  const answers = new Map<string, (input: ProviderExecuteInput) => ProviderExecution>();
  let seq = 0;
  let next: ProviderExecution["error"];
  const set = (id: string, status: ConnectionStatus) => {
    const a = accounts.get(id);
    if (a) accounts.set(id, { ...a, status });
  };
  const fake: FakeConnectionsProvider = {
    name: "fake",
    calls,
    accounts,
    answers,
    instantChargeMicros: opts.instantChargeMicros,
    down: false,
    complete: (id) => set(id, "active"),
    fail: (id) => set(id, "failed"),
    failNext(code) {
      next = code;
    },
    async startLink({ userId, toolkit, callbackUrl }) {
      if (fake.down) throw new Error("provider down");
      if (new URL(callbackUrl).protocol !== "https:") throw new Error("callback must be https");
      const id = `fake_acct_${String(++seq).padStart(4, "0")}`;
      accounts.set(id, { id, toolkit, status: "pending", userId });
      return { redirectUrl: `https://provider.example/connect/${id}?toolkit=${encodeURIComponent(toolkit)}`, accountId: id };
    },
    async account(id) {
      if (fake.down) throw new Error("provider down");
      const a = accounts.get(id);
      return a ? { id: a.id, toolkit: a.toolkit, status: a.status } : undefined;
    },
    async remove(id) {
      if (fake.down) throw new Error("provider down");
      accounts.delete(id);
    },
    async execute(input) {
      calls.push(structuredClone(input));
      if (fake.down) return { ok: false, error: "provider_unavailable" };
      if (next) {
        const code = next;
        next = undefined;
        return { ok: false, error: code };
      }
      const toolkit = toolkitOf(input.tool);
      if (!toolkit || input.tool !== input.tool.toUpperCase()) return { ok: false, error: "invalid_arguments" };
      if (input.account.kind === "instant") {
        if (input.account.toolkit !== toolkit.slug || toolkit.kind !== "instant") return { ok: false, error: "not_connected" };
        const charge = fake.instantChargeMicros;
        return { ok: true, data: { tool: input.tool, source: "instant" }, ...(charge !== undefined ? { chargeMicros: charge } : {}) };
      }
      const a = accounts.get(input.account.id);
      if (!a || a.status !== "active" || a.userId !== input.userId || a.toolkit !== toolkit.slug) return { ok: false, error: "not_connected" };
      const answer = answers.get(input.tool);
      return answer ? answer(structuredClone(input)) : { ok: true, data: { tool: input.tool, account: a.id } };
    },
    async listTools(toolkit): Promise<ToolSchema[]> {
      if (fake.down) throw new Error("provider down");
      const k = CONNECTIONS_CATALOG.find((t) => t.slug === toolkit);
      return (k?.tools ?? []).map((t) => {
        const slug = providerToolSlug(t.name);
        return { slug, name: slug, description: t.description, inputSchema: schemaFor(slug) };
      });
    },
  };
  return fake;
}

export interface ProviderUnderTest {
  provider: ConnectionsProvider;
  /** Do what a person does at the provider's page: finish connecting the account. */
  complete(accountId: string): void | Promise<void>;
  /** A connect toolkit and one of its tools (provider slug) that succeeds on an active account. */
  toolkit: string;
  tool: string;
  /** An Instant toolkit and tool, if the provider offers Instant. */
  instant?: { toolkit: string; tool: string };
}

export interface ProviderCheckResult {
  id: string;
  passed: boolean;
  detail?: string;
}

const CALLBACK = "https://accounts.admetos.example/orgs/acme/connections/return";
const USER = "adm:org_conformance:usr_conformance";
const OTHER = "adm:org_conformance:usr_someoneelse";
const ACCOUNT_KEYS = new Set(["id", "toolkit", "status"]);

/**
 * The offline checks a connections provider adapter passes (ADR 0035). Each
 * one names what it holds the adapter to; a failure says what was seen.
 */
export async function checkConnectionsProvider(subject: ProviderUnderTest): Promise<ProviderCheckResult[]> {
  const { provider } = subject;
  const results: ProviderCheckResult[] = [];
  const check = async (id: string, run: () => Promise<string | null>) => {
    try {
      const problem = await run();
      results.push(problem ? { id, passed: false, detail: problem } : { id, passed: true });
    } catch (err) {
      results.push({ id, passed: false, detail: `threw: ${err instanceof Error ? err.message : String(err)}` });
    }
  };

  let accountId = "";
  await check("provider.link-is-https-and-pending", async () => {
    const link = await provider.startLink({ userId: USER, toolkit: subject.toolkit, callbackUrl: CALLBACK });
    if (new URL(link.redirectUrl).protocol !== "https:") return `redirect is not https: ${link.redirectUrl}`;
    if (!link.accountId) return "no account id";
    accountId = link.accountId;
    const a = await provider.account(link.accountId);
    if (!a) return "the new account is unknown";
    return a.status === "pending" ? null : `a new account is ${a.status}, not pending`;
  });

  await check("provider.account-carries-no-credentials", async () => {
    if (!accountId) return "no account to read";
    await subject.complete(accountId);
    const a = await provider.account(accountId);
    if (!a) return "the account is unknown";
    const extra = Object.keys(a).filter((k) => !ACCOUNT_KEYS.has(k));
    if (extra.length) return `account carries ${extra.join(", ")}: only id, toolkit and status may leave the adapter`;
    if (a.status !== "active") return `a completed account is ${a.status}`;
    return a.toolkit === subject.toolkit ? null : `toolkit ${a.toolkit}, expected ${subject.toolkit}`;
  });

  await check("provider.executes-on-the-account-it-names", async () => {
    const r = await provider.execute({ tool: subject.tool, arguments: {}, userId: USER, account: { kind: "connected", id: accountId } });
    return r.ok ? null : `an active account's call failed: ${r.error}`;
  });

  await check("provider.refuses-another-users-account", async () => {
    const r = await provider.execute({ tool: subject.tool, arguments: {}, userId: OTHER, account: { kind: "connected", id: accountId } });
    return r.ok ? "a call ran on an account that belongs to another user" : null;
  });

  await check("provider.remove-is-idempotent", async () => {
    await provider.remove(accountId);
    await provider.remove(accountId);
    return (await provider.account(accountId)) ? "a removed account is still there" : null;
  });

  await check("provider.removed-account-runs-nothing", async () => {
    const r = await provider.execute({ tool: subject.tool, arguments: {}, userId: USER, account: { kind: "connected", id: accountId } });
    if (r.ok) return "a call ran on a removed account";
    return r.error ? null : "a failed call carries no error code";
  });

  await check("provider.lists-the-toolkit-tools", async () => {
    const tools = await provider.listTools(subject.toolkit);
    if (!tools.length) return "no tools listed";
    const stray = tools.find((t) => toolkitOf(t.slug)?.slug !== subject.toolkit && !t.slug.toLowerCase().startsWith(`${subject.toolkit}_`));
    if (stray) return `${stray.slug} is not a ${subject.toolkit} tool`;
    const bad = tools.find((t) => typeof t.inputSchema !== "object" || t.inputSchema === null);
    return bad ? `${bad.slug} has no input schema` : null;
  });

  if (subject.instant) {
    const { toolkit, tool } = subject.instant;
    await check("provider.instant-reports-a-whole-micro-charge", async () => {
      const r = await provider.execute({ tool, arguments: {}, userId: USER, account: { kind: "instant", toolkit } });
      if (!r.ok) return `an Instant call failed: ${r.error}`;
      if (r.chargeMicros === undefined) return null;
      return Number.isInteger(r.chargeMicros) && r.chargeMicros >= 0 ? null : `charge ${r.chargeMicros} is not whole micro-dollars`;
    });
  }
  return results;
}

// ---- developer platforms (ADR 0045, 0046) -----------------------------------------------

/** Keys a developer event's data must never carry, at any depth: free text and people. */
const FORBIDDEN_KEYS = ["message", "author", "committer", "email", "name", "title", "body", "text", "login", "pusher", "sender", "token", "secret"];

/**
 * What a normalized provider event must hold to (ADR 0046): its type is one
 * the contracts name, its data passes the type's strict schema, carries the
 * connection's URN, and nothing of it is free text or a person. Problems as
 * text; empty when it conforms.
 */
export function checkDeveloperEvent(type: string, data: unknown): string[] {
  const problems: string[] = [];
  if (!(Object.values(DEVELOPER_EVENT_TYPES) as string[]).includes(type)) return [`${type}: not a developer event type`];
  if (!developerEventData(type, data)) problems.push(`${type}: data does not hold to its schema`);
  const walk = (v: unknown, at: string) => {
    if (!v || typeof v !== "object") return;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.includes(k.toLowerCase())) problems.push(`${at}${k}: free text or a person never goes on the bus`);
      walk(x, `${at}${k}.`);
    }
  };
  walk(data, "data.");
  const urn = (data as { connection?: unknown } | null)?.connection;
  if (typeof urn !== "string" || !urn.startsWith("urn:admetos:connections:connection:")) problems.push(`${type}: data.connection names no connection`);
  return problems;
}

/**
 * What `channels_changed` must hold to (ADR 0069): the whole knowledge state
 * of a person's Slack link, as ids only. Its subject is the link's URN, its
 * data parses as `SlackChannelsChanged` with nothing beyond it, and nothing in
 * it is a channel's name, a message or a person's details. Problems as text;
 * empty when it conforms.
 */
export function checkSlackChannelsChanged(event: { type: string; subject?: string | undefined; data?: unknown }): string[] {
  if (event.type !== CONNECTIONS_EVENT_TYPES.channelsChanged) return [`${event.type}: not channels_changed`];
  const problems: string[] = [];
  if (!event.subject || !/^urn:admetos:connections:connection:con_[0-9a-z]{26}$/.test(event.subject)) problems.push("subject names no connection");
  const parsed = SlackChannelsChanged.safeParse(event.data);
  if (!parsed.success) problems.push("data does not hold to SlackChannelsChanged");
  const allowed = new Set(Object.keys(SlackChannelsChanged.shape));
  for (const k of Object.keys((event.data ?? {}) as Record<string, unknown>)) if (!allowed.has(k)) problems.push(`data.${k}: not part of the link's state; ids only go on the bus`);
  if (parsed.success && parsed.data.owner.kind !== "person") problems.push("only a person's Slack link is knowledge");
  return problems;
}

export interface FakeDirectConnector extends DirectConnector {
  /** Every call to `execute`, in order, with the link it ran on. */
  readonly calls: DirectExecuteInput[];
  /** External ids removed at the fake platform. */
  readonly removed: string[];
  /** Installations the fake platform says the person may use (GitHub's proof step). */
  owned: Set<string>;
}

/**
 * A deterministic direct connector for products and tests to build against:
 * two-step linking like GitHub's (a candidate, then proof), a credential
 * like Vercel's, and closed errors. No network.
 */
export function fakeDirectConnector(toolkit: DirectToolkit = "github"): FakeDirectConnector {
  const calls: DirectExecuteInput[] = [];
  const removed: string[] = [];
  const fake: FakeDirectConnector = {
    toolkit,
    calls,
    removed,
    owned: new Set(["1001"]),
    begin: ({ state }) => `https://fake.example/${toolkit}/install?state=${encodeURIComponent(state)}`,
    async complete({ params, state, candidate }) {
      if (params.error) return { kind: "refused", reason: "denied" };
      if (params.installation_id && !params.code) return { kind: "continue", url: `https://fake.example/${toolkit}/authorize?state=${encodeURIComponent(state)}`, candidate: params.installation_id };
      if (!params.code || !candidate) return { kind: "refused", reason: "invalid_request" };
      if (!fake.owned.has(candidate)) return { kind: "refused", reason: "mismatch" };
      return { kind: "linked", externalId: candidate, label: `fake ${candidate}`, ...(toolkit === "github" ? {} : { credential: { token: `fake-token-${candidate}` } }) };
    },
    async execute(input) {
      calls.push(input);
      return { ok: true, data: { tool: input.tool } };
    },
    async remove(link) {
      removed.push(link.externalId);
    },
  };
  return fake;
}
