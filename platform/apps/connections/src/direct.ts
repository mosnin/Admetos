import {
  CONNECTIONS_EVENT_TYPES,
  connectionsUrn,
  developerEventData,
  isDirectToolkit,
  type ConnectionOwner,
  type DirectConnector,
  type DirectCredential,
  type DirectLink,
  type DirectToolkit,
  type LinkRefusal,
} from "@admetos/contracts";
import { createLogger, errorFields } from "@admetos/sdk/trace";
import { pkceChallenge, randomToken, sha256Hex, timingSafeEqual, type Sealer } from "./crypto.js";
import { eventStatement } from "./outbox.js";
import { getConnection, newId, providerUserId, revokeStatement, type Connection } from "./store.js";
import type { Normalized } from "./webhooks.js";

const log = createLogger("connections");

/** How long a person has to finish installing or authorizing. */
export const LINK_TTL_MS = 15 * 60 * 1000;

/**
 * The direct connectors the composition root configured, and what they need:
 * a sealer for credentials at rest (Vercel, Cloudflare). A toolkit whose
 * connector is not configured falls back to the provider adapter, so a
 * deployment that has not registered its GitHub App keeps working through
 * Composio (ADR 0045, migration).
 */
export interface DirectDeps {
  connectors: Partial<Record<DirectToolkit, DirectConnector>>;
  sealer: Sealer | null;
}

export function connectorFor(direct: DirectDeps | undefined, toolkit: string): DirectConnector | undefined {
  return direct && isDirectToolkit(toolkit) ? direct.connectors[toolkit] : undefined;
}

/** Whether a stored connection runs through a direct connector: its provider is the toolkit's own name. */
export function isDirectConnection(c: Pick<Connection, "provider" | "toolkit">): boolean {
  return isDirectToolkit(c.toolkit) && c.provider === c.toolkit;
}

export async function linkOf(direct: DirectDeps, c: Connection): Promise<DirectLink> {
  const externalId = c.providerAccountId.slice(c.providerAccountId.indexOf(":") + 1);
  let credential: DirectCredential | undefined;
  if (c.sealedCredential) {
    if (!direct.sealer) throw new Error("a sealed credential needs CONNECTIONS_SEAL_KEY");
    credential = JSON.parse(await direct.sealer.open(c.sealedCredential, c.id)) as DirectCredential;
  }
  return { externalId, ...(c.externalScope ? { scope: c.externalScope } : {}), ...(credential ? { credential } : {}) };
}

async function sealedFor(direct: DirectDeps, connectionId: string, credential: DirectCredential | undefined): Promise<string | null> {
  if (!credential) return null;
  if (!direct.sealer) throw new Error("a credential needs CONNECTIONS_SEAL_KEY");
  return direct.sealer.seal(JSON.stringify(credential), connectionId);
}

/** Store a renewed credential, sealed again. A lost write only means the next call renews once more. */
export async function storeRenewed(db: D1Database, direct: DirectDeps, c: Connection, credential: DirectCredential, now: number): Promise<void> {
  await db.prepare("UPDATE connections SET sealed_credential = ?, updated_at = ? WHERE id = ? AND status = 'active'").bind(await sealedFor(direct, c.id, credential), now, c.id).run();
}

// ---- linking ---------------------------------------------------------------------------

/**
 * What a connector keeps between link steps can hold a credential (Vercel's
 * installation token, before the installer is proved), so it is sealed at
 * rest like one, bound to the connection and to its purpose.
 */
const SEALED_CANDIDATE = "sealed:";

async function sealCandidate(direct: DirectDeps, connectionId: string, candidate: string): Promise<string> {
  if (!direct.sealer) return candidate;
  return SEALED_CANDIDATE + (await direct.sealer.seal(candidate, `${connectionId}/candidate`));
}

async function openCandidate(direct: DirectDeps, connectionId: string, stored: string): Promise<string> {
  if (!stored.startsWith(SEALED_CANDIDATE)) return stored;
  if (!direct.sealer) throw new Error("a sealed candidate needs CONNECTIONS_SEAL_KEY");
  return direct.sealer.open(stored.slice(SEALED_CANDIDATE.length), `${connectionId}/candidate`);
}

export interface DirectStart {
  connectionId: string;
  redirectUrl: string;
  /** Kept by Accounts in an HttpOnly cookie on the person's browser; the service keeps only its hash. */
  state: string;
}

export async function startDirect(
  db: D1Database,
  connector: DirectConnector,
  input: { orgId: string; owner: ConnectionOwner; createdBy: string; redirectUri: string },
  now: number,
): Promise<DirectStart> {
  const id = newId("con");
  const state = randomToken();
  const verifier = randomToken(48);
  const challenge = await pkceChallenge(verifier);
  await db.batch([
    db
      .prepare(
        "INSERT INTO connections (id, org_id, owner_kind, owner_id, toolkit, provider, provider_account_id, provider_user_id, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)",
      )
      .bind(id, input.orgId, input.owner.kind, input.owner.kind === "person" ? input.owner.id : null, connector.toolkit, connector.toolkit, `pending:${id}`, providerUserId(input.orgId, input.owner), input.createdBy, now, now),
    db.prepare("INSERT INTO link_states (connection_id, org_id, state_hash, code_verifier, created_by, expires_at) VALUES (?, ?, ?, ?, ?, ?)").bind(id, input.orgId, await sha256Hex(state), verifier, input.createdBy, now + LINK_TTL_MS),
  ]);
  return { connectionId: id, redirectUrl: connector.begin({ state, codeChallenge: challenge, redirectUri: input.redirectUri }), state };
}

export type LinkAnswer = { kind: "next"; url: string } | { kind: "linked" } | { kind: "refused"; reason: LinkRefusal | "expired" | "already_connected" };

/**
 * One return from the provider. Only the person who started the link, with
 * the state their browser holds, can move it on; whatever the provider sent
 * is proved by the connector before the connection becomes active.
 */
export async function linkDirect(
  db: D1Database,
  direct: DirectDeps,
  input: { orgId: string; viewerId: string; connectionId: string; state: string; params: Record<string, string>; redirectUri: string },
  now: number,
): Promise<LinkAnswer> {
  const c = await getConnection(db, input.orgId, input.connectionId);
  const row = await db
    .prepare("SELECT state_hash, code_verifier, candidate, created_by, expires_at FROM link_states WHERE connection_id = ? AND org_id = ?")
    .bind(input.connectionId, input.orgId)
    .first<{ state_hash: string; code_verifier: string; candidate: string | null; created_by: string; expires_at: number }>();
  const connector = c ? connectorFor(direct, c.toolkit) : undefined;
  if (!c || !row || !connector || c.status !== "pending" || !isDirectConnection(c)) return { kind: "refused", reason: "invalid_request" };
  if (row.created_by !== input.viewerId || !timingSafeEqual(row.state_hash, await sha256Hex(input.state))) return { kind: "refused", reason: "mismatch" };
  // A state the provider echoes back must be the one this browser holds.
  if (input.params.state !== undefined && input.params.state !== input.state) return { kind: "refused", reason: "mismatch" };
  const fail = async (reason: LinkAnswer & { kind: "refused" }) => {
    await db.batch([db.prepare("DELETE FROM link_states WHERE connection_id = ?").bind(c.id), db.prepare("UPDATE connections SET status = 'failed', updated_at = ? WHERE id = ? AND status = 'pending'").bind(now, c.id)]);
    return reason;
  };
  if (row.expires_at < now) return fail({ kind: "refused", reason: "expired" });

  let step;
  try {
    const candidate = row.candidate ? await openCandidate(direct, c.id, row.candidate) : undefined;
    step = await connector.complete({
      params: input.params,
      redirectUri: input.redirectUri,
      state: input.state,
      codeVerifier: row.code_verifier,
      codeChallenge: await pkceChallenge(row.code_verifier),
      ...(candidate !== undefined ? { candidate } : {}),
    });
  } catch (err) {
    log.warn("a link step failed", { connection: c.id, toolkit: c.toolkit, ...errorFields(err) });
    return fail({ kind: "refused", reason: "provider_error" });
  }
  if (step.kind === "continue") {
    await db.prepare("UPDATE link_states SET candidate = ? WHERE connection_id = ?").bind(await sealCandidate(direct, c.id, step.candidate), c.id).run();
    return { kind: "next", url: step.url };
  }
  if (step.kind === "refused") return fail({ kind: "refused", reason: step.reason });

  const accountId = `${c.toolkit}:${step.externalId}`;
  const taken = await db.prepare("SELECT id FROM connections WHERE provider_account_id = ? AND id != ?").bind(accountId, c.id).first<{ id: string }>();
  if (taken) return fail({ kind: "refused", reason: "already_connected" });
  await db.batch([
    db
      .prepare("UPDATE connections SET provider_account_id = ?, external_scope = ?, label = ?, sealed_credential = ?, status = 'active', updated_at = ? WHERE id = ? AND status = 'pending'")
      .bind(accountId, step.scope ?? null, step.label.slice(0, 80), await sealedFor(direct, c.id, step.credential), now, c.id),
    db.prepare("DELETE FROM link_states WHERE connection_id = ?").bind(c.id),
    eventStatement(db, { orgId: c.orgId, type: CONNECTIONS_EVENT_TYPES.connected, subject: connectionsUrn("connection", c.id), data: { toolkit: c.toolkit, owner: c.owner }, actor: { type: "user", id: input.viewerId } }, now),
  ]);
  log.info("connected directly", { connection: c.id, orgId: c.orgId, toolkit: c.toolkit });
  return { kind: "linked" };
}

export async function pruneLinkStates(db: D1Database, now: number): Promise<void> {
  await db.prepare("DELETE FROM link_states WHERE expires_at < ?").bind(now).run();
}

// ---- webhooks (ADR 0046) ------------------------------------------------------------------

export const DELIVERY_RETENTION_MS = 30 * 24 * 3600 * 1000;

/** A deterministic event id per delivery and connection: written twice, kept once. */
async function deliveryEventId(provider: string, deliveryId: string, connectionId: string): Promise<string> {
  return `evt_${(await sha256Hex(`${provider}\u0000${deliveryId}\u0000${connectionId}`)).slice(0, 26)}`;
}

/**
 * Publish a normalized delivery to the org of every connection it belongs
 * to, once. Only org-owned connections publish: a person's connection is
 * theirs, and the bus has no audience narrower than the org. An uninstall
 * revokes the connection, as a disconnect would.
 */
export async function receiveDelivery(db: D1Database, provider: DirectToolkit, n: Normalized, connections: Connection[], now: number): Promise<{ published: number; duplicate: boolean }> {
  const seen = await db.prepare("SELECT 1 AS x FROM provider_deliveries WHERE provider = ? AND delivery_id = ?").bind(provider, n.deliveryId).first();
  if (seen) return { published: 0, duplicate: true };
  const stmts: D1PreparedStatement[] = [db.prepare("INSERT INTO provider_deliveries (provider, delivery_id, received_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING").bind(provider, n.deliveryId, now)];
  let published = 0;
  for (const c of connections) {
    if (n.kind === "uninstalled") {
      stmts.push(revokeStatement(db, "id = ?", now, c.id));
      stmts.push(
        eventStatement(
          db,
          { orgId: c.orgId, type: CONNECTIONS_EVENT_TYPES.disconnected, subject: connectionsUrn("connection", c.id), data: { toolkit: c.toolkit, owner: c.owner, reason: "provider_uninstalled" }, actor: { type: "system", id: provider } },
          now,
          await deliveryEventId(provider, n.deliveryId, c.id),
        ),
      );
      continue;
    }
    if (n.kind !== "event" || c.owner.kind !== "org" || c.status !== "active") continue;
    const data = developerEventData(n.type, { ...n.data, connection: connectionsUrn("connection", c.id) });
    if (!data) {
      log.warn("a normalized delivery did not hold to its schema", { provider, type: n.type, connection: c.id });
      continue;
    }
    stmts.push(eventStatement(db, { orgId: c.orgId, type: n.type, subject: n.subject, data, actor: { type: "system", id: provider } }, now, await deliveryEventId(provider, n.deliveryId, c.id)));
    published++;
  }
  await db.batch(stmts);
  return { published, duplicate: false };
}

export async function pruneDeliveries(db: D1Database, now: number): Promise<void> {
  await db.prepare("DELETE FROM provider_deliveries WHERE received_at < ?").bind(now - DELIVERY_RETENTION_MS).run();
}
