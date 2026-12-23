// Adapted from Atrium (Apache-2.0), mosnin/agentic-dataroom@aec71af — modified for Candor
/**
 * The disclosure log's pure core (ADR 0078 decision 6; specs/candor.md,
 * "The disclosure log"). Each entry's hash commits to the previous hash and
 * the entry's canonical JSON, one chain per org: any edit, deletion or
 * reorder breaks verification from that point on. The head is signed (ES256)
 * into an anchor that anyone holding the public key can check.
 *
 * Changes from Atrium:
 * - The entry is `{seq, at, action, actor, subject, data}` with a closed
 *   action list; there is no policy decision field, because agent policy is
 *   Govern's receipt, not Candor's.
 * - A guest actor is its keyed pseudonym, never an address. `assertLoggable`
 *   refuses any entry holding something shaped like an address or a network
 *   address, so a mistake fails the write instead of landing in a table that
 *   can never be changed. Atrium wrote the raw visitor email into its chain.
 * - `canonicalJson` is the platform's (`@admetos/contracts`), not a copy.
 * - Verification takes a bounded segment: the hash before its first entry
 *   and at most `MAX_VERIFY` entries. Atrium loaded the whole chain.
 * - Anchors: `signAnchor` and `verifyAnchor` (Atrium had none).
 */
import { canonicalJson } from "@admetos/contracts";
import { es256Sign, es256Verify, sha256Hex } from "./crypto.js";

export const GENESIS = "0".repeat(64);
/** The most entries one verification reads. */
export const MAX_VERIFY = 10_000;

export const LOG_ACTIONS = [
  "grant.issued",
  "grant.changed",
  "grant.suspended",
  "grant.resumed",
  "grant.revoked",
  "grant.expired",
  "nda.accepted",
  "evidence.viewed",
  "evidence.downloaded",
  "rendition.created",
  "rendition.deleted",
  "viewer.exported",
  "viewer.erased",
  "log.exported",
  "trust_page.published",
  "trust_page.rolled_back",
  "trust_page.withdrawn",
  "review.submitted",
] as const;
export type LogAction = (typeof LOG_ACTIONS)[number];

export type ActorType = "member" | "agent" | "guest" | "system";
/** `id`: an Accounts person or agent id, a guest's pseudonym (`gst_` + hex), or `candor` for the system. */
export interface Actor {
  type: ActorType;
  id: string;
}

export type LogValue = string | number | boolean | null | LogValue[] | { [k: string]: LogValue };

/** What a caller appends; `seq` and `at` come from the log. */
export interface LogInput {
  action: LogAction;
  actor: Actor;
  /** The record the entry is about: an id or URN. */
  subject: string;
  data: Record<string, LogValue>;
}

export interface LogEntry extends LogInput {
  seq: number;
  /** ISO 8601 UTC. */
  at: string;
  /** The `admetos-receipt-id` of the agent call behind this entry: a reference, never an authorisation. */
  receipt?: string;
}

export interface ChainedEntry {
  entry: LogEntry;
  prevHash: string;
  hash: string;
}

const EMAIL_SHAPE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const IPV4_SHAPE = /(^|[^0-9.])(\d{1,3}\.){3}\d{1,3}($|[^0-9.])/;
const IPV6_SHAPE = /(^|[^0-9a-f:])([0-9a-f]{1,4}:){3,7}[0-9a-f]{0,4}($|[^0-9a-f:])/i;
const ACTOR_ID = /^usr_[A-Za-z0-9]{8,64}$|^agt_[A-Za-z0-9_]{8,64}$|^gst_[0-9a-f]{32}$|^candor$/;
const PSEUDONYM = /^gst_[0-9a-f]{32}$/;

function* strings(v: unknown, path: string): Generator<[string, string]> {
  if (typeof v === "string") yield [path, v];
  else if (Array.isArray(v)) for (const [i, x] of v.entries()) yield* strings(x, `${path}[${i}]`);
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) {
    yield [`${path}.${k}#key`, k];
    yield* strings(x, `${path}.${k}`);
  }
}

/** Throws when an entry could put identifying data into the log. Called on every append. */
export function assertLoggable(input: LogInput): void {
  if (!(LOG_ACTIONS as readonly string[]).includes(input.action)) throw new Error(`unknown log action ${input.action}`);
  if (!ACTOR_ID.test(input.actor.id)) throw new Error("a log actor is an Accounts id, a guest pseudonym or candor");
  if (input.actor.type === "guest" && !PSEUDONYM.test(input.actor.id)) throw new Error("a guest is logged by pseudonym only");
  if (input.actor.type === "system" && input.actor.id !== "candor") throw new Error("the system actor is candor");
  if (input.actor.type === "member" && !input.actor.id.startsWith("usr_")) throw new Error("a member is logged by Accounts person id");
  if (input.actor.type === "agent" && !input.actor.id.startsWith("agt_")) throw new Error("an agent is logged by agent id");
  for (const [path, s] of strings({ subject: input.subject, data: input.data }, "")) {
    if (s.startsWith("urn:")) continue;
    if (EMAIL_SHAPE.test(s)) throw new Error(`log entry ${path} looks like an email address`);
    if (IPV4_SHAPE.test(s) || IPV6_SHAPE.test(s)) throw new Error(`log entry ${path} looks like a network address`);
  }
}

export function hashEntry(prevHash: string, e: LogEntry): Promise<string> {
  return sha256Hex(prevHash + canonicalJson(e));
}

export async function chainEntry(prevHash: string, e: LogEntry): Promise<ChainedEntry> {
  return { entry: e, prevHash, hash: await hashEntry(prevHash, e) };
}

export type VerifyResult = { ok: true; head: { seq: number; hash: string } } | { ok: false; firstBad: number; reason: string };

/**
 * Verify one contiguous segment. `before` is the seq and hash of the entry
 * just before it (`{seq: 0, hash: GENESIS}` from the start). Refuses more than
 * `MAX_VERIFY` entries, so a caller has to page.
 */
export async function verifySegment(before: { seq: number; hash: string }, rows: readonly ChainedEntry[]): Promise<VerifyResult> {
  if (rows.length > MAX_VERIFY) throw new Error(`verify at most ${MAX_VERIFY} entries at a time`);
  let prev = before.hash;
  let seq = before.seq;
  for (const r of rows) {
    seq += 1;
    if (r.entry.seq !== seq) return { ok: false, firstBad: seq, reason: `sequence gap: expected ${seq}, got ${r.entry.seq}` };
    if (r.prevHash !== prev) return { ok: false, firstBad: seq, reason: "previous hash does not match" };
    if ((await hashEntry(prev, r.entry)) !== r.hash) return { ok: false, firstBad: seq, reason: "entry was changed" };
    prev = r.hash;
  }
  return { ok: true, head: { seq, hash: prev } };
}

/* ---------------- anchors ---------------- */

export interface Anchor {
  org: string;
  seq: number;
  headHash: string;
  kid: string;
  /** ES256 over `anchorMessage`, base64url. */
  sig: string;
}

export function anchorMessage(a: Omit<Anchor, "sig">): string {
  return canonicalJson({ typ: "candor.disclosure_log.anchor/v1", org: a.org, seq: a.seq, headHash: a.headHash, kid: a.kid });
}

export async function signAnchor(key: CryptoKey, a: Omit<Anchor, "sig">): Promise<Anchor> {
  return { ...a, sig: await es256Sign(key, anchorMessage(a)) };
}

export function verifyAnchor(key: CryptoKey, a: Anchor): Promise<boolean> {
  return es256Verify(key, anchorMessage(a), a.sig);
}
