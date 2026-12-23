import { z } from "zod";
import type { MemberRole, Principal } from "./auth.js";
import { DAY_MS, MAX_GRANT_DAYS, DEFAULT_GRANT_DAYS, domainRulesSchema, emailAllowed, type DomainRules } from "./core/access.js";
import type { Actor } from "./core/audit.js";
import { fileIdOf, type DrivePort } from "./drive.js";
import { fail, ok, type Outcome } from "./errors.js";
import { ACCESS_EVENT_TYPES, candorEvent, PORTAL_EVENT_TYPES, requestCard, type WorkState } from "./events.js";
import { candorUrn, iso, isId } from "./ids.js";
import { appendLog } from "./log.js";
import { noticeMail, type GuestMailer } from "./mailer.js";
import { enqueue, enqueueIf } from "./outbox.js";
import { actorOf, publishedPage } from "./trustpage.js";
import { emailHash, viewerEmail, type GuestKeys } from "./viewers.js";

/**
 * Access requests and grants (ADR 0078 decisions 3, 7 and 10).
 *
 * A request is made by a guest who proved an address; it names evidence in
 * one workspace and reserves the id of the grant it may become. Once the
 * guest accepts the NDA, `nda`-tier evidence is granted at once (subject to
 * the workspace's domain lists); anything in the `approval` tier raises a
 * `work` card for the Inbox and waits for an owner or admin to decide in
 * Candor. Every decision is guarded on the request still being pending, in
 * the transaction that writes the grant, its log entry and its event, so a
 * request decided twice, or by two people at once, yields one grant.
 *
 * Revoking is one action: the grant ends, the guest's sessions end, and the
 * watermarked copies are deleted from Drive at once (or, if Drive does not
 * answer, by the next cron run).
 */
const ADMINS: readonly MemberRole[] = ["owner", "admin"];
const isAdmin = (c: Principal) => c.kind === "person" && c.role !== null && ADMINS.includes(c.role);
const issues = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");

export const SYSTEM: Actor = { type: "system", id: "candor" };
/** A request nobody finished or decided is expired after this long. */
export const REQUEST_TTL_MS = 30 * DAY_MS;

export const Decide = z
  .object({
    decision: z.enum(["grant", "deny"]),
    expiresInDays: z.number().int().min(1).max(MAX_GRANT_DAYS).optional(),
    maxViews: z.number().int().min(1).max(10_000).optional(),
    allowDownload: z.boolean().optional(),
    /** Stamp every item of the grant, whatever each item's own switch says. Without it, each item's switch decides. */
    watermark: z.boolean().optional(),
  })
  .strict();

export interface RequestRow {
  org_id: string;
  id: string;
  viewer_id: string;
  evidence_ids_json: string;
  reason: string | null;
  state: "pending" | "granted" | "denied" | "expired";
  decided_by: string | null;
  decided_at: string | null;
  work_urn: string | null;
  grant_id: string;
  tier: "nda" | "approval";
  nda_revision: number | null;
  nda_accepted_at: string | null;
  created_at: string;
}

export interface GrantRow {
  org_id: string;
  id: string;
  viewer_id: string;
  request_id: string;
  evidence_ids_json: string;
  expires_at: string;
  max_views: number | null;
  views: number;
  allow_download: number;
  watermark: number;
  nda_revision: number;
  state: "active" | "suspended" | "revoked" | "expired";
  suspended_reason: string | null;
  created_by: string;
  created_at: string;
  updated_at: string | null;
}

export const readRequest = (db: D1Database, org: string, id: string) => db.prepare("SELECT * FROM access_requests WHERE org_id = ? AND id = ?").bind(org, id).first<RequestRow>();
export const readGrant = (db: D1Database, org: string, id: string) => db.prepare("SELECT * FROM grants WHERE org_id = ? AND id = ?").bind(org, id).first<GrantRow>();

export async function domainRules(db: D1Database, org: string): Promise<DomainRules> {
  const r = await db.prepare("SELECT domain_allow_json, domain_deny_json FROM org_settings WHERE org_id = ?").bind(org).first<{ domain_allow_json: string; domain_deny_json: string }>();
  return domainRulesSchema.parse({ allowDomains: r ? JSON.parse(r.domain_allow_json) : [], denyDomains: r ? JSON.parse(r.domain_deny_json) : [] });
}

/**
 * Whether the workspace lets this address be a guest: its domain allow and deny lists, and the single
 * addresses an owner or admin refused (kept only as keyed hashes, `deny_email_hmacs_json`). Without guest
 * keys no address can be checked against the refused ones, and none is allowed.
 */
export async function addressAllowed(db: D1Database, keys: GuestKeys | undefined, org: string, email: string): Promise<boolean> {
  if (!keys) return false;
  if (!emailAllowed(await domainRules(db, org), email)) return false;
  const r = await db.prepare("SELECT deny_email_hmacs_json FROM org_settings WHERE org_id = ?").bind(org).first<{ deny_email_hmacs_json: string }>();
  const refused = r ? (JSON.parse(r.deny_email_hmacs_json) as string[]) : [];
  return !refused.length || !refused.includes(await emailHash(keys, org, email));
}

/** Whether this reviewer has a grant that was revoked or is suspended: then a person decides any new request (decision 10). */
export async function heldBack(db: D1Database, org: string, viewerId: string): Promise<boolean> {
  return Boolean(await db.prepare("SELECT 1 AS hit FROM grants WHERE org_id = ? AND viewer_id = ? AND state IN ('revoked', 'suspended') LIMIT 1").bind(org, viewerId).first());
}

/** The name watermarks and emails use: the published page's company, else the portal address. */
export async function companyName(db: D1Database, org: string): Promise<string> {
  const p = await publishedPage(db, org);
  if (p) return p.content.company;
  const s = await db.prepare("SELECT slug FROM org_settings WHERE org_id = ?").bind(org).first<{ slug: string | null }>();
  return s?.slug ?? "this company";
}

const evidenceUrns = (r: Pick<RequestRow, "evidence_ids_json">) => (JSON.parse(r.evidence_ids_json) as string[]).map((id) => candorUrn("evidence", id));

/** An event about a request: the work card at `state`, ids and counts only. */
export function requestEvent(type: string, r: RequestRow, state: WorkState, key: string, extra: Record<string, unknown> = {}) {
  return candorEvent({
    type,
    org: r.org_id,
    subject: { noun: "access_request", id: r.id },
    key: `${r.id}:${key}`,
    data: { accessRequestId: r.id, ...extra, ...requestCard(state, evidenceUrns(r)) },
  });
}

const pendingGuard = (r: RequestRow) => ({ sql: "EXISTS (SELECT 1 FROM access_requests WHERE org_id = ? AND id = ? AND state = 'pending' AND nda_accepted_at IS NOT NULL)", args: [r.org_id, r.id] as (string | number)[] });

export interface GrantTermsInput {
  expiresInDays?: number;
  maxViews?: number;
  allowDownload?: boolean;
  /** Stamp every item; otherwise each evidence item's own watermark switch decides (decision 10). */
  watermark?: boolean;
}

/**
 * Turn a pending, NDA-accepted request into its grant, at most once: the
 * grant (with the id the request reserved), the request's decision, the
 * `grant.issued` entry and the `access.granted` event commit together, and
 * only while the request is still pending. Returns false when another
 * decision got there first.
 */
export async function issueGrant(db: D1Database, r: RequestRow, actor: Actor, by: string, terms: GrantTermsInput, now: number): Promise<boolean> {
  const at = iso(now);
  const expires = iso(now + (terms.expiresInDays ?? DEFAULT_GRANT_DAYS) * DAY_MS);
  const guard = pendingGuard(r);
  const evidenceIds = JSON.parse(r.evidence_ids_json) as string[];
  const event = requestEvent(ACCESS_EVENT_TYPES.granted, r, "done", "granted", { grantId: r.grant_id, evidenceCount: evidenceIds.length });
  const out = await appendLog(
    db,
    r.org_id,
    { action: "grant.issued", actor, subject: r.grant_id, data: { request: r.id, viewer: r.viewer_id, evidence: evidenceIds, expiresAt: expires, maxViews: terms.maxViews ?? null, allowDownload: terms.allowDownload ?? false, watermark: terms.watermark ?? false, ndaRevision: r.nda_revision ?? 0 } },
    {
      now,
      guard,
      with: [
        enqueueIf(db, event, now, guard),
        db
          .prepare(
            `INSERT INTO grants (org_id, id, viewer_id, request_id, evidence_ids_json, expires_at, max_views, views, allow_download, watermark, nda_revision, state, created_by, created_at, updated_at)
             SELECT ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'active', ?, ?, ? WHERE ${guard.sql}`,
          )
          .bind(r.org_id, r.grant_id, r.viewer_id, r.id, r.evidence_ids_json, expires, terms.maxViews ?? null, terms.allowDownload ? 1 : 0, terms.watermark ? 1 : 0, r.nda_revision ?? 0, by, at, at, ...guard.args),
        db.prepare("UPDATE access_requests SET state = 'granted', decided_by = ?, decided_at = ? WHERE org_id = ? AND id = ? AND state = 'pending' AND nda_accepted_at IS NOT NULL").bind(by, at, r.org_id, r.id),
      ],
    },
  );
  return out.appended;
}

export interface GrantsDeps {
  db: D1Database;
  drive: DrivePort;
  now: () => number;
  /** Present when the portal is configured: needed to tell a guest by email. */
  keys?: GuestKeys;
  mailer?: GuestMailer;
}

export function createGrants(deps: GrantsDeps) {
  const { db, drive, now } = deps;

  /** Tell a guest; never blocks or fails the decision it reports. */
  async function notify(org: string, viewerId: string, what: "granted" | "denied" | "ended") {
    if (!deps.keys || !deps.mailer) return;
    try {
      const to = await viewerEmail(db, deps.keys, org, viewerId);
      if (to) await deps.mailer.send(noticeMail(to, await companyName(db, org), what));
    } catch {
      // A notice that does not go out changes nothing: the portal shows the same state.
    }
  }

  /** Delete a grant's watermarked copies from Drive, each logged. Leaves any Drive did not delete for the cron. */
  async function deleteRenditions(org: string, grantId: string): Promise<{ deleted: number; left: number }> {
    const { results } = await db.prepare("SELECT id, drive_urn FROM renditions WHERE org_id = ? AND grant_id = ? AND deleted_at IS NULL").bind(org, grantId).all<{ id: string; drive_urn: string }>();
    let deleted = 0;
    for (const r of results) {
      const fileId = fileIdOf(r.drive_urn);
      const res = fileId ? await drive.remove(org, fileId, true) : { ok: true as const, value: null };
      if (!res.ok && res.code !== "not_found") continue;
      const guard = { sql: "EXISTS (SELECT 1 FROM renditions WHERE org_id = ? AND id = ? AND deleted_at IS NULL)", args: [org, r.id] };
      await appendLog(db, org, { action: "rendition.deleted", actor: SYSTEM, subject: r.id, data: { grant: grantId } }, {
        now: now(),
        guard,
        with: [db.prepare("UPDATE renditions SET deleted_at = ? WHERE org_id = ? AND id = ? AND deleted_at IS NULL").bind(iso(now()), org, r.id)],
      });
      deleted++;
    }
    return { deleted, left: results.length - deleted };
  }

  /** Move a grant from one of `from` to `to`, logged and announced once; sessions end unless it resumes. */
  async function transition(caller: Actor, org: string, grantId: string, from: GrantRow["state"][], to: GrantRow["state"], reason: string | null, receiptId?: string) {
    const action = ({ revoked: "grant.revoked", suspended: "grant.suspended", active: "grant.resumed", expired: "grant.expired" } as const)[to];
    const g = await readGrant(db, org, grantId);
    if (!g) return null;
    if (!from.includes(g.state)) return { g, changed: false };
    const at = iso(now());
    const marks = from.map(() => "?").join(", ");
    const guard = { sql: `EXISTS (SELECT 1 FROM grants WHERE org_id = ? AND id = ? AND state IN (${marks}))`, args: [org, grantId, ...from] };
    const r = await readRequest(db, org, g.request_id);
    const statements: D1PreparedStatement[] = [];
    if (r && (to === "revoked" || to === "expired")) {
      statements.push(enqueueIf(db, requestEvent(to === "revoked" ? ACCESS_EVENT_TYPES.revoked : ACCESS_EVENT_TYPES.expired, r, "done", to, { grantId }), now(), guard));
    }
    if (to !== "active") statements.push(db.prepare(`UPDATE viewer_sessions SET ended_at = ? WHERE org_id = ? AND request_id = ? AND ended_at IS NULL AND ${guard.sql}`).bind(at, org, g.request_id, ...guard.args));
    statements.push(db.prepare(`UPDATE grants SET state = ?, suspended_reason = ?, updated_at = ? WHERE org_id = ? AND id = ? AND state IN (${marks})`).bind(to, to === "suspended" ? reason : null, at, org, grantId, ...from));
    const out = await appendLog(db, org, { action, actor: caller, subject: grantId, data: { request: g.request_id, ...(reason ? { reason } : {}) } }, { now: now(), guard, with: statements, ...(receiptId ? { receiptId } : {}) });
    return { g, changed: out.appended };
  }

  async function grantView(org: string, id: string) {
    const g = await readGrant(db, org, id);
    if (!g) return null;
    const pseudonym = await db.prepare("SELECT pseudonym FROM viewers WHERE org_id = ? AND id = ?").bind(org, g.viewer_id).first<{ pseudonym: string }>();
    return {
      id: g.id,
      accessRequest: g.request_id,
      viewer: { id: g.viewer_id, pseudonym: pseudonym?.pseudonym ?? null },
      evidenceIds: JSON.parse(g.evidence_ids_json) as string[],
      expiresAt: g.expires_at,
      maxViews: g.max_views,
      views: g.views,
      allowDownload: g.allow_download === 1,
      watermark: g.watermark === 1,
      ndaRevision: g.nda_revision,
      state: g.state,
      suspendedReason: g.suspended_reason,
      createdBy: g.created_by,
      createdAt: g.created_at,
    };
  }

  const api = {
    deleteRenditions,
    transition,

    /** Any member: requests, newest first. `reason` is a guest's own words: shown, never acted on. */
    async listRequests(caller: Principal, query: Record<string, string>): Promise<Outcome<unknown>> {
      if (caller.kind === "app") return fail("person_required", "requests are for the workspace's people");
      const state = query.state;
      if (state !== undefined && !["pending", "granted", "denied", "expired"].includes(state)) return fail("invalid_request", "state: pending, granted, denied or expired");
      const { results } = await db
        .prepare(
          `SELECT r.*, v.pseudonym FROM access_requests r JOIN viewers v ON v.org_id = r.org_id AND v.id = r.viewer_id
           WHERE r.org_id = ?${state ? " AND r.state = ?" : ""} ORDER BY r.created_at DESC LIMIT 200`,
        )
        .bind(...(state ? [caller.org, state] : [caller.org]))
        .all<RequestRow & { pseudonym: string }>();
      return ok({
        requests: results.map((r) => ({
          id: r.id,
          urn: candorUrn("access_request", r.id),
          viewer: { id: r.viewer_id, pseudonym: r.pseudonym },
          evidenceIds: JSON.parse(r.evidence_ids_json) as string[],
          tier: r.tier,
          reason: r.reason,
          state: r.state,
          ndaAccepted: r.nda_accepted_at !== null,
          grantId: r.state === "granted" ? r.grant_id : null,
          decidedBy: r.decided_by,
          decidedAt: r.decided_at,
          createdAt: r.created_at,
        })),
      });
    },

    /**
     * An owner or admin, as a person, decides a request (decision 7). A request is decided at most once: a
     * second decision, or a concurrent one, answers `conflict` and makes nothing.
     */
    async decide(caller: Principal, id: string, body: unknown): Promise<Outcome<unknown>> {
      if (caller.kind !== "person") return fail("person_required", "a person decides access requests");
      if (!isAdmin(caller)) return fail("forbidden", "an owner or admin decides access requests");
      const b = Decide.safeParse(body);
      if (!b.success) return fail("invalid_request", issues(b.error));
      const r = isId("access_request", id) ? await readRequest(db, caller.org, id) : null;
      if (!r) return fail("not_found", "no such request");
      if (r.state !== "pending") return fail("conflict", "that request was already decided");
      if (!r.nda_accepted_at) return fail("conflict", "the reviewer has not accepted the NDA yet");
      if (b.data.decision === "grant") {
        // The workspace's lists apply at the moment of the grant, as they stand then.
        const email = deps.keys ? await viewerEmail(db, deps.keys, caller.org, r.viewer_id) : null;
        if (email && !(await addressAllowed(db, deps.keys, caller.org, email))) return fail("forbidden", "the workspace's lists do not allow this reviewer's address");
        const done = await issueGrant(db, r, actorOf(caller), caller.id, b.data, now());
        if (!done) return fail("conflict", "that request was already decided");
        await notify(caller.org, r.viewer_id, "granted");
        return ok({ request: { id: r.id, state: "granted" }, grant: await grantView(caller.org, r.grant_id) });
      }
      const at = iso(now());
      const guard = { sql: "EXISTS (SELECT 1 FROM access_requests WHERE org_id = ? AND id = ? AND state = 'pending')", args: [caller.org, r.id] };
      const [, done] = await db.batch([
        enqueueIf(db, requestEvent(ACCESS_EVENT_TYPES.denied, r, "canceled", "denied"), now(), guard),
        db.prepare("UPDATE access_requests SET state = 'denied', decided_by = ?, decided_at = ? WHERE org_id = ? AND id = ? AND state = 'pending'").bind(caller.id, at, caller.org, r.id),
      ]);
      if (!(done as D1Result).meta.changes) return fail("conflict", "that request was already decided");
      await db.prepare("UPDATE viewer_sessions SET ended_at = ? WHERE org_id = ? AND request_id = ? AND ended_at IS NULL").bind(at, caller.org, r.id).run();
      await notify(caller.org, r.viewer_id, "denied");
      return ok({ request: { id: r.id, state: "denied" } });
    },

    /**
     * An owner or admin, or an agent under the workspace's policy (the `access_revoke` tool), ends a grant: sessions
     * end and watermarked copies are deleted, at once. Revoking only ever narrows access, so it is not a person's
     * alone, unlike granting (ADR 0078 decision 8); a revoked grant never resumes, and access again is a new
     * request a person decides. An agent's call records the gateway's receipt in the log entry.
     */
    async revoke(caller: Principal, id: string, receipt?: string | null): Promise<Outcome<unknown>> {
      if (caller.kind === "app") return fail("person_required", "the workspace's people and agents revoke access");
      if (caller.kind === "person" && !isAdmin(caller)) return fail("forbidden", "an owner or admin revokes access");
      if (!isId("grant", id)) return fail("not_found", "no such grant");
      const t = await transition(actorOf(caller), caller.org, id, ["active", "suspended"], "revoked", null, receipt ?? undefined);
      if (!t) return fail("not_found", "no such grant");
      await deleteRenditions(caller.org, id);
      if (t.changed) await notify(caller.org, t.g.viewer_id, "ended");
      return ok({ grant: await grantView(caller.org, id) });
    },

    /** Revoke the grant an access request became, named by the request's URN or id (what `access_requests_list` answers). */
    async revokeForRequest(caller: Principal, ref: unknown, receipt?: string | null): Promise<Outcome<unknown>> {
      const id = typeof ref === "string" ? ref.replace(/^urn:admetos:candor:access_request:/, "") : "";
      const r = isId("access_request", id) && caller.kind !== "app" ? await readRequest(db, caller.org, id) : null;
      if (caller.kind === "app") return fail("person_required", "the workspace's people and agents revoke access");
      if (!r) return fail("not_found", "no such request");
      if (r.state !== "granted") return fail("conflict", `the request was not granted (it is ${r.state})`);
      return api.revoke(caller, r.grant_id, receipt);
    },

    async suspend(caller: Principal, id: string): Promise<Outcome<unknown>> {
      if (caller.kind !== "person") return fail("person_required", "a person suspends access here");
      if (!isAdmin(caller)) return fail("forbidden", "an owner or admin suspends access");
      if (!isId("grant", id)) return fail("not_found", "no such grant");
      const t = await transition(actorOf(caller), caller.org, id, ["active"], "suspended", "member");
      if (!t) return fail("not_found", "no such grant");
      if (!t.changed && t.g.state !== "suspended") return fail("conflict", `the grant is ${t.g.state}`);
      return ok({ grant: await grantView(caller.org, id) });
    },

    /** Resume a suspended grant (a signal a person reviewed). An expired or revoked grant never resumes. */
    async resume(caller: Principal, id: string): Promise<Outcome<unknown>> {
      if (caller.kind !== "person") return fail("person_required", "a person resumes access");
      if (!isAdmin(caller)) return fail("forbidden", "an owner or admin resumes access");
      if (!isId("grant", id)) return fail("not_found", "no such grant");
      const g = await readGrant(db, caller.org, id);
      if (!g) return fail("not_found", "no such grant");
      if (g.state !== "suspended" || g.expires_at <= iso(now())) return fail("conflict", `the grant is ${g.state === "suspended" ? "past its expiry" : g.state}`);
      await transition(actorOf(caller), caller.org, id, ["suspended"], "active", null);
      return ok({ grant: await grantView(caller.org, id) });
    },

    /** Any member: what guests read, by item or by viewer. */
    async disclosures(caller: Principal, query: Record<string, string>): Promise<Outcome<unknown>> {
      if (caller.kind === "app") return fail("person_required", "disclosures are for the workspace's people");
      const where = ["d.org_id = ?"];
      const args: (string | number)[] = [caller.org];
      if (query.evidence) (where.push("d.evidence_id = ?"), args.push(query.evidence));
      if (query.viewer) (where.push("d.viewer_id = ?"), args.push(query.viewer));
      if (query.cursor) {
        const m = /^([0-9T:.\-Z]{20,30})~(dsc_[0-9A-Za-z]{22})$/.exec(query.cursor);
        if (!m) return fail("invalid_request", "cursor: not one this list gave");
        where.push("(d.first_at < ? OR (d.first_at = ? AND d.id < ?))");
        args.push(m[1]!, m[1]!, m[2]!);
      }
      const { results } = await db
        .prepare(`SELECT d.*, v.pseudonym FROM disclosures d JOIN viewers v ON v.org_id = d.org_id AND v.id = d.viewer_id WHERE ${where.join(" AND ")} ORDER BY d.first_at DESC, d.id DESC LIMIT 51`)
        .bind(...args)
        .all<{ id: string; grant_id: string; evidence_id: string; evidence_version: string; viewer_id: string; pseudonym: string; views: number; downloads: number; first_at: string; last_at: string }>();
      const page = results.slice(0, 50);
      const last = page[page.length - 1];
      return ok({
        disclosures: page.map((d) => ({ id: d.id, urn: candorUrn("disclosure", d.id), evidenceId: d.evidence_id, evidenceVersion: d.evidence_version, grantId: d.grant_id, viewer: { id: d.viewer_id, pseudonym: d.pseudonym }, views: d.views, downloads: d.downloads, firstAt: d.first_at, lastAt: d.last_at })),
        cursor: results.length > 50 && last ? `${last.first_at}~${last.id}` : null,
      });
    },

    /**
     * The quarterly access review (CC6.1-6.3): every member's role and every grant to an outside reviewer,
     * as CSV. A reviewer appears by pseudonym and address domain, never by address.
     */
    async accessReviewCsv(caller: Principal): Promise<Outcome<string>> {
      if (caller.kind !== "person") return fail("person_required", "a person exports the access review");
      if (!isAdmin(caller)) return fail("forbidden", "an owner or admin exports the access review");
      const rows: string[][] = [["kind", "id", "who", "domain", "role_or_state", "evidence", "created_by", "created_at", "expires_at", "views", "max_views", "download", "removed_or_ended"]];
      const members = await db
        .prepare("SELECT account_sub, role, removed_at, erased_at, updated_at FROM members WHERE org_id = ? ORDER BY account_sub")
        .bind(caller.org)
        .all<{ account_sub: string; role: string | null; removed_at: string | null; erased_at: string | null; updated_at: string }>();
      for (const m of members.results) rows.push(["member", m.account_sub, m.account_sub, "", m.role ?? "none", "", "", "", "", "", "", "", m.erased_at ?? m.removed_at ?? ""]);
      const grants = await db
        .prepare("SELECT g.*, v.pseudonym FROM grants g JOIN viewers v ON v.org_id = g.org_id AND v.id = g.viewer_id WHERE g.org_id = ? ORDER BY g.created_at")
        .bind(caller.org)
        .all<GrantRow & { pseudonym: string }>();
      for (const g of grants.results) {
        let domain = "";
        if (deps.keys) {
          const email = await viewerEmail(db, deps.keys, caller.org, g.viewer_id).catch(() => null);
          domain = email ? email.slice(email.lastIndexOf("@") + 1) : "(erased)";
        }
        rows.push(["grant", g.id, g.pseudonym, domain, g.state, (JSON.parse(g.evidence_ids_json) as string[]).join(" "), g.created_by, g.created_at, g.expires_at, String(g.views), g.max_views === null ? "" : String(g.max_views), g.allow_download ? "yes" : "no", g.state === "active" ? "" : (g.updated_at ?? "")]);
      }
      return ok(rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n");
    },
  };
  return api;
}

export type Grants = ReturnType<typeof createGrants>;

/** One CSV cell: quoted, quotes doubled, and a leading formula character neutralised (CSV injection). */
export function csvCell(v: string): string {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return `"${safe.replace(/"/g, '""')}"`;
}

// ---- signals (decision 10) -------------------------------------------------------------

/** Thresholds: reads of one grant in the current minute, downloads in the last hour, network addresses in a day. */
export const SIGNAL_LIMITS = { rapidViewsPerMinute: 30, downloadsPerHour: 20, addressesPerDay: 4 } as const;
export type SignalKind = "bulk_download" | "shared_credentials" | "rapid_paging";

/** Count one read of a grant and say which signal, if any, it trips. No scores, no dwell time: counts only. */
export async function countRead(db: D1Database, org: string, grantId: string, download: boolean, ipHash: string, now: number): Promise<SignalKind | null> {
  const minute = iso(now).slice(0, 16);
  await db
    .prepare("INSERT INTO grant_hits (org_id, grant_id, minute, views, downloads) VALUES (?, ?, ?, 1, ?) ON CONFLICT (org_id, grant_id, minute) DO UPDATE SET views = views + 1, downloads = downloads + excluded.downloads")
    .bind(org, grantId, minute, download ? 1 : 0)
    .run();
  const hits = await db
    .prepare("SELECT coalesce(sum(CASE WHEN minute = ? THEN views ELSE 0 END), 0) AS views, coalesce(sum(downloads), 0) AS downloads FROM grant_hits WHERE org_id = ? AND grant_id = ? AND minute > ?")
    .bind(minute, org, grantId, iso(now - 3600_000).slice(0, 16))
    .first<{ views: number; downloads: number }>();
  if ((hits?.views ?? 0) > SIGNAL_LIMITS.rapidViewsPerMinute) return "rapid_paging";
  if ((hits?.downloads ?? 0) > SIGNAL_LIMITS.downloadsPerHour) return "bulk_download";
  const ips = await db
    .prepare("SELECT count(DISTINCT ip_hmac) AS n FROM (SELECT ip_hmac FROM disclosures WHERE org_id = ? AND grant_id = ? AND last_at > ? UNION SELECT ?)")
    .bind(org, grantId, iso(now - DAY_MS), ipHash)
    .first<{ n: number }>();
  if ((ips?.n ?? 0) > SIGNAL_LIMITS.addressesPerDay) return "shared_credentials";
  return null;
}

/** Suspend a grant for a signal until a person reviews it: logged, sessions ended, `signal.raised` queued. */
export async function raiseSignal(db: D1Database, org: string, grantId: string, signal: SignalKind, now: number): Promise<boolean> {
  const g = await readGrant(db, org, grantId);
  if (!g || g.state !== "active") return false;
  const r = await readRequest(db, org, g.request_id);
  const at = iso(now);
  const guard = { sql: "EXISTS (SELECT 1 FROM grants WHERE org_id = ? AND id = ? AND state = 'active')", args: [org, grantId] };
  const statements: D1PreparedStatement[] = [];
  if (r) statements.push(enqueueIf(db, requestEvent(PORTAL_EVENT_TYPES.signalRaised, r, "open", `signal:${signal}:${at}`, { grantId, signal }), now, guard));
  statements.push(db.prepare(`UPDATE viewer_sessions SET ended_at = ? WHERE org_id = ? AND request_id = ? AND ended_at IS NULL AND ${guard.sql}`).bind(at, org, g.request_id, ...guard.args));
  statements.push(db.prepare("UPDATE grants SET state = 'suspended', suspended_reason = ?, updated_at = ? WHERE org_id = ? AND id = ? AND state = 'active'").bind(signal, at, org, grantId));
  const out = await appendLog(db, org, { action: "grant.suspended", actor: SYSTEM, subject: grantId, data: { request: g.request_id, reason: signal } }, { now, guard, with: statements });
  return out.appended;
}

// ---- the cron ---------------------------------------------------------------------------

/**
 * What the cron does for grants every minute: expire grants past their date (logged, sessions ended,
 * `access.expired`), expire requests nobody finished, delete the watermarked copies of every grant that
 * ended, and queue the batched `evidence.disclosed` for reads that went quiet.
 */
export async function sweepGrants(db: D1Database, drive: DrivePort, now: number): Promise<{ expired: number; requestsExpired: number; renditionsDeleted: number; disclosed: number }> {
  const grants = createGrants({ db, drive, now: () => now });
  const at = iso(now);
  let expired = 0;
  const { results: due } = await db.prepare("SELECT org_id, id FROM grants WHERE state IN ('active', 'suspended') AND expires_at <= ? LIMIT 200").bind(at).all<{ org_id: string; id: string }>();
  for (const g of due) {
    const t = await grants.transition(SYSTEM, g.org_id, g.id, ["active", "suspended"], "expired", null);
    if (t?.changed) expired++;
  }

  let requestsExpired = 0;
  const { results: stale } = await db.prepare("SELECT * FROM access_requests WHERE state = 'pending' AND created_at <= ? LIMIT 200").bind(iso(now - REQUEST_TTL_MS)).all<RequestRow>();
  for (const r of stale) {
    const guard = { sql: "EXISTS (SELECT 1 FROM access_requests WHERE org_id = ? AND id = ? AND state = 'pending')", args: [r.org_id, r.id] };
    const [, done] = await db.batch([
      enqueueIf(db, requestEvent(ACCESS_EVENT_TYPES.expired, r, "canceled", "expired"), now, guard),
      db.prepare("UPDATE access_requests SET state = 'expired', decided_at = ? WHERE org_id = ? AND id = ? AND state = 'pending'").bind(at, r.org_id, r.id),
    ]);
    if ((done as D1Result).meta.changes) requestsExpired++;
  }

  let renditionsDeleted = 0;
  const { results: ended } = await db
    .prepare(
      `SELECT DISTINCT r.org_id, r.grant_id FROM renditions r JOIN grants g ON g.org_id = r.org_id AND g.id = r.grant_id
       WHERE r.deleted_at IS NULL AND (g.state IN ('revoked', 'expired') OR g.expires_at <= ?) LIMIT 100`,
    )
    .bind(at)
    .all<{ org_id: string; grant_id: string }>();
  for (const e of ended) renditionsDeleted += (await grants.deleteRenditions(e.org_id, e.grant_id)).deleted;

  let disclosed = 0;
  const { results: quiet } = await db
    .prepare(
      `SELECT d.*, v.pseudonym FROM disclosures d JOIN viewers v ON v.org_id = d.org_id AND v.id = d.viewer_id
       WHERE d.reported_at IS NULL AND (d.last_at <= ? OR EXISTS (SELECT 1 FROM viewer_sessions s WHERE s.id_hash = d.session_hash AND s.ended_at IS NOT NULL)) LIMIT 200`,
    )
    .bind(iso(now - DISCLOSURE_QUIET_MS))
    .all<{ org_id: string; id: string; grant_id: string; evidence_id: string; pseudonym: string; views: number; downloads: number }>();
  for (const d of quiet) {
    const event = candorEvent({
      type: PORTAL_EVENT_TYPES.disclosed,
      org: d.org_id,
      subject: { noun: "disclosure", id: d.id },
      key: `${d.id}:${d.views}:${d.downloads}`,
      data: {
        disclosureId: d.id,
        evidenceId: d.evidence_id,
        grantId: d.grant_id,
        viewer: d.pseudonym,
        views: d.views,
        downloads: d.downloads,
        object: { is: "run", title: "Evidence disclosure", state: "succeeded" },
        links: [{ rel: "about", urn: candorUrn("evidence", d.evidence_id), is: "document" }],
      },
    });
    const guard = { sql: "EXISTS (SELECT 1 FROM disclosures WHERE org_id = ? AND id = ? AND reported_at IS NULL)", args: [d.org_id, d.id] };
    const [, done] = await db.batch([enqueueIf(db, event, now, guard), db.prepare("UPDATE disclosures SET reported_at = ? WHERE org_id = ? AND id = ? AND reported_at IS NULL").bind(at, d.org_id, d.id)]);
    if ((done as D1Result).meta.changes) disclosed++;
  }
  return { expired, requestsExpired, renditionsDeleted, disclosed };
}

/** A disclosure is reported once its session ended, or after this long without a read. */
export const DISCLOSURE_QUIET_MS = 30 * 60_000;

export { enqueue };
