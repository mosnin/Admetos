import { CODE_ALPHABET, maskAddress, type HandleView, type MessagingChannel } from "@admetos/contracts";

/** A new id: the prefix and 26 lowercase base32 characters from the CSPRNG. */
export function newId(prefix: "hdl" | "msg" | "evt" | "cns" | "ask"): string {
  const alphabet = "0123456789abcdefghijklmnopqrstuv";
  const bytes = crypto.getRandomValues(new Uint8Array(26));
  let s = "";
  for (const b of bytes) s += alphabet[b & 31];
  return `${prefix}_${s}`;
}

/** A code from the unambiguous alphabet, without modulo bias. */
export function newCode(length: number): string {
  const n = CODE_ALPHABET.length;
  const limit = 256 - (256 % n);
  let out = "";
  while (out.length < length) {
    for (const b of crypto.getRandomValues(new Uint8Array(length * 2))) {
      if (b < limit && out.length < length) out += CODE_ALPHABET[b % n];
    }
  }
  return out;
}

export async function sha256(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Compare two strings in time that depends only on their length. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export interface HandleRow {
  id: string;
  person_id: string;
  channel: MessagingChannel;
  address: string | null;
  status: "pending" | "verified";
  is_primary: number;
  approvals: number;
  stopped_at: number | null;
  provider: string;
  assignment: string | null;
  conversation: string | null;
  line: string | null;
  last_inbound_at: number | null;
  verified_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface VerificationRow {
  handle_id: string;
  stage: "send" | "confirm";
  code1_hash: string;
  code1: string;
  code2_hash: string | null;
  sent_to: string;
  attempts: number;
  expires_at: number;
}

export interface RouteRow {
  person_id: string;
  org_id: string;
  destination: string;
  approvals: number;
  updated_at: number;
}

export interface SettingsRow {
  person_id: string;
  quiet_start: string | null;
  quiet_end: string | null;
  time_zone: string | null;
  default_org: string | null;
}

export interface MessageRow {
  id: string;
  direction: "in" | "out";
  person_id: string;
  org_id: string;
  handle_id: string | null;
  channel: MessagingChannel | null;
  party: string;
  text: string | null;
  status: string;
  reason: string | null;
  idempotency_key: string | null;
  reply_to: string | null;
  provider_message_id: string | null;
  provider?: string | null;
  delivery?: string | null;
  conversation?: string | null;
  /** A resident's home reply (ADR 0076): `clean` or `untrusted`. */
  home?: string | null;
  send_after: number | null;
  read_at: number | null;
  created_at: number;
}

export interface PromptRow {
  id: string;
  person_id: string;
  org_id: string;
  handle_id: string;
  approval: string;
  nonce_hash: string;
  may_approve: number;
  expires_at: number;
  answered_at: number | null;
  decision: string | null;
  closed_at: number | null;
  title: string | null;
  sensitive: number | null;
}

export interface QuestionRow {
  id: string;
  org_id: string;
  party: string;
  /** Null on a withdrawn-before-asked row (a tombstone): it names nobody. */
  person_id: string | null;
  message_id: string | null;
  nonce_hash: string | null;
  nonce: string | null;
  status: "open" | "answered" | "closed" | "refused";
  reason: string | null;
  answer_message_id: string | null;
  expires_at: number;
  created_at: number;
  settled_at: number | null;
  settled_by: string | null;
}

export function handleView(h: HandleRow, v: VerificationRow | null, now: number): HandleView {
  return {
    id: h.id,
    channel: h.channel,
    address: h.address ? maskAddress(h.address) : "",
    status: h.status,
    primary: h.is_primary === 1,
    stopped: h.stopped_at !== null,
    approvals: h.approvals === 1,
    ...(h.verified_at ? { verifiedAt: h.verified_at } : {}),
    ...(h.status === "pending" && v && v.stage === "send" && v.expires_at > now ? { verify: { code: v.code1, to: v.sent_to, expiresAt: v.expires_at } } : {}),
  };
}

export async function handlesOf(db: D1Database, personId: string): Promise<HandleRow[]> {
  return (await db.prepare("SELECT * FROM handles WHERE person_id = ? ORDER BY created_at").bind(personId).all<HandleRow>()).results;
}

export async function handleById(db: D1Database, id: string): Promise<HandleRow | null> {
  return db.prepare("SELECT * FROM handles WHERE id = ?").bind(id).first<HandleRow>();
}

/** The handle a message to the person goes to: the primary verified one, else the oldest verified one. */
export async function sendingHandle(db: D1Database, personId: string): Promise<{ handle: HandleRow | null; anyVerified: boolean }> {
  const rows = (await handlesOf(db, personId)).filter((h) => h.status === "verified");
  const open = rows.filter((h) => h.stopped_at === null && h.address);
  return { handle: open.find((h) => h.is_primary === 1) ?? open[0] ?? null, anyVerified: rows.length > 0 };
}

export async function settingsOf(db: D1Database, personId: string): Promise<SettingsRow | null> {
  return db.prepare("SELECT * FROM settings WHERE person_id = ?").bind(personId).first<SettingsRow>();
}

export function consentStatement(db: D1Database, c: { personId: string; handleId?: string | null; orgId?: string | null; kind: string; detail?: string }, now: number): D1PreparedStatement {
  return db
    .prepare("INSERT INTO consents (id, person_id, handle_id, org_id, kind, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(newId("cns"), c.personId, c.handleId ?? null, c.orgId ?? null, c.kind, c.detail ?? null, now);
}
