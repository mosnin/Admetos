import {
  DIRECT_TOKEN_LIFETIME,
  isDirectToolkit,
  providerRunnable,
  type TokenLifetime,
  CONNECTION_GRANT_CAP,
  CONNECTIONS_CATALOG,
  CONNECTIONS_EVENT_TYPES,
  canonicalJson,
  catalogTool,
  catalogToolkit,
  connectionsUrn,
  grantAllowed,
  granteeKey,
  lifecycleEffect,
  mayUse,
  providerToolSlug,
  toolkitOf,
  type ConnectionOwner,
  type ConnectionPrincipal,
  type ConnectionsProvider,
  type ExecuteErrorCode,
  type ExecuteResult,
  type Grantee,
  type LifecycleDelivery,
  type ToolkitStatus,
  knownSecrets,
  scrubJson,
  SLACK_HISTORY_TOOL,
  SLACK_TOOLKIT,
  SlackHistoryArguments,
  parseSlackHistoryPage,
  slackKnowledgeRefusal,
} from "@admetos/contracts";
import { createLogger, currentTrace, errorFields, setSpanAttributes } from "@admetos/sdk/trace";
import {
  PENDING_TTL_MS,
  deleteGrantStatement,
  forgetChoicesStatement,
  getConnection,
  insertConnection,
  instantEnabled,
  listConnections,
  preferredConnection,
  newId,
  providerUserId,
  putGrantStatement,
  receiptStatement,
  revokeStatement,
  setInstantStatement,
  slackBumpStatement,
  slackBumpWhereStatement,
  slackChoiceOf,
  writerGuard,
  slackStateEventStatement,
  type Connection,
} from "./store.js";
import { eventStatement, type PendingEvent } from "./outbox.js";
import type { Wallet } from "./wallet.js";
import { connectorFor, isDirectConnection, linkDirect, linkOf, startDirect, storeRenewed, type DirectDeps, type LinkAnswer } from "./direct.js";
import { argumentNamesMatch } from "@admetos/sdk/mcp-wire";
import { providerShapes } from "./mcp-schemas.js";
import { argumentsMatch } from "./schema.js";

const log = createLogger("connections");

export interface Core {
  db: D1Database;
  /** Null when no provider is configured: connecting and calling answer `provider_unavailable`. */
  provider: ConnectionsProvider | null;
  /** Null when billing is not configured: Instant answers `wallet_unavailable`. */
  wallet: Wallet | null;
  /** First-party connectors for the developer platforms (ADR 0045); absent or empty, those toolkits use the provider. */
  direct?: DirectDeps;
  /** The service's own secrets (its provider key, app secrets): never in what a tool answers (ADR 0075). */
  secrets?: readonly string[];
  now(): number;
}

/** A refusal the HTTP layer turns into a status and a closed code. */
export class Refused extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 503,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

// ---- calling a tool --------------------------------------------------------------

export interface CallContext {
  orgId: string;
  /** The product that called, or `mcp` for the gateway path. */
  app: string;
  principal: ConnectionPrincipal;
  /** The gateway path runs only declared catalog tools; a product may run any tool of a catalog toolkit. */
  catalogOnly: boolean;
}

async function sha256Ref(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return `sha256:${[...digest].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** The connections a principal may use for a toolkit, best first: the person's own (or the actor's), then the org's. */
export function usable(connections: Connection[], p: ConnectionPrincipal): Connection[] {
  const self = p.kind === "person" ? p.id : p.kind === "app" && p.actor?.kind === "person" ? p.actor.id : undefined;
  const rank = (c: Connection) => (c.owner.kind === "person" && c.owner.id === self ? 0 : c.owner.kind === "org" ? 1 : 2);
  return connections.filter((c) => mayUse(c, p)).sort((a, b) => rank(a) - rank(b) || a.createdAt - b.createdAt);
}

function principalOf(p: ConnectionPrincipal): { kind: "person" | "agent" | "app"; id: string } {
  return { kind: p.kind, id: p.id };
}

/** Run one tool for a principal and leave exactly one receipt, whatever happened. */
export async function executeTool(core: Core, ctx: CallContext, req: { tool: string; arguments: Record<string, unknown>; connection?: string; ifMatch?: string }): Promise<ExecuteResult> {
  const { db } = core;
  const traceId = currentTrace()?.traceId;
  const receiptId = newId("rcp");
  const name = req.tool.toLowerCase();
  const toolkit = toolkitOf(name);
  const declared = catalogTool(name);
  const argumentsHash = await sha256Ref(canonicalJson(req.arguments));
  const actor = ctx.principal.kind === "app" && ctx.principal.actor ? `${ctx.principal.actor.kind}:${ctx.principal.actor.id}` : undefined;
  const agentId = ctx.principal.kind === "agent" ? ctx.principal.id : ctx.principal.kind === "app" && ctx.principal.actor?.kind === "agent" ? ctx.principal.actor.id : undefined;

  let source: "connection" | "instant" | undefined;
  let connectionId: string | undefined;
  let holdId: string | undefined;
  let creditsMicros: number | undefined;
  // The credentials this call opened: a vendor that echoes one back never hands it to the caller (ADR 0075).
  const opened: (string | undefined)[] = [];

  const finish = async (result: { ok: true; data: unknown; etag?: string } | { ok: false; code: ExecuteErrorCode; message: string }): Promise<ExecuteResult> => {
    if (result.ok) {
      const clean = scrubJson(result.data, knownSecrets([...opened, ...(core.secrets ?? [])]));
      if (clean.count) {
        setSpanAttributes({ "admetos.scrubbed": clean.count });
        log.info("a tool's answer was scrubbed", { receipt: receiptId, orgId: ctx.orgId, tool: name, count: clean.count });
        result = { ...result, data: clean.value };
      }
    }
    const now = core.now();
    const outcome = result.ok ? "ok" : result.code;
    const event: PendingEvent = {
      orgId: ctx.orgId,
      type: CONNECTIONS_EVENT_TYPES.called,
      subject: connectionsUrn("call", receiptId),
      data: {
        tool: name,
        toolkit: toolkit?.slug ?? null,
        app: ctx.app,
        principal: principalOf(ctx.principal),
        ...(actor ? { actor } : {}),
        source: source ?? null,
        outcome,
        ...(connectionId ? { connection: connectionsUrn("connection", connectionId) } : {}),
        ...(creditsMicros !== undefined ? { chargedMicros: creditsMicros } : {}),
      },
      actor: { type: "system", id: "connections" },
    };
    try {
      await db.batch([
        receiptStatement(db, {
          id: receiptId,
          orgId: ctx.orgId,
          app: ctx.app,
          principal: principalOf(ctx.principal),
          ...(actor ? { actor } : {}),
          tool: name,
          toolkit: toolkit?.slug ?? "unknown",
          ...(source ? { source } : {}),
          ...(connectionId ? { connectionId } : {}),
          argumentsHash,
          outcome,
          ...(traceId ? { traceId } : {}),
          ...(holdId ? { holdId } : {}),
          ...(creditsMicros !== undefined ? { creditsMicros } : {}),
          createdAt: now,
        }),
        eventStatement(db, event, now),
      ]);
    } catch (err) {
      // A receipt that cannot be written is logged by id, never with the call's content.
      log.error("receipt not written", { receipt: receiptId, orgId: ctx.orgId, tool: name, ...errorFields(err) });
    }
    log.info("tool called", { receipt: receiptId, orgId: ctx.orgId, app: ctx.app, tool: name, source: source ?? null, outcome });
    return {
      ok: result.ok,
      ...(result.ok ? { data: result.data, ...(result.etag ? { etag: result.etag } : {}) } : { error: { code: result.code, message: result.message } }),
      receipt: receiptId,
      ...(source ? { source } : {}),
      ...(connectionId ? { connection: connectionId } : {}),
      ...(creditsMicros !== undefined ? { credits: Math.ceil(creditsMicros / 1000) } : {}),
      ...(traceId ? { traceId } : {}),
    };
  };

  const fail = (code: ExecuteErrorCode, message: string) => finish({ ok: false, code, message });
  const providerError = (code: NonNullable<Awaited<ReturnType<ConnectionsProvider["execute"]>>["error"]>) =>
    code === "not_connected"
      ? fail("not_connected", "the connection no longer works; connect it again")
      : code === "invalid_arguments"
        ? fail("invalid_arguments", "the tool refused these arguments")
        : code === "payment_required"
          ? fail("payment_required", "the provider refused the charge")
          : code === "provider_unavailable"
            ? fail("provider_unavailable", "the provider did not answer; try again")
            : code === "precondition_failed"
              ? fail("precondition_failed", "the record changed since it was read; nothing ran")
              : fail("provider_error", "the tool failed");

  if (!toolkit || (ctx.catalogOnly && !declared)) return fail("unknown_tool", `no tool ${name} in the catalog`);
  const slug = providerToolSlug(name);
  // Reading a Slack conversation has a pinned shape (ADR 0069): only the arguments Admetos accepts go on, and the
  // answer is the history page, whatever the provider's envelope.
  const history = slug === SLACK_HISTORY_TOOL ? SlackHistoryArguments.safeParse(req.arguments) : undefined;
  if (history && !history.success) return fail("invalid_arguments", "the arguments do not match the tool's schema");
  const args: Record<string, unknown> = history?.success ? history.data : req.arguments;

  // Provider-specific schemas apply only to the curated MCP API. Recheck
  // the field names before reaching a provider or reserving money. Direct
  // connectors and Slack history use their stronger pinned validators.
  const checkFields = async () => {
    if (!ctx.catalogOnly || history) return;
    const schema = (await providerShapes(core, toolkit)).get(slug);
    if (!schema) return fail("provider_unavailable", "the advertised argument schema is not available");
    if (!argumentNamesMatch(schema, args)) return fail("invalid_arguments", "check required and unknown arguments");
  };

  if (toolkit.kind === "connect") {
    // Nothing could run it: no provider, and no direct connector for this toolkit.
    if (!core.provider && !connectorFor(core.direct, toolkit.slug)) return fail("provider_unavailable", "no provider is configured");
    let chosen: Connection | undefined;
    // A direct toolkit's tool runs on a direct connection whenever the caller has one; only the tools the
    // provider ran before may still run on a connection it made (ADR 0045, decision 11).
    const directOnly = isDirectToolkit(toolkit.slug) && !providerRunnable(toolkit.slug, name);
    const needsDirect = () => fail("not_connected", `${name} needs ${toolkit.name} connected directly; connect ${toolkit.name} again`);
    if (req.connection) {
      const c = await getConnection(db, ctx.orgId, req.connection);
      if (!c || c.toolkit !== toolkit.slug) return fail("not_connected", "no such connection for this toolkit");
      if (!mayUse(c, ctx.principal)) return fail("not_permitted", "this connection is not granted to the caller");
      if (directOnly && !isDirectConnection(c)) return needsDirect();
      chosen = c;
    } else {
      chosen = await preferredConnection(db, ctx.orgId, toolkit.slug, ctx.principal);
      if (!chosen) return fail("not_connected", `${toolkit.name} is not connected for the caller`);
      if (directOnly && !isDirectConnection(chosen)) return needsDirect();
    }
    source = "connection";
    connectionId = chosen.id;
    // A product reads a person's Slack link only in a channel its owner chose and can read: the one rule (ADR 0069).
    if (history?.success && ctx.principal.kind === "app" && chosen.owner.kind === "person") {
      const refusal = slackKnowledgeRefusal({ via: "link", connectionId: chosen.id }, history.data.channel, { ...chosen, ...(await slackChoiceOf(db, chosen.id)) });
      if (refusal) return fail("not_permitted", "a product reads only a channel the link's owner chose and can read");
    }
    if (isDirectConnection(chosen)) {
      // A direct connection runs only declared tools, with arguments its own schema allows (ADR 0045).
      const connector = connectorFor(core.direct, chosen.toolkit);
      if (!connector || !core.direct) return fail("provider_unavailable", `${toolkit.name} is not configured`);
      if (!declared?.tool.inputSchema) return fail("unknown_tool", `no tool ${name} in the catalog`);
      if (!argumentsMatch(declared.tool.inputSchema, req.arguments)) return fail("invalid_arguments", "the arguments do not match the tool's schema");
      let link;
      try {
        link = await linkOf(core.direct, chosen);
        opened.push(link.credential?.token, link.credential?.refreshToken);
      } catch (err) {
        log.error("a direct credential could not be opened", { connection: chosen.id, ...errorFields(err) });
        return fail("provider_unavailable", "the connection's credential is not readable");
      }
      // A conditional write (ADR 0032): only a direct connector can send the tag, so only it is given one.
      const r = await connector.execute({ tool: name, arguments: req.arguments, link, ...(req.ifMatch ? { ifMatch: req.ifMatch } : {}) });
      if (r.credential) {
        opened.push(r.credential.token, r.credential.refreshToken);
        await storeRenewed(db, core.direct, chosen, r.credential, core.now()).catch((err) => log.warn("storing a renewed credential failed", { connection: chosen.id, ...errorFields(err) }));
      }
      return r.ok ? finish({ ok: true, data: r.data ?? null, ...(r.etag ? { etag: r.etag } : {}) }) : providerError(r.error ?? "provider_error");
    }
    if (!core.provider) return fail("provider_unavailable", "no provider is configured");
    const rejected = await checkFields();
    if (rejected) return rejected;
    const r = await core.provider.execute({ tool: slug, arguments: args, userId: chosen.providerUserId, account: { kind: "connected", id: chosen.providerAccountId } });
    if (!r.ok) return providerError(r.error ?? "provider_error");
    if (history) {
      const page = parseSlackHistoryPage(r.data);
      return page ? finish({ ok: true, data: page }) : fail("provider_error", "the tool's answer was not a history page");
    }
    return finish({ ok: true, data: r.data ?? null });
  }

  if (!core.provider) return fail("provider_unavailable", "no provider is configured");
  // Instant: only declared tools, which carry the trusted bound a hold needs.
  const bound = declared?.tool.maxCredits;
  if (!bound) return fail("unknown_tool", `no Instant tool ${name} in the catalog`);
  if (!(await instantEnabled(db, ctx.orgId))) return fail("instant_off", "Instant tools are off for this workspace");
  if (!core.wallet) return fail("wallet_unavailable", "the wallet is not reachable");
  const rejected = await checkFields();
  if (rejected) return rejected;
  source = "instant";
  const hold = await core.wallet.hold(ctx.orgId, { key: receiptId, credits: bound, ...(agentId ? { agentId } : {}), description: `Instant ${name}` });
  if (!hold.ok) return fail(hold.code, hold.code === "payment_required" ? "the wallet cannot cover this call" : "the wallet is not reachable");
  holdId = hold.holdId;
  const r = await core.provider.execute({ tool: slug, arguments: req.arguments, userId: providerUserId(ctx.orgId, { kind: "org" }), account: { kind: "instant", toolkit: toolkit.slug } });
  const boundMicros = bound * 1000;
  // The reported charge, capped at the hold; the whole bound when a call that ran reports none; nothing for a call that did not run.
  creditsMicros = Math.min(r.chargeMicros ?? (r.ok ? boundMicros : 0), boundMicros);
  try {
    await core.wallet.settle(ctx.orgId, holdId, receiptId, creditsMicros);
  } catch (err) {
    // The hold expires on its own and releases; the receipt names it for reconciliation.
    log.error("settling an Instant hold failed", { receipt: receiptId, hold: holdId, orgId: ctx.orgId, ...errorFields(err) });
  }
  return r.ok ? finish({ ok: true, data: r.data ?? null }) : providerError(r.error ?? "provider_error");
}

/** What a principal can use now, toolkit by toolkit. */
export async function toolkitStatuses(core: Core, orgId: string, p: ConnectionPrincipal): Promise<ToolkitStatus[]> {
  const all = await listConnections(core.db, orgId);
  const instant = await instantEnabled(core.db, orgId);
  return CONNECTIONS_CATALOG.map((k) => ({
    slug: k.slug,
    name: k.name,
    kind: k.kind,
    usable: k.kind === "instant" ? instant : all.some((c) => c.toolkit === k.slug && mayUse(c, p)),
  }));
}

// ---- managing connections (Accounts) ----------------------------------------------

export interface Viewer {
  id: string;
  admin: boolean;
}

export interface ConnectionView {
  id: string;
  toolkit: string;
  owner: ConnectionOwner;
  status: Connection["status"];
  grants: Grantee[];
  createdAt: number;
  /** Direct connections: what was connected (a GitHub account, a Cloudflare account), and that it runs without the provider. */
  label?: string;
  direct?: boolean;
  /** What an agent's call through it carries (contracts `TokenLifetime`). */
  token: TokenLifetime;
  /** The last call through it, when there has been one. */
  lastUsedAt?: number;
}

function view(c: Connection, lastUsedAt?: number): ConnectionView {
  const direct = isDirectConnection(c);
  return {
    id: c.id,
    toolkit: c.toolkit,
    owner: c.owner,
    status: c.status,
    grants: [...c.grants],
    createdAt: c.createdAt,
    ...(c.label ? { label: c.label } : {}),
    ...(direct ? { direct: true } : {}),
    token: direct && isDirectToolkit(c.toolkit) ? DIRECT_TOKEN_LIFETIME[c.toolkit] : "provider",
    ...(lastUsedAt !== undefined ? { lastUsedAt } : {}),
  };
}

/** When each of an org's connections last carried a call. */
async function lastUses(db: D1Database, orgId: string): Promise<Map<string, number>> {
  const { results } = await db
    .prepare("SELECT connection_id AS id, MAX(created_at) AS at FROM calls WHERE org_id = ? AND connection_id IS NOT NULL GROUP BY connection_id")
    .bind(orgId)
    .all<{ id: string; at: number }>();
  return new Map(results.map((r) => [r.id, r.at]));
}

/** A person manages their own connections; an admin also manages the org's and may revoke anyone's. */
function manages(c: Connection, v: Viewer): boolean {
  return v.admin || (c.owner.kind === "person" && c.owner.id === v.id);
}

/** Bring pending connections up to date with the provider; a few at a time so a page load stays quick. */
async function refreshPending(core: Core, connections: Connection[]): Promise<void> {
  if (!core.provider) return;
  const now = core.now();
  // A direct connection settles when its person comes back, never by polling.
  for (const c of connections.filter((x) => x.status === "pending" && !isDirectConnection(x)).slice(0, 5)) {
    try {
      const a = await core.provider.account(c.providerAccountId);
      const status = !a ? "failed" : a.status;
      if (status !== "pending") {
        // A transition from the state this request read, never an overwrite: the status, a person's Slack link's
        // revision and both events land as one conditional unit, so a refresh that lost the race to another
        // changes nothing and publishes nothing (ADR 0069).
        const writer = newId("evt");
        const won = writerGuard(c.id, writer);
        const results = await core.db.batch([
          core.db.prepare("UPDATE connections SET status = ?, choice_writer = ?, updated_at = ? WHERE id = ? AND status = 'pending'").bind(status, writer, now, c.id),
          ...(isKnowledgeLink(c) ? [slackBumpStatement(core.db, c.id, writer, now, { sql: "choice_writer = ?", binds: [writer] })] : []),
          ...(status === "active" ? [eventStatement(core.db, { orgId: c.orgId, type: CONNECTIONS_EVENT_TYPES.connected, subject: connectionsUrn("connection", c.id), data: { toolkit: c.toolkit, owner: c.owner }, actor: { type: "system", id: "connections" } }, now, undefined, won)] : []),
          ...(isKnowledgeLink(c) ? [slackStateEventStatement(core.db, c.id, writer, "status", { type: "system", id: "connections" }, now)] : []),
        ]);
        const moved = ((results[0] as D1Result | undefined)?.meta.changes ?? 0) > 0;
        c.status = moved ? status : ((await getConnection(core.db, c.orgId, c.id))?.status ?? c.status);
      }
    } catch (err) {
      log.warn("refreshing a pending connection failed", { connection: c.id, ...errorFields(err) });
    }
  }
}

/** A person's own Slack link, until it is revoked: the links whose knowledge state `channels_changed` carries (ADR 0069). */
function isKnowledgeLink(c: Connection): boolean {
  return c.toolkit === SLACK_TOOLKIT && c.owner.kind === "person" && c.status !== "revoked";
}

/**
 * Grant or withdraw a connection. On a person's Slack link a product's grant
 * is part of its knowledge state, so the change moves the link's revision and
 * publishes `channels_changed` in the same batch, once, and only when the
 * grant really changed.
 */
async function changeGrant(core: Core, c: Connection, g: Grantee, op: "put" | "delete", by: string): Promise<void> {
  const { db } = core;
  const now = core.now();
  const key = granteeKey(g);
  // A new grant lands only while the link holds fewer than CONNECTION_GRANT_CAP, checked in the statement that writes
  // it, so no interleaving of grants carries a link past the cap that every view and event of its grants is bounded by.
  const room = { sql: "(SELECT COUNT(*) FROM grants WHERE connection_id = ?) < ?", binds: [c.id, CONNECTION_GRANT_CAP] };
  if (g.kind !== "app" || !isKnowledgeLink(c)) {
    if (op === "delete") {
      await deleteGrantStatement(db, c, g).run();
      return;
    }
    const r = await db
      .prepare(`INSERT INTO grants (connection_id, org_id, grantee, created_by, created_at) SELECT ?, ?, ?, ?, ? WHERE ${room.sql} ON CONFLICT (connection_id, grantee) DO NOTHING`)
      .bind(c.id, c.orgId, key, by, now, ...room.binds)
      .run();
    if ((r.meta.changes ?? 0) === 0) await refuseIfFull(db, c.id, key);
    return;
  }
  // The grant, the revision and the event land together or not at all: the bump runs only when the grant really
  // changes (and, for a new grant, while there is room) and the link is still a person's live Slack link, and the
  // grant itself only for the batch that bumped.
  const writer = newId("evt");
  const held = "EXISTS (SELECT 1 FROM grants WHERE connection_id = ? AND grantee = ?)";
  const won = writerGuard(c.id, writer);
  const when = op === "put" ? { sql: `NOT ${held} AND ${room.sql}`, binds: [c.id, key, ...room.binds] } : { sql: held, binds: [c.id, key] };
  const results = await db.batch([
    slackBumpStatement(db, c.id, writer, now, when),
    op === "put"
      ? db.prepare(`INSERT INTO grants (connection_id, org_id, grantee, created_by, created_at) SELECT ?, ?, ?, ?, ? WHERE ${won.sql} ON CONFLICT (connection_id, grantee) DO NOTHING`).bind(c.id, c.orgId, key, by, now, ...won.binds)
      : db.prepare(`DELETE FROM grants WHERE connection_id = ? AND grantee = ? AND ${won.sql}`).bind(c.id, key, ...won.binds),
    slackStateEventStatement(db, c.id, writer, "grants", { type: "user", id: by }, now),
  ]);
  if (op === "put" && ((results[0] as D1Result | undefined)?.meta.changes ?? 0) === 0) await refuseIfFull(db, c.id, key);
}

/** After a grant that wrote nothing: already held is fine, a link at the cap is refused. Nothing was written either way. */
async function refuseIfFull(db: D1Database, id: string, key: string): Promise<void> {
  const row = await db
    .prepare("SELECT EXISTS (SELECT 1 FROM grants WHERE connection_id = ? AND grantee = ?) AS held, (SELECT COUNT(*) FROM grants WHERE connection_id = ?) AS n")
    .bind(id, key, id)
    .first<{ held: number; n: number }>();
  if (row && row.held !== 1 && row.n >= CONNECTION_GRANT_CAP) {
    throw new Refused(409, "too_many_grants", `a connection holds at most ${CONNECTION_GRANT_CAP} grants; withdraw one first`);
  }
}

export async function manageState(core: Core, orgId: string, v: Viewer): Promise<{ instantEnabled: boolean; connections: ConnectionView[] }> {
  const all = await listConnections(core.db, orgId);
  const visible = all.filter((c) => c.owner.kind === "org" || manages(c, v));
  await refreshPending(core, visible);
  const used = await lastUses(core.db, orgId);
  return { instantEnabled: await instantEnabled(core.db, orgId), connections: visible.filter((c) => c.status !== "failed" || manages(c, v)).map((c) => view(c, used.get(c.id))) };
}

export async function connect(
  core: Core,
  orgId: string,
  v: Viewer,
  req: { toolkit: string; owner: "person" | "org"; callbackUrl: string },
): Promise<{ connection: ConnectionView; redirectUrl: string; state?: string }> {
  const toolkit = catalogToolkit(req.toolkit);
  if (!toolkit || toolkit.kind !== "connect") throw new Refused(400, "unknown_toolkit", "no such toolkit to connect");
  if (req.owner === "org" && !v.admin) throw new Refused(403, "forbidden", "only an owner or admin connects for the workspace");
  const owner: ConnectionOwner = req.owner === "org" ? { kind: "org" } : { kind: "person", id: v.id };
  const connector = toolkit.via === "direct" ? connectorFor(core.direct, toolkit.slug) : undefined;
  if (connector) {
    // The callback is Accounts' link route for this toolkit, registered with the platform (ADR 0045).
    if (new URL(req.callbackUrl).pathname !== `/connections/link/${toolkit.slug}`) throw new Refused(400, "invalid_request", "a direct toolkit returns to its link route");
    const started = await startDirect(core.db, connector, { orgId, owner, createdBy: v.id, redirectUri: req.callbackUrl }, core.now());
    return { connection: view((await getConnection(core.db, orgId, started.connectionId))!), redirectUrl: started.redirectUrl, state: started.state };
  }
  if (!core.provider) throw new Refused(503, "provider_unavailable", "no provider is configured");
  const userId = providerUserId(orgId, owner);
  let link;
  try {
    link = await core.provider.startLink({ userId, toolkit: toolkit.slug, callbackUrl: req.callbackUrl });
  } catch (err) {
    log.warn("starting a connection failed", { orgId, toolkit: toolkit.slug, ...errorFields(err) });
    throw new Refused(503, "provider_unavailable", "the provider could not start the connection");
  }
  const id = newId("con");
  const now = core.now();
  await insertConnection(core.db, { id, orgId, owner, toolkit: toolkit.slug, provider: core.provider.name, providerAccountId: link.accountId, providerUserId: userId, createdBy: v.id }, now);
  const c = (await getConnection(core.db, orgId, id))!;
  return { connection: view(c), redirectUrl: link.redirectUrl };
}

/** One return from a platform, for the person who started the link (ADR 0045). */
export async function link(core: Core, orgId: string, v: Viewer, id: string, req: { state: string; params: Record<string, string>; redirectUri: string }): Promise<LinkAnswer> {
  if (!core.direct) throw new Refused(404, "not_found", "no such connection");
  return linkDirect(core.db, core.direct, { orgId, viewerId: v.id, connectionId: id, ...req }, core.now());
}

export async function refresh(core: Core, orgId: string, v: Viewer, id: string): Promise<ConnectionView> {
  const c = await getConnection(core.db, orgId, id);
  if (!c || !(c.owner.kind === "org" || manages(c, v))) throw new Refused(404, "not_found", "no such connection");
  await refreshPending(core, [c]);
  return view(c);
}

export async function disconnect(core: Core, orgId: string, v: Viewer, id: string): Promise<void> {
  const c = await getConnection(core.db, orgId, id);
  if (!c || c.status === "revoked") throw new Refused(404, "not_found", "no such connection");
  if (!manages(c, v)) throw new Refused(403, "forbidden", "only its owner or an admin disconnects it");
  const now = core.now();
  await core.db.batch([
    forgetChoicesStatement(core.db, "id = ?", c.id),
    revokeStatement(core.db, "id = ?", now, c.id),
    eventStatement(core.db, { orgId, type: CONNECTIONS_EVENT_TYPES.disconnected, subject: connectionsUrn("connection", c.id), data: { toolkit: c.toolkit, owner: c.owner, reason: "disconnected" }, actor: { type: "user", id: v.id } }, now),
  ]);
  await removeRevoked(core, orgId);
}

export async function grant(core: Core, orgId: string, v: Viewer, id: string, g: Grantee): Promise<ConnectionView> {
  const c = await getConnection(core.db, orgId, id);
  if (!c || c.status === "revoked") throw new Refused(404, "not_found", "no such connection");
  if (!manages(c, v)) throw new Refused(403, "forbidden", "only its owner or an admin grants it");
  if (!grantAllowed(c.owner, g)) throw new Refused(400, "invalid_grant", "a person's connection is granted to a product or an agent, never to other people");
  await changeGrant(core, c, g, "put", v.id);
  return view((await getConnection(core.db, orgId, id))!);
}

export async function ungrant(core: Core, orgId: string, v: Viewer, id: string, g: Grantee): Promise<ConnectionView> {
  const c = await getConnection(core.db, orgId, id);
  if (!c) throw new Refused(404, "not_found", "no such connection");
  if (!manages(c, v)) throw new Refused(403, "forbidden", "only its owner or an admin revokes a grant");
  await changeGrant(core, c, g, "delete", v.id);
  return view((await getConnection(core.db, orgId, id))!);
}

export async function setInstant(core: Core, orgId: string, v: Viewer, enabled: boolean): Promise<void> {
  if (!v.admin) throw new Refused(403, "forbidden", "only an owner or admin turns Instant on or off");
  await setInstantStatement(core.db, orgId, enabled, v.id, core.now()).run();
}

// ---- lifecycle (ADR 0020) ----------------------------------------------------------

/** Apply Accounts lifecycle events for one org. Each event once; returns how many were new. */
export async function applyLifecycle(core: Core, orgId: string, delivery: LifecycleDelivery): Promise<number> {
  const { db } = core;
  let applied = 0;
  for (const e of delivery.events) {
    if (e.orgid !== orgId) continue;
    const effect = lifecycleEffect(e.type, e.data ?? {});
    const now = core.now();
    const fresh = await db.prepare("INSERT INTO lifecycle_events (id, org_id, type, received_at) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING").bind(e.id, orgId, e.type, now).run();
    if ((fresh.meta.changes ?? 0) === 0 || !effect || effect.org !== orgId) continue;
    applied++;
    const stmts: D1PreparedStatement[] = [];
    const disconnected = async (where: string, ...binds: unknown[]) => {
      const { results } = await db.prepare(`SELECT id, toolkit, owner_kind, owner_id FROM connections WHERE status != 'revoked' AND ${where}`).bind(...binds).all<{ id: string; toolkit: string; owner_kind: string; owner_id: string | null }>();
      for (const r of results) {
        stmts.push(
          eventStatement(db, { orgId, type: CONNECTIONS_EVENT_TYPES.disconnected, subject: connectionsUrn("connection", r.id), data: { toolkit: r.toolkit, owner: r.owner_kind === "org" ? { kind: "org" } : { kind: "person", id: r.owner_id }, reason: e.type }, actor: { type: "system", id: "accounts" } }, now),
        );
      }
      stmts.push(forgetChoicesStatement(db, where, ...binds));
      stmts.push(revokeStatement(db, where, now, ...binds));
    };
    switch (effect.kind) {
      case "person": {
        await disconnected("org_id = ? AND owner_kind = 'person' AND owner_id = ?", orgId, effect.userId);
        stmts.push(db.prepare("DELETE FROM grants WHERE org_id = ? AND grantee = ?").bind(orgId, granteeKey({ kind: "person", id: effect.userId })));
        if (effect.erase) {
          stmts.push(db.prepare("UPDATE connections SET created_by = NULL WHERE org_id = ? AND created_by = ?").bind(orgId, effect.userId));
          stmts.push(db.prepare("UPDATE grants SET created_by = NULL WHERE org_id = ? AND created_by = ?").bind(orgId, effect.userId));
          stmts.push(db.prepare("UPDATE org_settings SET updated_by = NULL WHERE org_id = ? AND updated_by = ?").bind(orgId, effect.userId));
          stmts.push(db.prepare("UPDATE calls SET principal_id = 'erased' WHERE org_id = ? AND principal_kind = 'person' AND principal_id = ?").bind(orgId, effect.userId));
          stmts.push(db.prepare("UPDATE calls SET actor = 'person:erased' WHERE org_id = ? AND actor = ?").bind(orgId, `person:${effect.userId}`));
        }
        break;
      }
      case "org":
        await disconnected("org_id = ?", orgId);
        stmts.push(setInstantStatement(db, orgId, false, null, now));
        break;
      case "agent":
        stmts.push(db.prepare("DELETE FROM grants WHERE org_id = ? AND grantee = ?").bind(orgId, granteeKey({ kind: "agent", id: effect.agentId })));
        break;
      case "app": {
        // Every person's Slack link that loses the product moves to its next revision and publishes its new state,
        // in the batch that deletes the grants, chosen by the same predicate inside the batch, so no link can lose
        // the grant without its event (ADR 0069).
        const key = granteeKey({ kind: "app", id: effect.appId });
        const writer = newId("evt");
        stmts.push(slackBumpWhereStatement(db, writer, now, { sql: "org_id = ? AND id IN (SELECT connection_id FROM grants WHERE org_id = ? AND grantee = ?)", binds: [orgId, orgId, key] }));
        stmts.push(db.prepare("DELETE FROM grants WHERE org_id = ? AND grantee = ?").bind(orgId, key));
        stmts.push(slackStateEventStatement(db, undefined, writer, "grants", { type: "system", id: "accounts" }, now));
        break;
      }
    }
    await db.batch(stmts);
    log.info("lifecycle applied", { orgId, event: e.id, type: e.type, effect: effect.kind });
  }
  if (applied) await removeRevoked(core, orgId);
  return applied;
}

// ---- upkeep -----------------------------------------------------------------------

/**
 * Remove revoked accounts at the provider, then forget them: a revoked row is
 * deleted once the provider confirmed (its receipts keep the connection id).
 * A provider that does not answer is retried by the next run.
 */
export async function removeRevoked(core: Core, orgId?: string, limit = 50): Promise<number> {
  const cols = "id, org_id, toolkit, provider, provider_account_id";
  const { results } = orgId
    ? await core.db.prepare(`SELECT ${cols} FROM connections WHERE status = 'revoked' AND removed_at IS NULL AND org_id = ? LIMIT ?`).bind(orgId, limit).all<{ id: string; org_id: string; toolkit: string; provider: string; provider_account_id: string }>()
    : await core.db.prepare(`SELECT ${cols} FROM connections WHERE status = 'revoked' AND removed_at IS NULL LIMIT ?`).bind(limit).all<{ id: string; org_id: string; toolkit: string; provider: string; provider_account_id: string }>();
  let removed = 0;
  for (const r of results) {
    try {
      if (isDirectConnection(r)) {
        // Never linked: nothing exists at the platform. Otherwise the connector uninstalls or revokes it.
        if (!r.provider_account_id.startsWith("pending:")) {
          const connector = connectorFor(core.direct, r.toolkit);
          const c = await getConnection(core.db, r.org_id, r.id);
          if (!connector || !core.direct || !c) continue;
          await connector.remove(await linkOf(core.direct, c));
        }
      } else {
        if (!core.provider) continue;
        await core.provider.remove(r.provider_account_id);
      }
      await core.db.batch([
        core.db.prepare("DELETE FROM slack_channels WHERE connection_id = ?").bind(r.id),
        core.db.prepare("DELETE FROM grants WHERE connection_id = ?").bind(r.id),
        core.db.prepare("DELETE FROM connections WHERE id = ?").bind(r.id),
      ]);
      removed++;
    } catch (err) {
      log.warn("provider removal failed; retried later", { connection: r.id, ...errorFields(err) });
    }
  }
  return removed;
}

/** Pending connections nobody finished become revoked, and so are removed at the provider. */
export async function expirePending(core: Core): Promise<number> {
  const now = core.now();
  const r = await revokeStatement(core.db, "status = 'pending' AND created_at < ?", now, now - PENDING_TTL_MS).run();
  return r.meta.changes ?? 0;
}

export const LIFECYCLE_RETENTION_MS = 90 * 24 * 3600 * 1000;

export async function pruneLifecycle(core: Core): Promise<void> {
  await core.db.prepare("DELETE FROM lifecycle_events WHERE received_at < ?").bind(core.now() - LIFECYCLE_RETENTION_MS).run();
}
