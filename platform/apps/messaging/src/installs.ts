import { open, seal } from "./seal.js";
import { sha256 } from "./store.js";

/**
 * Lines installed for one workspace (ADR 0063): a provider's app added to a
 * workspace's own account (a Slack workspace), with the credential to speak
 * there sealed at rest. The service routes a message that arrives on such a
 * line to that workspace only. An admin starts an install from Accounts; the
 * provider sends them back to `/v1/installs/<provider>/callback`.
 */
export interface InstallFlow {
  readonly provider: string;
  /** Where to send the admin to add the app. The state in it is bound to them and the workspace, lives ten minutes, and works once. */
  start(req: { org: string; person: string }): Promise<{ url: string }>;
  /** The provider sent the admin back: where to send them next, with the outcome in the query. */
  finish(query: URLSearchParams): Promise<{ redirect: string }>;
  /** Remove the workspace's install of a line. False when there is none. */
  remove(org: string, line: string): Promise<boolean>;
}

export interface InstallView {
  provider: string;
  id: string;
  name: string;
  installedAt: number;
}

export const INSTALL_STATE_TTL_MS = 10 * 60 * 1000;

const aad = (provider: string, line: string) => `${provider}/${line}`;

export function newState(): string {
  return [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Remember an install in flight. Only the state's hash is stored. */
export async function saveState(db: D1Database, s: { state: string; provider: string; org: string; person: string }, now: number): Promise<void> {
  await db
    .prepare("INSERT INTO install_states (state_hash, provider, org_id, person_id, expires_at) VALUES (?, ?, ?, ?, ?)")
    .bind(await sha256(s.state), s.provider, s.org, s.person, now + INSTALL_STATE_TTL_MS)
    .run();
}

/** The install a state belongs to, once: the row is deleted whether or not it was still fresh. */
export async function takeState(db: D1Database, provider: string, state: string, now: number): Promise<{ org: string; person: string } | null> {
  if (!/^[0-9a-f]{48}$/.test(state)) return null;
  const hash = await sha256(state);
  const row = await db.prepare("SELECT * FROM install_states WHERE state_hash = ? AND provider = ?").bind(hash, provider).first<{ org_id: string; person_id: string; expires_at: number }>();
  if (!row) return null;
  const taken = await db.prepare("DELETE FROM install_states WHERE state_hash = ?").bind(hash).run();
  if (!taken.meta.changes || row.expires_at <= now) return null;
  return { org: row.org_id, person: row.person_id };
}

/** Save an install. `taken`: the line already belongs to another workspace, which keeps it. */
export async function saveInstall(
  db: D1Database,
  key: CryptoKey,
  i: { provider: string; line: string; org: string; name: string; secret: string; meta: Record<string, string>; by: string },
  now: number,
): Promise<"saved" | "taken"> {
  const existing = await db.prepare("SELECT org_id FROM installs WHERE provider = ? AND line = ?").bind(i.provider, i.line).first<{ org_id: string }>();
  if (existing && existing.org_id !== i.org) return "taken";
  const sealed = await seal(key, i.secret, aad(i.provider, i.line));
  await db
    .prepare(
      "INSERT INTO installs (provider, line, org_id, name, secret, meta, installed_by, installed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (provider, line) DO UPDATE SET name = excluded.name, secret = excluded.secret, meta = excluded.meta, installed_by = excluded.installed_by, installed_at = excluded.installed_at",
    )
    .bind(i.provider, i.line, i.org, i.name.slice(0, 200), sealed, JSON.stringify(i.meta), i.by, now)
    .run();
  return "saved";
}

/** The credential and facts of an installed line, opened. Undefined when there is no install or it cannot be opened. */
export async function installOf(db: D1Database, key: CryptoKey, provider: string, line: string): Promise<{ org: string; secret: string; meta: Record<string, string> } | undefined> {
  const row = await db.prepare("SELECT org_id, secret, meta FROM installs WHERE provider = ? AND line = ?").bind(provider, line).first<{ org_id: string; secret: string; meta: string }>();
  if (!row) return undefined;
  try {
    return { org: row.org_id, secret: await open(key, row.secret, aad(provider, line)), meta: JSON.parse(row.meta) as Record<string, string> };
  } catch {
    return undefined;
  }
}

export async function listInstalls(db: D1Database, org: string): Promise<InstallView[]> {
  const { results } = await db.prepare("SELECT provider, line, name, installed_at FROM installs WHERE org_id = ? ORDER BY installed_at").bind(org).all<{ provider: string; line: string; name: string; installed_at: number }>();
  return results.map((r) => ({ provider: r.provider, id: r.line, name: r.name, installedAt: r.installed_at }));
}

/** Delete an install; with `org`, only that workspace's. */
export async function deleteInstall(db: D1Database, provider: string, line: string, org?: string): Promise<boolean> {
  const r = org
    ? await db.prepare("DELETE FROM installs WHERE provider = ? AND line = ? AND org_id = ?").bind(provider, line, org).run()
    : await db.prepare("DELETE FROM installs WHERE provider = ? AND line = ?").bind(provider, line).run();
  return r.meta.changes > 0;
}

/**
 * The credentials of every line a workspace installed, opened, for scrubbing
 * what is sent to it (ADR 0075). Never returned, logged or sent anywhere: it
 * stays inside this service. A row that cannot be opened is skipped.
 */
export async function installSecrets(db: D1Database, key: CryptoKey, org: string): Promise<string[]> {
  const { results } = await db.prepare("SELECT provider, line, secret FROM installs WHERE org_id = ?").bind(org).all<{ provider: string; line: string; secret: string }>();
  const out: string[] = [];
  for (const r of results) {
    try {
      out.push(await open(key, r.secret, aad(r.provider, r.line)));
    } catch {
      // A credential sealed under another key cannot be echoed by this service either.
    }
  }
  return out;
}
