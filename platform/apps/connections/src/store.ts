import {
  CONNECTIONS_CATALOG, CONNECTIONS_EVENT_TYPES,
  isDirectToolkit, mayUse, type ConnectionPrincipal,
  SLACK_CHANNEL_CAP,
  SLACK_TOOLKIT,
  connectionsUrn,
  granteeKey,
  parseGranteeKey,
  type ConnectionOwner,
  type ConnectionStatus,
  type Grantee,
  type SlackChannelsChanged,
  type UsableConnection,
} from "@admetos/contracts";
import { outboundTraceparent } from "@admetos/sdk/trace";

/** A connection as the service holds it. */
export interface Connection extends UsableConnection {
  id: string;
  orgId: string;
  toolkit: string;
  provider: string;
  providerAccountId: string;
  providerUserId: string;
  createdBy: string | null;
  createdAt: number;
  updatedAt: number;
  /** Direct connectors (ADR 0045): where webhooks come from, what the person sees, and the sealed credential. */
  externalScope: string | null;
  label: string | null;
  sealedCredential: string | null;
}

interface Row {
  id: string;
  org_id: string;
  owner_kind: "person" | "org";
  owner_id: string | null;
  toolkit: string;
  provider: string;
  provider_account_id: string;
  provider_user_id: string;
  status: ConnectionStatus;
  created_by: string | null;
  created_at: number;
  updated_at: number;
  external_scope: string | null;
  label: string | null;
  sealed_credential: string | null;
}

const INSERT_COLUMNS = "id, org_id, owner_kind, owner_id, toolkit, provider, provider_account_id, provider_user_id, status, created_by, created_at, updated_at";
const COLUMNS = `${INSERT_COLUMNS}, external_scope, label, sealed_credential`;
const SELECTED_COLUMNS = COLUMNS.split(", ").map(name => "c." + name).join(", ");

/** Ids: a prefix and 26 lowercase base32 characters from the CSPRNG. */
export function newId(prefix: "con" | "rcp" | "evt"): string {
  const alphabet = "0123456789abcdefghijklmnopqrstuv";
  const bytes = crypto.getRandomValues(new Uint8Array(26));
  let s = "";
  for (const b of bytes) s += alphabet[b & 31];
  return `${prefix}_${s}`;
}

/** The provider user a connection belongs to. The org is part of it, so an account never crosses workspaces. */
export function providerUserId(orgId: string, owner: ConnectionOwner): string {
  return owner.kind === "person" ? `adm:${orgId}:${owner.id}` : `adm:${orgId}:org`;
}

async function withGrants(db: D1Database, rows: Row[]): Promise<Connection[]> {
  if (!rows.length) return [];
  const grants = new Map<string, Grantee[]>();
  // Avoid a parameter per connection in management views. All identifiers
  // came from the database. A page of ids stays well inside D1's value cap.
  for (let i = 0; i < rows.length; i += 1_000) {
    const ids = rows.slice(i, i + 1_000).map(r => r.id);
    const { results } = await db
      .prepare(`SELECT connection_id, grantee FROM grants
        WHERE connection_id IN (SELECT value FROM json_each(?)) ORDER BY created_at, grantee`)
      .bind(JSON.stringify(ids))
      .all<{ connection_id: string; grantee: string }>();
    for (const g of results) {
      const parsed = parseGranteeKey(g.grantee);
      if (!parsed) continue;
      const group = grants.get(g.connection_id);
      if (group) group.push(parsed);
      else grants.set(g.connection_id, [parsed]);
    }
  }
  return rows.map(r => connection(r, grants.get(r.id) ?? []));
}

function connection(r: Row, grants: Grantee[]): Connection {
  return {
    id: r.id,
    orgId: r.org_id,
    owner: r.owner_kind === "person" ? { kind: "person", id: r.owner_id! } : { kind: "org" },
    toolkit: r.toolkit,
    provider: r.provider,
    providerAccountId: r.provider_account_id,
    providerUserId: r.provider_user_id,
    status: r.status,
    grants,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    externalScope: r.external_scope,
    label: r.label,
    sealedCredential: r.sealed_credential,
  };
}

// Project only eligible ids and their ordering keys. A personal link stays
// private to its owner, an agent needs its own grant, and an app needs
// both its grant and the owner's delegation for a personal link. Keep in
// sync with mayUse() and usable(). All values are bound parameters.
function candidates(orgId: string, p: ConnectionPrincipal) {
  const key = granteeKey(p);
  if (!parseGranteeKey(key)) throw Error("Invalid connection principal");
  const cols = "c.id, c.toolkit, c.provider, c.owner_kind, c.owner_id, c.created_at";
  const active = "c.status = 'active'";
  const owner = p.kind === "person" ? `
    SELECT ${cols}, NULL AS basis FROM connections c
    WHERE c.org_id = ? AND c.owner_kind = 'person' AND c.owner_id = ? AND ${active}
    UNION ALL` : "";
  const grant = p.kind === "person" ? "g.grantee IN (?, 'members') AND c.owner_kind = 'org'"
    : p.kind === "app" ? "g.grantee = ? AND (c.owner_kind = 'org' OR c.owner_id = ?)" : "g.grantee = ?";
  const sql = `${owner}
    SELECT ${cols}, g.grantee AS basis FROM grants g
      JOIN connections c ON c.id = g.connection_id AND c.org_id = g.org_id
    WHERE g.org_id = ? AND ${grant} AND ${active}`;
  const self = p.kind === "person" ? p.id : p.kind === "app" && p.actor?.kind === "person" ? p.actor.id : null;
  const args = [...(p.kind === "person" ? [orgId, p.id] : []), orgId, key, ...(p.kind === "app" ? [self] : [])];
  return { sql, args, self };
}

const linkedTools = JSON.stringify(CONNECTIONS_CATALOG.filter(k => k.kind === "connect").map(k => k.slug));

/** One snapshot, one row per known toolkit plus the instant setting. No
 * provider accounts, credentials, labels or lists of grantees leave D1. */
export async function availableToolkits(db: D1Database, orgId: string, p: ConnectionPrincipal) {
  const { sql, args } = candidates(orgId, p);
  const { results } = await db.prepare(`
    SELECT toolkit, MAX(provider = toolkit) AS direct FROM (${sql})
      WHERE toolkit IN (SELECT value FROM json_each(?)) GROUP BY toolkit
    UNION ALL SELECT NULL, instant_enabled FROM org_settings WHERE org_id = ?`)
    .bind(...args, linkedTools, orgId).all<{ toolkit: string | null; direct: number }>();
  const links = new Map<string, boolean>();
  let instant = false;
  for (const row of results) {
    if (row.toolkit === null) instant = row.direct === 1;
    else links.set(row.toolkit, row.direct === 1 && isDirectToolkit(row.toolkit));
  }
  return { links, instant };
}

/** For execution only. Read a single authorized link including just the
 * basis for this actor's use. Never return this projection as the full set
 * of grants in an administration view. Prefer direct, then self, workspace,
 * other grant. Oldest first with an id tie-break, as in usable(). */
export async function preferredConnection(
  db: D1Database, orgId: string, toolkit: string, p: ConnectionPrincipal,
): Promise<Connection | undefined> {
  const { sql, args, self } = candidates(orgId, p);
  const row = await db.prepare(`
    SELECT ${SELECTED_COLUMNS}, choice.basis FROM connections c JOIN (
      SELECT id, basis FROM (${sql}) WHERE toolkit = ?
      ORDER BY CASE WHEN provider = ? THEN 0 ELSE 1 END,
        CASE WHEN owner_kind = 'person' AND owner_id = ? THEN 0 WHEN owner_kind = 'org' THEN 1 ELSE 2 END,
        created_at, id, basis LIMIT 1
    ) choice ON choice.id = c.id
    WHERE c.org_id = ? AND c.status = 'active'`)
    .bind(...args, toolkit, isDirectToolkit(toolkit) ? toolkit : null, self, orgId)
    .first<Row & { basis: string | null }>();
  if (!row) return;
  const basis = row.basis ? parseGranteeKey(row.basis) : undefined;
  const selected = connection(row, basis ? [basis] : []);
  return mayUse(selected, p) ? selected : undefined;
}

export async function insertConnection(
  db: D1Database,
  c: { id: string; orgId: string; owner: ConnectionOwner; toolkit: string; provider: string; providerAccountId: string; providerUserId: string; createdBy: string },
  now: number,
): Promise<void> {
  await db
    .prepare(`INSERT INTO connections (${INSERT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`)
    .bind(c.id, c.orgId, c.owner.kind, c.owner.kind === "person" ? c.owner.id : null, c.toolkit, c.provider, c.providerAccountId, c.providerUserId, c.createdBy, now, now)
    .run();
}

export async function getConnection(db: D1Database, orgId: string, id: string): Promise<Connection | undefined> {
  const row = await db.prepare(`SELECT ${COLUMNS} FROM connections WHERE org_id = ? AND id = ?`).bind(orgId, id).first<Row>();
  return row ? (await withGrants(db, [row]))[0] : undefined;
}

/** Every connection in an org that is not revoked, oldest first. */
export async function listConnections(db: D1Database, orgId: string, toolkit?: string): Promise<Connection[]> {
  const { results } = toolkit
    ? await db.prepare(`SELECT ${COLUMNS} FROM connections WHERE org_id = ? AND toolkit = ? AND status != 'revoked' ORDER BY created_at, id`).bind(orgId, toolkit).all<Row>()
    : await db.prepare(`SELECT ${COLUMNS} FROM connections WHERE org_id = ? AND status != 'revoked' ORDER BY created_at, id`).bind(orgId).all<Row>();
  return withGrants(db, results);
}

export function setStatusStatement(db: D1Database, id: string, status: ConnectionStatus, now: number): D1PreparedStatement {
  return db.prepare("UPDATE connections SET status = ?, updated_at = ? WHERE id = ? AND status != 'revoked'").bind(status, now, id);
}

export function putGrantStatement(db: D1Database, c: Connection, g: Grantee, by: string, now: number): D1PreparedStatement {
  return db
    .prepare("INSERT INTO grants (connection_id, org_id, grantee, created_by, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (connection_id, grantee) DO NOTHING")
    .bind(c.id, c.orgId, granteeKey(g), by, now);
}

export function deleteGrantStatement(db: D1Database, c: Connection, g: Grantee): D1PreparedStatement {
  return db.prepare("DELETE FROM grants WHERE connection_id = ? AND grantee = ?").bind(c.id, granteeKey(g));
}

export async function instantEnabled(db: D1Database, orgId: string): Promise<boolean> {
  const row = await db.prepare("SELECT instant_enabled FROM org_settings WHERE org_id = ?").bind(orgId).first<{ instant_enabled: number }>();
  return row?.instant_enabled === 1;
}

export function setInstantStatement(db: D1Database, orgId: string, enabled: boolean, by: string | null, now: number): D1PreparedStatement {
  return db
    .prepare(
      "INSERT INTO org_settings (org_id, instant_enabled, updated_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (org_id) DO UPDATE SET instant_enabled = excluded.instant_enabled, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
    )
    .bind(orgId, enabled ? 1 : 0, by, now);
}

/** Statements that revoke connections locally; the provider removal is retried by the cron until it lands. */
export function revokeStatement(db: D1Database, where: string, ...binds: unknown[]): D1PreparedStatement {
  return db.prepare(`UPDATE connections SET status = 'revoked', updated_at = ? WHERE status != 'revoked' AND ${where}`).bind(...binds);
}

/** Delete the Slack channel choices (ADR 0069) of the links a revoke is about to end: in the revoke's own batch, before it. */
export function forgetChoicesStatement(db: D1Database, where: string, ...binds: unknown[]): D1PreparedStatement {
  return db.prepare(`DELETE FROM slack_channels WHERE connection_id IN (SELECT id FROM connections WHERE status != 'revoked' AND ${where})`).bind(...binds);
}

export interface Receipt {
  id: string;
  orgId: string;
  app: string;
  principal: { kind: "person" | "agent" | "app"; id: string };
  actor?: string;
  tool: string;
  toolkit: string;
  source?: "connection" | "instant";
  connectionId?: string;
  argumentsHash: string;
  outcome: string;
  traceId?: string;
  holdId?: string;
  creditsMicros?: number;
  createdAt: number;
}

export function receiptStatement(db: D1Database, r: Receipt): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO calls (id, org_id, app, principal_kind, principal_id, actor, tool, toolkit, source, connection_id, arguments_hash, outcome, trace_id, hold_id, credits_micros, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      r.id,
      r.orgId,
      r.app,
      r.principal.kind,
      r.principal.id,
      r.actor ?? null,
      r.tool,
      r.toolkit,
      r.source ?? null,
      r.connectionId ?? null,
      r.argumentsHash,
      r.outcome,
      r.traceId ?? null,
      r.holdId ?? null,
      r.creditsMicros ?? null,
      r.createdAt,
    );
}

/** Pending connections older than this are failed and removed at the provider. */
export const PENDING_TTL_MS = 60 * 60 * 1000;

// ---- a person's Slack link as knowledge (ADR 0069) ------------------------------------------

/** The chosen channels of a link, oldest choice first, which of them its owner can read, and the link's revision. */
export async function slackChoiceOf(db: D1Database, id: string): Promise<{ selected: string[]; readable: string[]; revision: number }> {
  const row = await db.prepare("SELECT choice_revision FROM connections WHERE id = ?").bind(id).first<{ choice_revision: number }>();
  const { results } = await db
    .prepare("SELECT channel_id, readable FROM slack_channels WHERE connection_id = ? ORDER BY chosen_at, channel_id LIMIT ?")
    .bind(id, SLACK_CHANNEL_CAP)
    .all<{ channel_id: string; readable: number }>();
  return { selected: results.map((r) => r.channel_id), readable: results.filter((r) => r.readable === 1).map((r) => r.channel_id), revision: row?.choice_revision ?? 0 };
}

/** The links whose knowledge state `channels_changed` carries: a person's own Slack link, until it is revoked. */
const KNOWLEDGE_LINK = `toolkit = '${SLACK_TOOLKIT}' AND owner_kind = 'person' AND status != 'revoked'`;

/**
 * Move every person's Slack link matching `where` (a boolean SQL expression
 * over the row) to its next revision and mark `writer` as the batch that did,
 * so the statements after it in the batch that must land only with it are
 * guarded on `choice_writer = writer`. Only links still a person's Slack link
 * that is not revoked move.
 */
export function slackBumpWhereStatement(db: D1Database, writer: string, now: number, where: { sql: string; binds: unknown[] }): D1PreparedStatement {
  return db
    .prepare(`UPDATE connections SET choice_revision = choice_revision + 1, choice_writer = ?, updated_at = ? WHERE ${KNOWLEDGE_LINK} AND (${where.sql})`)
    .bind(writer, now, ...where.binds);
}

/** `slackBumpWhereStatement` for one link, only while `when` holds. */
export function slackBumpStatement(db: D1Database, id: string, writer: string, now: number, when: { sql: string; binds: unknown[] } = { sql: "1", binds: [] }): D1PreparedStatement {
  return slackBumpWhereStatement(db, writer, now, { sql: `id = ? AND (${when.sql})`, binds: [id, ...when.binds] });
}

/** A statement's guard: it lands only for the batch that `writer` marked on the connection. */
export function writerGuard(id: string, writer: string): { sql: string; binds: unknown[] } {
  return { sql: "EXISTS (SELECT 1 FROM connections WHERE id = ? AND choice_writer = ?)", binds: [id, writer] };
}

/**
 * `channels_changed` for each link whose revision `writer` moved in the same
 * batch (only `id`, when given): its whole knowledge state as it stands when
 * the statement runs, read by SQL from the rows the batch just wrote, so the
 * event can never disagree with the revision it names. Ids only: the choice,
 * what is readable, the products granted and the status. Nothing is written
 * for a link the batch did not move. The event id is the writer's and the
 * link's, so each link gets exactly one.
 */
export function slackStateEventStatement(db: D1Database, id: string | undefined, writer: string, reason: SlackChannelsChanged["reason"], actor: { type: "user" | "system"; id: string }, now: number): D1PreparedStatement {
  const channels = (readable: boolean) =>
    `json((SELECT json_group_array(channel_id) FROM (SELECT channel_id FROM slack_channels WHERE connection_id = c.id${readable ? " AND readable = 1" : ""} ORDER BY chosen_at, channel_id)))`;
  const apps = "json((SELECT json_group_array(substr(grantee, 5)) FROM (SELECT grantee FROM grants WHERE connection_id = c.id AND substr(grantee, 1, 4) = 'app:' ORDER BY created_at, grantee)))";
  const data = `json_object('toolkit', c.toolkit, 'owner', json_object('kind', 'person', 'id', c.owner_id), 'revision', c.choice_revision, 'selected', ${channels(false)}, 'readable', ${channels(true)}, 'apps', ${apps}, 'status', c.status, 'reason', ?)`;
  return db
    .prepare(
      `INSERT INTO outbox (id, org_id, type, subject, data, actor_type, actor_id, traceparent, created_at)
       SELECT ? || '.' || c.id, c.org_id, ?, ? || c.id, ${data}, ?, ?, ?, ? FROM connections c WHERE c.choice_writer = ? AND ${KNOWLEDGE_LINK.replace(/(toolkit|owner_kind|status) /g, "c.$1 ")} AND (? IS NULL OR c.id = ?)
       ORDER BY c.created_at, c.id ON CONFLICT (id) DO NOTHING`,
    )
    .bind(writer, CONNECTIONS_EVENT_TYPES.channelsChanged, connectionsUrn("connection", ""), reason, actor.type, actor.id, outboundTraceparent() ?? null, now, writer, id ?? null, id ?? null);
}
