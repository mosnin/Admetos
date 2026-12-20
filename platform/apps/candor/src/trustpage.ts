import { z } from "zod";
import type { MemberRole, Principal } from "./auth.js";
import { applies, diff, summarizeDiff } from "./core/changeset.js";
import { themeSchema, themeWarnings, type Theme } from "./core/theme.js";
import type { Actor } from "./core/audit.js";
import { fail, ok, type Outcome } from "./errors.js";
import { candorEvent, TRUST_PAGE_EVENT_TYPES } from "./events.js";
import { candorUrn, iso, isId, newId } from "./ids.js";
import { appendLog } from "./log.js";
import { enqueue, enqueueIf } from "./outbox.js";

/**
 * The trust page (specs/candor.md, "Records"): one per workspace, at
 * `/p/<slug>`. Its content is a theme (tokens only, `src/core/theme.ts`),
 * the company's name, text sections and the evidence it lists. Anyone in the
 * workspace may propose a change (a changeset against a version); only an
 * owner or admin, as a person, publishes or rolls back (ADR 0078 decision 7).
 * Versions are append-only: publishing writes the next version, rolling back
 * writes a new version with an older one's content. Both are in the
 * disclosure log and on the bus.
 */
const EvidenceRef = z.string().regex(/^ev_[0-9A-Za-z]{22}$/);
const Section = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/),
    title: z.string().trim().min(1).max(140),
    body: z.string().max(4000).default(""),
  })
  .strict();

export const TrustPageContent = z
  .object({
    company: z.string().trim().min(1).max(120).regex(/^[^\u0000-\u001f\u007f]*$/, "no control characters"),
    theme: themeSchema.default(themeSchema.parse({})),
    sections: z.array(Section).max(30).default([]),
    evidence: z.array(EvidenceRef).max(200).default([]),
  })
  .strict()
  .refine((c) => new Set(c.sections.map((s) => s.id)).size === c.sections.length, "section ids are unique")
  .refine((c) => new Set(c.evidence).size === c.evidence.length, "evidence is listed once");
export type TrustPageContent = z.infer<typeof TrustPageContent>;

const Propose = z.object({ baseVersion: z.number().int().min(0), content: z.unknown() }).strict();
const Publish = z.object({ changeset: z.string().regex(/^chg_[0-9A-Za-z]{22}$/) }).strict();
const Rollback = z.object({ version: z.number().int().min(1) }).strict();

interface PageRow {
  id: string;
  current_version: number;
  published_version: number | null;
  state: string;
}

const ADMINS: readonly MemberRole[] = ["owner", "admin"];
const issues = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");

export function actorOf(caller: Principal): Actor {
  return caller.kind === "agent" ? { type: "agent", id: caller.id } : { type: "member", id: caller.id };
}

export interface PublishedPage {
  pageId: string;
  version: number;
  content: TrustPageContent;
  publishedAt: string;
}

/** The published page of a workspace, or null. */
export async function publishedPage(db: D1Database, org: string): Promise<PublishedPage | null> {
  const r = await db
    .prepare(
      `SELECT p.id, v.version, v.content_json, v.published_at FROM trust_pages p
       JOIN trust_page_versions v ON v.org_id = p.org_id AND v.page_id = p.id AND v.version = p.published_version
       WHERE p.org_id = ? AND p.state = 'published' LIMIT 1`,
    )
    .bind(org)
    .first<{ id: string; version: number; content_json: string; published_at: string }>();
  if (!r) return null;
  return { pageId: r.id, version: r.version, content: JSON.parse(r.content_json) as TrustPageContent, publishedAt: r.published_at };
}

/** A proposed change's `work` card (decision 7): open until it is published or superseded. The title is the kind, never content. */
function proposalEvent(org: string, changesetId: string, state: "open" | "done" | "canceled") {
  return candorEvent({
    type: state === "open" ? TRUST_PAGE_EVENT_TYPES.proposed : TRUST_PAGE_EVENT_TYPES.proposalClosed,
    org,
    subject: { noun: "changeset", id: changesetId },
    key: `${changesetId}:${state}`,
    data: { changesetId, object: { is: "work", title: "Trust page change", state } },
  });
}

export function createTrustPages(deps: { db: D1Database; now: () => number }) {
  const { db, now } = deps;

  const page = (org: string) => db.prepare("SELECT id, current_version, published_version, state FROM trust_pages WHERE org_id = ? LIMIT 1").bind(org).first<PageRow>();
  const versionContent = async (org: string, pageId: string, version: number) => {
    const r = await db.prepare("SELECT content_json FROM trust_page_versions WHERE org_id = ? AND page_id = ? AND version = ?").bind(org, pageId, version).first<{ content_json: string }>();
    return r ? (JSON.parse(r.content_json) as TrustPageContent) : null;
  };

  /** Content as a person wrote it, checked: the theme's tokens, and every listed item is this workspace's. */
  async function checkContent(org: string, raw: unknown): Promise<Outcome<{ content: TrustPageContent; warnings: string[] }>> {
    const c = TrustPageContent.safeParse(raw);
    if (!c.success) return fail("invalid_request", issues(c.error));
    if (c.data.evidence.length) {
      const marks = c.data.evidence.map(() => "?").join(", ");
      const found = await db.prepare(`SELECT id FROM evidence WHERE org_id = ? AND id IN (${marks})`).bind(org, ...c.data.evidence).all<{ id: string }>();
      const have = new Set(found.results.map((r) => r.id));
      const missing = c.data.evidence.filter((id) => !have.has(id));
      if (missing.length) return fail("invalid_request", `evidence: not in this workspace: ${missing.join(", ")}`);
    }
    return ok({ content: c.data, warnings: themeWarnings(c.data.theme as Theme) });
  }

  /** Write version `next` with `content` and publish it, logged and announced, only if the page is still at `base`. */
  async function writeVersion(caller: Principal, p: PageRow | null, content: TrustPageContent, opts: { createdBy: string; action: "trust_page.published" | "trust_page.rolled_back"; extra: (guard: { sql: string; args: (string | number)[] }) => D1PreparedStatement[]; from?: number; applied?: string }) {
    const org = caller.org;
    const at = iso(now());
    const pageId = p?.id ?? newId("trust_page");
    const base = p?.current_version ?? 0;
    const next = base + 1;
    const guard = p
      ? { sql: "EXISTS (SELECT 1 FROM trust_pages WHERE org_id = ? AND id = ? AND current_version = ?)", args: [org, pageId, base] as (string | number)[] }
      : { sql: "NOT EXISTS (SELECT 1 FROM trust_pages WHERE org_id = ?)", args: [org] as (string | number)[] };
    const type = opts.action === "trust_page.published" ? TRUST_PAGE_EVENT_TYPES.published : TRUST_PAGE_EVENT_TYPES.rolledBack;
    const event = candorEvent({
      type,
      org,
      subject: { noun: "trust_page", id: pageId },
      key: `${pageId}:${next}`,
      data: { trustPageId: pageId, version: next, object: { is: "document", title: "Trust page" } },
    });
    // Every open proposal but the one applied was made against an older version and can never apply: superseded, its card closed.
    const { results: open } = await db
      .prepare("SELECT id FROM changesets WHERE org_id = ? AND target_kind = 'trust_page' AND state = 'proposed' AND id <> ? LIMIT 200")
      .bind(org, opts.applied ?? "")
      .all<{ id: string }>();
    const statements: D1PreparedStatement[] = [
      enqueueIf(db, event, now(), guard),
      ...open.map((cs) => enqueueIf(db, proposalEvent(org, cs.id, "canceled"), now(), { sql: `EXISTS (SELECT 1 FROM changesets WHERE org_id = ? AND id = ? AND state = 'proposed') AND ${guard.sql}`, args: [org, cs.id, ...guard.args] })),
      db.prepare(`UPDATE changesets SET state = 'superseded' WHERE org_id = ? AND target_kind = 'trust_page' AND state = 'proposed' AND id <> ? AND ${guard.sql}`).bind(org, opts.applied ?? "", ...guard.args),
      db
        .prepare(`INSERT INTO trust_page_versions (org_id, page_id, version, content_json, created_by, created_at, published_at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${guard.sql}`)
        .bind(org, pageId, next, JSON.stringify(content), opts.createdBy, at, at, ...guard.args),
      ...opts.extra(guard),
      p
        ? db.prepare("UPDATE trust_pages SET current_version = ?, published_version = ?, state = 'published' WHERE org_id = ? AND id = ? AND current_version = ?").bind(next, next, org, pageId, base)
        : db.prepare("INSERT INTO trust_pages (org_id, id, current_version, published_version, state, created_at) SELECT ?, ?, ?, ?, 'published', ? WHERE NOT EXISTS (SELECT 1 FROM trust_pages WHERE org_id = ?)").bind(org, pageId, next, next, at, org),
    ];
    const r = await appendLog(db, org, { action: opts.action, actor: actorOf(caller), subject: candorUrn("trust_page", pageId), data: { version: next, ...(opts.from ? { from: opts.from } : {}) } }, { now: now(), guard, with: statements });
    return r.appended ? ok({ pageId, version: next }) : fail("conflict", "the page changed meanwhile; propose against the current version");
  }

  return {
    /** Any member: the page's state, its published content, and the open proposals. */
    async get(caller: Principal): Promise<Outcome<unknown>> {
      if (caller.kind === "app") return fail("person_required", "the trust page is for the workspace's people");
      const p = await page(caller.org);
      const published = p?.published_version ? await versionContent(caller.org, p.id, p.published_version) : null;
      const { results } = await db
        .prepare("SELECT id, base_version, proposed_by, created_at FROM changesets WHERE org_id = ? AND target_kind = 'trust_page' AND state = 'proposed' ORDER BY created_at DESC LIMIT 50")
        .bind(caller.org)
        .all<{ id: string; base_version: number; proposed_by: string; created_at: string }>();
      return ok({
        trustPage: p ? { id: p.id, urn: candorUrn("trust_page", p.id), currentVersion: p.current_version, publishedVersion: p.published_version, state: p.state, content: published } : null,
        changesets: results.map((r) => ({ id: r.id, baseVersion: r.base_version, proposedBy: r.proposed_by, createdAt: r.created_at, applies: r.base_version === (p?.current_version ?? 0) })),
      });
    },

    /** The content a preview renders: a proposal, or else the published version. */
    async previewContent(caller: Principal, changesetId: string | undefined): Promise<Outcome<TrustPageContent>> {
      if (caller.kind !== "person") return fail("person_required", "previews are for the workspace's people");
      if (changesetId) {
        if (!isId("changeset", changesetId)) return fail("not_found", "no such changeset");
        const r = await db.prepare("SELECT content_json FROM changesets WHERE org_id = ? AND id = ? AND target_kind = 'trust_page'").bind(caller.org, changesetId).first<{ content_json: string }>();
        return r ? ok(JSON.parse(r.content_json) as TrustPageContent) : fail("not_found", "no such changeset");
      }
      const p = await publishedPage(db, caller.org);
      return p ? ok(p.content) : fail("not_found", "nothing is published yet");
    },

    /** Any member (or, later, an agent) proposes the next content against a version. */
    async propose(caller: Principal, body: unknown): Promise<Outcome<unknown>> {
      if (caller.kind === "app") return fail("person_required", "changes are proposed by the workspace's people and agents");
      const b = Propose.safeParse(body);
      if (!b.success) return fail("invalid_request", issues(b.error));
      const checked = await checkContent(caller.org, b.data.content);
      if (!checked.ok) return checked;
      const p = await page(caller.org);
      const current = p?.current_version ?? 0;
      if (b.data.baseVersion !== current) return fail("conflict", `the page is at version ${current}`);
      const before = p ? await versionContent(caller.org, p.id, current) : null;
      const id = newId("changeset");
      const at = iso(now());
      // The proposal and its Inbox card for an owner or admin commit together.
      await db.batch([
        db
          .prepare("INSERT INTO changesets (org_id, id, target_kind, target_id, base_version, content_json, proposed_by, created_at) VALUES (?, ?, 'trust_page', ?, ?, ?, ?, ?)")
          .bind(caller.org, id, p?.id ?? "new", current, JSON.stringify(checked.value.content), caller.id, at),
        enqueue(db, proposalEvent(caller.org, id, "open"), now()),
      ]);
      return ok({ changeset: { id, baseVersion: current, summary: summarizeDiff(diff(before ?? {}, checked.value.content)), warnings: checked.value.warnings } });
    },

    /** An owner or admin publishes a proposal. Only against the version it was made on. */
    async publish(caller: Principal, body: unknown): Promise<Outcome<unknown>> {
      if (caller.kind !== "person") return fail("person_required", "a person publishes the trust page");
      if (!caller.role || !ADMINS.includes(caller.role)) return fail("forbidden", "an owner or admin publishes the trust page");
      const b = Publish.safeParse(body);
      if (!b.success) return fail("invalid_request", issues(b.error));
      const cs = await db
        .prepare("SELECT id, base_version, content_json, proposed_by, state FROM changesets WHERE org_id = ? AND id = ? AND target_kind = 'trust_page'")
        .bind(caller.org, b.data.changeset)
        .first<{ id: string; base_version: number; content_json: string; proposed_by: string; state: string }>();
      if (!cs) return fail("not_found", "no such changeset");
      if (cs.state !== "proposed") return fail("conflict", "that changeset was already decided");
      const p = await page(caller.org);
      if (!applies({ kind: "trust_page", targetId: p?.id ?? "new", baseVersion: cs.base_version, after: null }, p?.current_version ?? 0)) return fail("conflict", "the page moved on since this was proposed; propose again");
      // Re-check: an item listed when proposed may have left the workspace since.
      const checked = await checkContent(caller.org, JSON.parse(cs.content_json));
      if (!checked.ok) return checked;
      const at = iso(now());
      const out = await writeVersion(caller, p, checked.value.content, {
        createdBy: cs.proposed_by,
        action: "trust_page.published",
        applied: cs.id,
        extra: (guard) => [
          enqueueIf(db, proposalEvent(caller.org, cs.id, "done"), now(), { sql: `EXISTS (SELECT 1 FROM changesets WHERE org_id = ? AND id = ? AND state = 'proposed') AND ${guard.sql}`, args: [caller.org, cs.id, ...guard.args] }),
          db.prepare(`UPDATE changesets SET state = 'applied', decided_by = ?, decided_at = ? WHERE org_id = ? AND id = ? AND state = 'proposed' AND ${guard.sql}`).bind(caller.id, at, caller.org, cs.id, ...guard.args),
        ],
      });
      return out.ok ? ok({ trustPage: { id: out.value.pageId, version: out.value.version, publishedAt: at } }) : out;
    },

    /** An owner or admin puts an earlier version back, as a new version. */
    async rollback(caller: Principal, body: unknown): Promise<Outcome<unknown>> {
      if (caller.kind !== "person") return fail("person_required", "a person rolls back the trust page");
      if (!caller.role || !ADMINS.includes(caller.role)) return fail("forbidden", "an owner or admin rolls back the trust page");
      const b = Rollback.safeParse(body);
      if (!b.success) return fail("invalid_request", issues(b.error));
      const p = await page(caller.org);
      if (!p || b.data.version >= p.current_version) return fail("not_found", "no earlier version by that number");
      const content = await versionContent(caller.org, p.id, b.data.version);
      if (!content) return fail("not_found", "no earlier version by that number");
      const at = iso(now());
      const out = await writeVersion(caller, p, content, { createdBy: caller.id, action: "trust_page.rolled_back", extra: () => [], from: b.data.version });
      return out.ok ? ok({ trustPage: { id: out.value.pageId, version: out.value.version, publishedAt: at } }) : out;
    },

    /**
     * An owner or admin takes the published page down: `/p/<slug>` answers not found, public items stop opening,
     * and the daily charge stops. The versions stay; publishing again (a proposal, or a rollback) puts it back.
     */
    async withdraw(caller: Principal): Promise<Outcome<unknown>> {
      if (caller.kind !== "person") return fail("person_required", "a person withdraws the trust page");
      if (!caller.role || !ADMINS.includes(caller.role)) return fail("forbidden", "an owner or admin withdraws the trust page");
      const p = await page(caller.org);
      if (!p || p.state !== "published") return fail("conflict", "the trust page is not published");
      const guard = { sql: "EXISTS (SELECT 1 FROM trust_pages WHERE org_id = ? AND id = ? AND state = 'published')", args: [caller.org, p.id] as (string | number)[] };
      const event = candorEvent({ type: TRUST_PAGE_EVENT_TYPES.withdrawn, org: caller.org, subject: { noun: "trust_page", id: p.id }, key: `${p.id}:${p.current_version}:withdrawn`, data: { trustPageId: p.id, version: p.current_version, object: { is: "document", title: "Trust page" } } });
      const r = await appendLog(db, caller.org, { action: "trust_page.withdrawn", actor: actorOf(caller), subject: candorUrn("trust_page", p.id), data: { version: p.current_version } }, {
        now: now(),
        guard,
        with: [enqueueIf(db, event, now(), guard), db.prepare("UPDATE trust_pages SET state = 'withdrawn' WHERE org_id = ? AND id = ? AND state = 'published'").bind(caller.org, p.id)],
      });
      return r.appended ? ok({ trustPage: { id: p.id, state: "withdrawn" } }) : fail("conflict", "the page changed meanwhile");
    },
  };
}

export type TrustPages = ReturnType<typeof createTrustPages>;
