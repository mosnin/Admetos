import {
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
} from "@admetos/contracts";
import { createLogger, currentTrace, errorFields } from "@admetos/sdk/trace";
import {
  PENDING_TTL_MS,
  deleteGrant,
  getConnection,
  insertConnection,
  instantEnabled,
  listConnections,
  newId,
  providerUserId,
  putGrant,
  receiptStatement,
  revokeStatement,
  setInstantStatement,
  setStatus,
  type Connection,
} from "./store.js";
import { eventStatement, type PendingEvent } from "./outbox.js";
import type { Wallet } from "./wallet.js";

const log = createLogger("connections");

export interface Core {
  db: D1Database;
  /** Null when no provider is configured: connecting and calling answer `provider_unavailable`. */
  provider: ConnectionsProvider | null;
  /** Null when billing is not configured: Instant answers `wallet_unavailable`. */
  wallet: Wallet | null;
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
export async function executeTool(core: Core, ctx: CallContext, req: { tool: string; arguments: Record<string, unknown>; connection?: string }): Promise<ExecuteResult> {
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

  const finish = async (result: { ok: true; data: unknown } | { ok: false; code: ExecuteErrorCode; message: string }): Promise<ExecuteResult> => {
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
      ...(result.ok ? { data: result.data } : { error: { code: result.code, message: result.message } }),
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
            : fail("provider_error", "the tool failed");

  if (!toolkit || (ctx.catalogOnly && !declared)) return fail("unknown_tool", `no tool ${name} in the catalog`);
  if (!core.provider) return fail("provider_unavailable", "no provider is configured");
  const slug = providerToolSlug(name);

  if (toolkit.kind === "connect") {
    let chosen: Connection | undefined;
    if (req.connection) {
      const c = await getConnection(db, ctx.orgId, req.connection);
      if (!c || c.toolkit !== toolkit.slug) return fail("not_connected", "no such connection for this toolkit");
      if (!mayUse(c, ctx.principal)) return fail("not_permitted", "this connection is not granted to the caller");
      chosen = c;
    } else {
      chosen = usable(await listConnections(db, ctx.orgId, toolkit.slug), ctx.principal)[0];
      if (!chosen) return fail("not_connected", `${toolkit.name} is not connected for the caller`);
    }
    source = "connection";
    connectionId = chosen.id;
    const r = await core.provider.execute({ tool: slug, arguments: req.arguments, userId: chosen.providerUserId, account: { kind: "connected", id: chosen.providerAccountId } });
    return r.ok ? finish({ ok: true, data: r.data ?? null }) : providerError(r.error ?? "provider_error");
  }

  // Instant: only declared tools, which carry the trusted bound a hold needs.
  const bound = declared?.tool.maxCredits;
  if (!bound) return fail("unknown_tool", `no Instant tool ${name} in the catalog`);
  if (!(await instantEnabled(db, ctx.orgId))) return fail("instant_off", "Instant tools are off for this workspace");
  if (!core.wallet) return fail("wallet_unavailable", "the wallet is not reachable");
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
}

function view(c: Connection): ConnectionView {
  return { id: c.id, toolkit: c.toolkit, owner: c.owner, status: c.status, grants: [...c.grants], createdAt: c.createdAt };
}

/** A person manages their own connections; an admin also manages the org's and may revoke anyone's. */
function manages(c: Connection, v: Viewer): boolean {
  return v.admin || (c.owner.kind === "person" && c.owner.id === v.id);
}

/** Bring pending connections up to date with the provider; a few at a time so a page load stays quick. */
async function refreshPending(core: Core, connections: Connection[]): Promise<void> {
  if (!core.provider) return;
  const now = core.now();
  for (const c of connections.filter((x) => x.status === "pending").slice(0, 5)) {
    try {
      const a = await core.provider.account(c.providerAccountId);
      const status = !a ? "failed" : a.status;
      if (status !== "pending") {
        await setStatus(core.db, c.id, status, now);
        c.status = status;
        if (status === "active") await emit(core, { orgId: c.orgId, type: CONNECTIONS_EVENT_TYPES.connected, subject: connectionsUrn("connection", c.id), data: { toolkit: c.toolkit, owner: c.owner }, actor: { type: "system", id: "connections" } });
      }
    } catch (err) {
      log.warn("refreshing a pending connection failed", { connection: c.id, ...errorFields(err) });
    }
  }
}

async function emit(core: Core, e: PendingEvent): Promise<void> {
  await eventStatement(core.db, e, core.now()).run();
}

export async function manageState(core: Core, orgId: string, v: Viewer): Promise<{ instantEnabled: boolean; connections: ConnectionView[] }> {
  const all = await listConnections(core.db, orgId);
  const visible = all.filter((c) => c.owner.kind === "org" || manages(c, v));
  await refreshPending(core, visible);
  return { instantEnabled: await instantEnabled(core.db, orgId), connections: visible.filter((c) => c.status !== "failed" || manages(c, v)).map(view) };
}

export async function connect(core: Core, orgId: string, v: Viewer, req: { toolkit: string; owner: "person" | "org"; callbackUrl: string }): Promise<{ connection: ConnectionView; redirectUrl: string }> {
  const toolkit = catalogToolkit(req.toolkit);
  if (!toolkit || toolkit.kind !== "connect") throw new Refused(400, "unknown_toolkit", "no such toolkit to connect");
  if (req.owner === "org" && !v.admin) throw new Refused(403, "forbidden", "only an owner or admin connects for the workspace");
  if (!core.provider) throw new Refused(503, "provider_unavailable", "no provider is configured");
  const owner: ConnectionOwner = req.owner === "org" ? { kind: "org" } : { kind: "person", id: v.id };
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
  await putGrant(core.db, c, g, v.id, core.now());
  return view((await getConnection(core.db, orgId, id))!);
}

export async function ungrant(core: Core, orgId: string, v: Viewer, id: string, g: Grantee): Promise<ConnectionView> {
  const c = await getConnection(core.db, orgId, id);
  if (!c) throw new Refused(404, "not_found", "no such connection");
  if (!manages(c, v)) throw new Refused(403, "forbidden", "only its owner or an admin revokes a grant");
  await deleteGrant(core.db, c, g);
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
      case "app":
        stmts.push(db.prepare("DELETE FROM grants WHERE org_id = ? AND grantee = ?").bind(orgId, granteeKey({ kind: "app", id: effect.appId })));
        break;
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
  if (!core.provider) return 0;
  const { results } = orgId
    ? await core.db.prepare("SELECT id, provider_account_id FROM connections WHERE status = 'revoked' AND removed_at IS NULL AND org_id = ? LIMIT ?").bind(orgId, limit).all<{ id: string; provider_account_id: string }>()
    : await core.db.prepare("SELECT id, provider_account_id FROM connections WHERE status = 'revoked' AND removed_at IS NULL LIMIT ?").bind(limit).all<{ id: string; provider_account_id: string }>();
  let removed = 0;
  for (const r of results) {
    try {
      await core.provider.remove(r.provider_account_id);
      await core.db.batch([core.db.prepare("DELETE FROM grants WHERE connection_id = ?").bind(r.id), core.db.prepare("DELETE FROM connections WHERE id = ?").bind(r.id)]);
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
