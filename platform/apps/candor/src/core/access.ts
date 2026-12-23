// Adapted from Atrium (Apache-2.0), mosnin/agentic-dataroom@aec71af — modified for Candor
/**
 * The grant gate. Pure: given a grant's terms and a guest's attempt to open
 * one piece of evidence, decide whether to let it through, what the guest
 * must do first, or why not.
 *
 * Changes from Atrium:
 * - A "link" is a grant: it names the evidence it covers and belongs to one
 *   viewer, so the gate also checks the evidence id and the grant's state
 *   (active, suspended, revoked, expired).
 * - The password gate is gone. A guest always proves an address with a
 *   one-time code (ADR 0078 decision 9), so "email" and
 *   "email_verification" are not optional.
 * - The NDA is a revision: the guest must have accepted the grant's
 *   revision or a later one, not "an agreement".
 * - Expiry is capped: 30 days by default, 90 at most (`grantExpiry`).
 * - The workspace's domain allow and deny lists apply before the grant's own.
 */
import { z } from "zod";

export const DAY_MS = 86_400_000;
export const DEFAULT_GRANT_DAYS = 30;
export const MAX_GRANT_DAYS = 90;

const email = z.string().trim().toLowerCase().email().max(320);
const domain = z.string().trim().toLowerCase().regex(/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,63}$/).max(253);

/** A workspace's standing rules for who may be a guest at all. */
export const domainRulesSchema = z
  .object({
    allowDomains: z.array(domain).max(1000).default([]),
    denyDomains: z.array(domain).max(1000).default([]),
    denyEmails: z.array(email).max(5000).default([]),
  })
  .strict();
export type DomainRules = z.infer<typeof domainRulesSchema>;

export const GRANT_STATES = ["active", "suspended", "revoked", "expired"] as const;
export type GrantState = (typeof GRANT_STATES)[number];

/** A grant's terms, as the gate reads them. */
export interface GrantTerms {
  state: GrantState;
  /** The address the grant was issued to, normalised. */
  email: string;
  evidenceIds: readonly string[];
  /** Milliseconds since the epoch. */
  expiresAt: number;
  maxViews: number | null;
  allowDownload: boolean;
  /** The NDA revision the guest must have accepted; 0 when none is required. */
  ndaRevision: number;
}

export interface GrantAttempt {
  now: number;
  evidenceId: string;
  /** The address the guest proved with a one-time code, if any. */
  verifiedEmail?: string;
  /** The highest NDA revision this guest accepted on this grant; 0 when none. */
  ndaAccepted: number;
  views: number;
  download: boolean;
}

export type DenyReason = "suspended" | "revoked" | "expired" | "max_views" | "not_covered" | "email_not_allowed" | "download_off";
export type GrantOutcome =
  | { status: "granted" }
  | { status: "denied"; reason: DenyReason }
  | { status: "needs"; requirement: "email_verification" | "agreement" };

export function normalizeEmail(e: string): string {
  return e.trim().toLowerCase();
}

function domainOf(addr: string): string {
  const at = addr.lastIndexOf("@");
  return at < 0 ? "" : addr.slice(at + 1);
}

/** `a.b.example.com` is in `example.com`; `notexample.com` is not. */
export function domainMatches(host: string, d: string): boolean {
  return host === d || host.endsWith("." + d);
}

/** Whether a workspace's standing rules let this address be a guest at all. Deny wins over allow. */
export function emailAllowed(rules: DomainRules, rawEmail: string): boolean {
  const addr = normalizeEmail(rawEmail);
  const host = domainOf(addr);
  if (!host) return false;
  if (rules.denyEmails.map(normalizeEmail).includes(addr)) return false;
  if (rules.denyDomains.some((d) => domainMatches(host, d))) return false;
  if (rules.allowDomains.length === 0) return true;
  return rules.allowDomains.some((d) => domainMatches(host, d));
}

/**
 * Decide one attempt. Order matters and is fixed: the grant's own state and
 * limits first (so a revoked grant says "revoked" whoever asks), then the
 * workspace's rules, then identity, then the NDA, then download.
 */
export function checkGrant(rules: DomainRules, g: GrantTerms, a: GrantAttempt): GrantOutcome {
  if (g.state === "revoked") return { status: "denied", reason: "revoked" };
  if (g.state === "suspended") return { status: "denied", reason: "suspended" };
  if (g.state === "expired" || a.now >= g.expiresAt) return { status: "denied", reason: "expired" };
  if (g.maxViews !== null && a.views >= g.maxViews) return { status: "denied", reason: "max_views" };
  if (!g.evidenceIds.includes(a.evidenceId)) return { status: "denied", reason: "not_covered" };
  if (!emailAllowed(rules, g.email)) return { status: "denied", reason: "email_not_allowed" };
  if (!a.verifiedEmail) return { status: "needs", requirement: "email_verification" };
  if (normalizeEmail(a.verifiedEmail) !== normalizeEmail(g.email)) return { status: "denied", reason: "email_not_allowed" };
  if (g.ndaRevision > 0 && a.ndaAccepted < g.ndaRevision) return { status: "needs", requirement: "agreement" };
  if (a.download && !g.allowDownload) return { status: "denied", reason: "download_off" };
  return { status: "granted" };
}

/** A grant's expiry: 30 days unless asked, never more than 90, never in the past. */
export function grantExpiry(now: number, requested?: number | null): number {
  const max = now + MAX_GRANT_DAYS * DAY_MS;
  if (requested === undefined || requested === null) return now + DEFAULT_GRANT_DAYS * DAY_MS;
  if (!Number.isFinite(requested) || requested <= now) throw new Error("a grant must expire in the future");
  return Math.min(Math.trunc(requested), max);
}

/**
 * The terms a person or agent may change on a grant. Every field optional and
 * without defaults, so a partial change never resets what it did not name.
 */
export const grantPatchSchema = z
  .object({
    evidenceIds: z.array(z.string().regex(/^ev_[0-9A-Za-z]{22}$/)).min(1).max(200),
    expiresAt: z.number().int().positive(),
    maxViews: z.number().int().positive().max(10_000).nullable(),
    allowDownload: z.boolean(),
    watermark: z.boolean(),
  })
  .partial()
  .strict();
export type GrantPatch = z.infer<typeof grantPatchSchema>;
