import { EventObjectData, ObjectUrn, parseUrn, type EventEnvelope, type Link } from "@admetos/contracts";
import { deriveEvent } from "@admetos/sdk/safety";
import { createLogger, errorFields } from "@admetos/sdk/trace";
import { z } from "zod";
import type { MemberRole, Principal } from "./auth.js";
import { answerValue, applies, fitsType, matchQuestion, normalizeText, parseCsv, QuestionRow, QUESTIONNAIRE_LIMITS, rowsFromTable, similarity, type AnswerType, type LibraryAnswer } from "./core/questionnaire.js";
import { DRAFT_LIMITS, type Drafter, type DraftQuestion } from "./drafting.js";
import { fileIdOf, type DrivePort } from "./drive.js";
import { billingRefused, fail, ok, type Outcome } from "./errors.js";
import { ANSWER_EVENT_TYPES, candorEvent, REVIEW_EVENT_TYPES, REVIEW_ITEM_EVENT_TYPES, type WorkState } from "./events.js";
import { COMPANY_OS_APP, evidenceIdOf } from "./evidence.js";
import { csvCell } from "./grants.js";
import { CANDOR_APP, candorUrn, iso, isId, newId, randomBase62 } from "./ids.js";
import { appendLog } from "./log.js";
import { HOLD_LAPSE_MS, meterSentStatement, meterStatement, METERS, PRICES, type WalletPort } from "./meter.js";
import { sha256Hex } from "./core/crypto.js";
import { enqueue, enqueueIf } from "./outbox.js";
import { actorOf } from "./trustpage.js";
import { looksLikeZip, readXlsxTable, XlsxError } from "./xlsx.js";

const log = createLogger("candor");

/**
 * Security reviews and the answer library (ADR 0078 decisions 7, 12, 13 and
 * 16; specs/candor.md "Records").
 *
 * A review is imported from a questionnaire file in Candor's app space in
 * Drive (CSV, or an XLSX workbook's first sheet) into the narrow row shape of
 * `src/core/questionnaire.ts`, charged once (`candor.review`). Drafting runs
 * the deterministic matcher against the library of approved answers and,
 * only when the workspace opted in and a person or agent asks, the LLM
 * drafter for what the matcher left (`src/drafting.ts`). Every item is then a
 * `work` card in the Inbox (`review_item.proposed`) until a person approves
 * it.
 *
 * Cite or reject: an answer is approved only with at least one citation, and
 * every citation must resolve now: a Candor evidence record of this
 * workspace that is not withdrawn, or a Company OS record (checked by shape;
 * Company OS offers no lookup Candor can call yet). A draft that fails it
 * becomes `needs_human`. The database refuses an approved version without a
 * citation as well (migration 0001).
 *
 * Submitting is a person's, once, and only when every item that applies is
 * approved and every citation still resolves. It is written to the
 * disclosure log in the same batch as the change. A Company OS document
 * committed again makes the answers citing it `stale` and sends the items of
 * unsubmitted reviews that cite it back to a person.
 */

export const REVIEW_STATES = ["received", "drafting", "in_review", "approved", "submitted", "archived"] as const;
export type ReviewState = (typeof REVIEW_STATES)[number];
export const ITEM_STATES = ["open", "drafted", "needs_human", "approved"] as const;
export type ItemState = (typeof ITEM_STATES)[number];
export const ANSWER_STATES = ["draft", "needs_human", "approved", "stale", "retired"] as const;
export type AnswerState = (typeof ANSWER_STATES)[number];

/** Company OS publishes this when a document's new revision is committed (product-map.md). */
export const COMPANY_OS_EVENT_TYPES = { documentCommitted: "com.admetos.companyos.document.committed" } as const;
export const COMPANY_OS_SUBSCRIBED_TYPES = [COMPANY_OS_EVENT_TYPES.documentCommitted] as const;

const MAX_CITATIONS = 19;
const PAGE = 50;
const OPEN_STATES: readonly ReviewState[] = ["received", "drafting", "in_review", "approved"];
/** A drafting run's claim on its review lapses after this long, so a run that crashed does not hold the review. */
export const DRAFT_LEASE_MS = 10 * 60_000;

// ---- rows and views --------------------------------------------------------------------

interface ReviewRow {
  org_id: string;
  id: string;
  idempotency_key?: string | null;
  scalar_org_urn: string | null;
  deal_urn: string | null;
  source_drive_urn: string;
  source_version_id: string | null;
  recipient_domain: string | null;
  state: ReviewState;
  item_count: number;
  created_by: string;
  created_at: string;
  submitted_at: string | null;
  submitted_by: string | null;
  archived_at: string | null;
  updated_at: string | null;
}

interface ItemRow {
  org_id: string;
  review_id: string;
  item_id: string;
  question_json: string;
  draft: string | null;
  answer_id: string | null;
  answer_version: number | null;
  citations_json: string;
  state: ItemState;
  position: number;
  drafted_by: "matcher" | "drafter" | "agent" | "person" | null;
  reason: "no_match" | "uncited" | "stale" | "drafting_disabled" | null;
  approved_by: string | null;
  approved_at: string | null;
  updated_at: string | null;
}

interface AnswerRow {
  org_id: string;
  id: string;
  current_version: number;
  approved_version: number | null;
  state: AnswerState;
  question: string;
  question_norm: string;
  section_norm: string;
  answer_type: AnswerType;
  created_at: string;
  updated_at: string | null;
}

interface VersionRow {
  answer_id: string;
  version: number;
  text: string;
  citations_json: string;
  state: AnswerState;
}

export interface Review {
  id: string;
  urn: string;
  state: ReviewState;
  sourceDriveUrn: string;
  scalarOrgUrn: string | null;
  dealUrn: string | null;
  recipientDomain: string | null;
  itemCount: number;
  createdAt: string;
  submittedAt: string | null;
  archivedAt: string | null;
}

export interface ReviewItem {
  id: string;
  urn: string;
  rowId: string;
  section: string;
  /** The counterparty's words: untrusted (ADR 0040). */
  text: string;
  answerType: AnswerType;
  options: string[] | null;
  sourceRow: number;
  state: ItemState;
  draft: string | null;
  citations: string[];
  answerId: string | null;
  answerVersion: number | null;
  draftedBy: ItemRow["drafted_by"];
  reason: ItemRow["reason"];
  applies: boolean;
  approvedBy: string | null;
  approvedAt: string | null;
  /** Changes whenever the item does: an approval of the draft as it stands sends it back as `seen`. */
  version: string;
}

export interface Answer {
  id: string;
  urn: string;
  state: AnswerState;
  question: string;
  answerType: AnswerType;
  version: number;
  approvedVersion: number | null;
  text: string;
  citations: string[];
}

const reviewView = (r: ReviewRow): Review => ({
  id: r.id,
  urn: candorUrn("review", r.id),
  state: r.state,
  sourceDriveUrn: r.source_drive_urn,
  scalarOrgUrn: r.scalar_org_urn,
  dealUrn: r.deal_urn,
  recipientDomain: r.recipient_domain,
  itemCount: r.item_count,
  createdAt: r.created_at,
  submittedAt: r.submitted_at,
  archivedAt: r.archived_at,
});

const questionOf = (r: Pick<ItemRow, "question_json">) => JSON.parse(r.question_json) as QuestionRow;
const citationsOf = (json: string) => JSON.parse(json) as string[];

function itemView(r: ItemRow, applicable: boolean): ReviewItem {
  const q = questionOf(r);
  return {
    id: r.item_id,
    urn: candorUrn("review_item", r.item_id),
    rowId: q.id,
    section: q.section,
    text: q.text,
    answerType: q.answerType,
    options: q.options ?? null,
    sourceRow: q.sourceRow,
    state: r.state,
    draft: r.draft,
    citations: citationsOf(r.citations_json),
    answerId: r.answer_id,
    answerVersion: r.answer_version,
    draftedBy: r.drafted_by,
    reason: r.reason,
    applies: applicable,
    approvedBy: r.approved_by,
    approvedAt: r.approved_at,
    version: r.updated_at ?? "",
  };
}

/** Which items apply, from the approved answers: a row with `when` applies only while its condition holds. */
function applicability(items: readonly ItemRow[]): Map<string, boolean> {
  const answers: Record<string, string> = {};
  for (const r of items) if (r.state === "approved" && r.draft !== null) answers[questionOf(r).id] = answerValue(questionOf(r).answerType, r.draft);
  return new Map(items.map((r) => [r.item_id, applies(questionOf(r), answers)]));
}

// ---- input -----------------------------------------------------------------------------

const Domain = z
  .string()
  .max(253)
  .regex(/^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, "a lower-case domain name");
const Urn = (app: string, what: string) => z.string().max(256).refine((u) => parseUrn(u)?.app === app, `a ${what} URN (urn:admetos:${app}:...)`);

export const ImportReview = z
  .object({
    sourceDriveUrn: z.string().max(256),
    scalarOrgUrn: Urn("scalar", "Scalar").optional(),
    dealUrn: Urn("scalar", "Scalar").optional(),
    recipientDomain: Domain.optional(),
    /**
     * The caller's key for this import: a retry with the same key answers the review it made and is never a
     * second charge; two imports racing under one key make one review. Without it, each import is its own.
     */
    idempotencyKey: z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/, "8 to 128 letters, digits, '.', '_', ':' or '-'").optional(),
  })
  .strict();

export const SetRecipient = z.object({ recipientDomain: Domain }).strict();

const Citations = z.array(z.string().max(256)).max(MAX_CITATIONS);
const AnswerText = z.string().trim().min(1).max(DRAFT_LIMITS.text);

/**
 * `seen` is the item's `version` as the person saw it. Approving the draft as it stands (no text, or no citations)
 * needs it, so an approval signs off on exactly what was shown: a draft replaced since makes it a conflict.
 */
export const ApproveItem = z.object({ text: AnswerText.optional(), citations: Citations.optional(), seen: z.string().max(64).optional() }).strict();
export const DraftBody = z.object({ useDrafter: z.boolean().optional() }).strict();
export const SubmitBody = z.object({ recipientDomain: Domain.optional(), itemCount: z.number().int().min(0).optional() }).strict();
export const ProposeAnswer = z
  .object({
    text: AnswerText,
    citations: Citations,
    review: z.string().max(256).optional(),
    item: z.string().max(256).optional(),
    question: z.string().trim().min(1).max(QUESTIONNAIRE_LIMITS.text).optional(),
    section: z.string().max(QUESTIONNAIRE_LIMITS.section).optional(),
    answerType: z.enum(["yes_no", "text", "choice", "evidence_ref"]).optional(),
  })
  .strict()
  .refine((b) => (b.review === undefined) === (b.item === undefined), "review and item come together")
  .refine((b) => b.review !== undefined || (b.question !== undefined && b.answerType !== undefined), "a library answer names its question and answerType");
export const ApproveAnswer = z.object({ text: AnswerText.optional(), citations: Citations.optional() }).strict();

const ListReviews = z.object({ state: z.enum(REVIEW_STATES).optional(), cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(PAGE).optional() }).strict();
const ListAnswers = z.object({ q: z.string().max(500).optional(), state: z.enum(ANSWER_STATES).optional() }).strict();

const issues = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
const ADMINS: readonly MemberRole[] = ["owner", "admin"];
const isAdmin = (c: Principal) => c.kind === "person" && c.role !== null && ADMINS.includes(c.role);

/** A record of `noun` by id or by its Candor URN. */
function idOf(noun: "review" | "review_item" | "answer", ref: unknown): string | null {
  if (typeof ref !== "string") return null;
  const p = ref.startsWith("urn:") ? parseUrn(ref) : null;
  const id = p ? (p.app === CANDOR_APP && p.kind === noun ? p.id : "") : ref;
  return isId(noun, id) ? id : null;
}

// ---- events ----------------------------------------------------------------------------

/** Only well-formed URNs become links: an unresolved citation a person still has to fix is not linked. */
const isUrn = (c: string) => ObjectUrn.safeParse(c).success;

const REVIEW_CARD: Record<ReviewState, WorkState> = { received: "open", drafting: "active", in_review: "active", approved: "active", submitted: "done", archived: "canceled" };

function reviewEventInput(type: string, r: Pick<ReviewRow, "org_id" | "id" | "item_count" | "source_drive_urn" | "scalar_org_urn" | "deal_urn">, state: ReviewState, extra: Record<string, unknown> = {}) {
  const links: Link[] = [{ rel: "from", urn: r.source_drive_urn, is: "file" }];
  if (r.scalar_org_urn) links.push({ rel: "about", urn: r.scalar_org_urn });
  if (r.deal_urn) links.push({ rel: "part_of", urn: r.deal_urn });
  const card = EventObjectData.parse({ object: { is: "work", title: "Security review", state: REVIEW_CARD[state] }, links });
  return { type, org: r.org_id, subject: { noun: "review" as const, id: r.id }, data: { reviewId: r.id, itemCount: r.item_count, ...extra, ...card } };
}

function reviewEvent(type: string, r: Parameters<typeof reviewEventInput>[1], state: ReviewState, key: string, extra: Record<string, unknown> = {}): EventEnvelope {
  return candorEvent({ ...reviewEventInput(type, r, state, extra), key });
}

function itemEventInput(type: string, org: string, reviewId: string, itemId: string, state: WorkState, answerId: string | null, citations: readonly string[]) {
  const links: Link[] = [{ rel: "part_of", urn: candorUrn("review", reviewId), is: "work" }];
  if (answerId) links.push({ rel: "about", urn: candorUrn("answer", answerId), is: "document" });
  for (const c of citations.filter(isUrn).slice(0, 18)) links.push({ rel: "about", urn: c });
  // The card's title is the kind of decision, never the counterparty's question.
  const card = EventObjectData.parse({ object: { is: "work", title: "Answer to approve", state }, links });
  return { type, org, subject: { noun: "review_item" as const, id: itemId }, data: { reviewId, itemId, ...(answerId ? { answerId } : {}), ...card } };
}

function itemEvent(type: string, org: string, reviewId: string, itemId: string, state: WorkState, key: string, answerId: string | null = null, citations: readonly string[] = []): EventEnvelope {
  return candorEvent({ ...itemEventInput(type, org, reviewId, itemId, state, answerId, citations), key });
}

function answerEvent(type: string, org: string, answerId: string, version: number, citations: readonly string[], key: string): EventEnvelope {
  const links: Link[] = citations.filter(isUrn).slice(0, 20).map((c) => ({ rel: "about", urn: c }));
  // A library proposal is not an Inbox card (ADR 0078 decision 7, amended): it waits in the library as `draft` or `needs_human`.
  const card = EventObjectData.parse({ object: { is: "document", title: type === ANSWER_EVENT_TYPES.proposed ? "Proposed answer" : "Approved answer" }, links });
  return candorEvent({ type, org, subject: { noun: "answer", id: answerId }, key, data: { answerId, version, ...card } });
}

/** An event caused by another (Company OS's commit): its cause, hop and chain, published as Candor. */
function derived(trigger: EventEnvelope, input: { type: string; org: string; subject: { noun: "answer" | "review_item"; id: string }; data: Record<string, unknown> }, key: string): EventEnvelope | null {
  const d = deriveEvent(
    trigger,
    { source: `adm://${CANDOR_APP}`, type: input.type, subject: candorUrn(input.subject.noun, input.subject.id), orgid: input.org, actortype: "system", actorid: CANDOR_APP, data: { org: input.org, ...input.data } },
    { key },
  );
  return d.ok ? d.event : null;
}

// ---- reading files ---------------------------------------------------------------------

async function readAll(body: ReadableStream<Uint8Array>, cap: number): Promise<Uint8Array | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) (out.set(c, at), (at += c.length));
  return out;
}

const XLSX_TYPES = new Set(["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]);
const CSV_TYPES = new Set(["text/csv", "text/plain", "application/csv", "text/comma-separated-values"]);

/** A questionnaire's bytes as a table: XLSX by type or by its ZIP signature, CSV by type. */
async function tableOf(bytes: Uint8Array, mediaType: string): Promise<{ ok: true; table: string[][] } | { ok: false; message: string }> {
  const type = mediaType.split(";")[0]!.trim().toLowerCase();
  if (XLSX_TYPES.has(type) || looksLikeZip(bytes)) {
    try {
      return { ok: true, table: await readXlsxTable(bytes) };
    } catch (err) {
      return { ok: false, message: err instanceof XlsxError ? `the workbook cannot be read: ${err.message}` : "the workbook cannot be read" };
    }
  }
  if (CSV_TYPES.has(type)) {
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    return { ok: true, table: parseCsv(text) };
  }
  return { ok: false, message: "a questionnaire is a CSV file or an XLSX workbook" };
}

// ---- the service -----------------------------------------------------------------------

export interface ReviewDeps {
  db: D1Database;
  drive: DrivePort;
  wallet: WalletPort;
  /** The LLM drafter (decision 13). Absent: opted-in drafting answers service_unavailable. */
  drafter?: Drafter;
  now: () => number;
}

export function createReviews(deps: ReviewDeps) {
  const { db, drive, wallet, now } = deps;

  const readReview = (org: string, id: string) => db.prepare("SELECT * FROM reviews WHERE org_id = ? AND id = ?").bind(org, id).first<ReviewRow>();
  const readItems = async (org: string, reviewId: string) =>
    (await db.prepare("SELECT * FROM review_items WHERE org_id = ? AND review_id = ? ORDER BY position").bind(org, reviewId).all<ItemRow>()).results;
  const readItem = (org: string, reviewId: string, itemId: string) => db.prepare("SELECT * FROM review_items WHERE org_id = ? AND review_id = ? AND item_id = ?").bind(org, reviewId, itemId).first<ItemRow>();
  const readAnswer = (org: string, id: string) => db.prepare("SELECT * FROM answers WHERE org_id = ? AND id = ?").bind(org, id).first<AnswerRow>();
  const readVersion = (org: string, id: string, version: number) =>
    db.prepare("SELECT answer_id, version, text, citations_json, state FROM answer_versions WHERE org_id = ? AND answer_id = ? AND version = ?").bind(org, id, version).first<VersionRow>();
  const llmOptIn = async (org: string) => ((await db.prepare("SELECT llm_opt_in FROM org_settings WHERE org_id = ?").bind(org).first<{ llm_opt_in: number }>())?.llm_opt_in ?? 0) === 1;

  /**
   * Cite or reject (decision 12): at least one citation, each resolving now. A Candor evidence record must be
   * this workspace's and not withdrawn; a Company OS record is accepted by its URN (no lookup exists yet);
   * anything else is refused.
   */
  async function resolveCitations(org: string, citations: readonly string[]): Promise<{ ok: true; citations: string[] } | { ok: false; message: string }> {
    const unique = [...new Set(citations)];
    if (!unique.length) return { ok: false, message: "an answer cites at least one Company OS document or Candor evidence record" };
    if (unique.length > MAX_CITATIONS) return { ok: false, message: `at most ${MAX_CITATIONS} citations` };
    const bad: string[] = [];
    for (const c of unique) {
      const p = parseUrn(c);
      if (p?.app === COMPANY_OS_APP) continue;
      if (p?.app === CANDOR_APP && p.kind === "evidence") {
        const id = evidenceIdOf(c);
        const r = id ? await db.prepare("SELECT status FROM evidence WHERE org_id = ? AND id = ?").bind(org, id).first<{ status: string }>() : null;
        if (r && r.status !== "withdrawn") continue;
      }
      bad.push(c.slice(0, 120));
    }
    return bad.length ? { ok: false, message: `these citations do not resolve in this workspace: ${bad.join(", ")}` } : { ok: true, citations: unique };
  }

  /** The approved library: each answer offered at its approved version. Stale and retired answers are never offered. */
  async function library(org: string): Promise<{ entries: LibraryAnswer[]; byId: Map<string, { question: string; text: string; citations: string[] }> }> {
    const { results } = await db
      .prepare(
        `SELECT a.id, a.approved_version, a.question, a.question_norm, a.section_norm, a.answer_type, v.text, v.citations_json
         FROM answers a JOIN answer_versions v ON v.org_id = a.org_id AND v.answer_id = a.id AND v.version = a.approved_version
         WHERE a.org_id = ? AND a.state = 'approved' ORDER BY a.id LIMIT 5000`,
      )
      .bind(org)
      .all<{ id: string; approved_version: number; question: string; question_norm: string; section_norm: string; answer_type: AnswerType; text: string; citations_json: string }>();
    return {
      entries: results.map((r) => ({ answerId: r.id, version: r.approved_version, questionNorm: r.question_norm, sectionNorm: r.section_norm, answerType: r.answer_type })),
      byId: new Map(results.map((r) => [r.id, { question: r.question, text: r.text, citations: citationsOf(r.citations_json) }])),
    };
  }

  async function reviewFor(caller: Principal, ref: unknown): Promise<ReviewRow | null> {
    const id = idOf("review", ref);
    return id ? readReview(caller.org, id) : null;
  }

  async function full(org: string, r: ReviewRow) {
    const items = await readItems(org, r.id);
    const applicable = applicability(items);
    return { review: reviewView(r), items: items.map((i) => itemView(i, applicable.get(i.item_id) ?? true)) };
  }

  /** After an approval: every applicable item approved moves the review to `approved`, once; otherwise it is `in_review`. */
  async function settleReview(org: string, reviewId: string): Promise<void> {
    const r = await readReview(org, reviewId);
    if (!r || !["received", "drafting", "in_review"].includes(r.state)) return;
    const items = await readItems(org, reviewId);
    const applicable = applicability(items);
    const complete = items.every((i) => i.state === "approved" || applicable.get(i.item_id) === false);
    const at = iso(now());
    if (complete) {
      const guard = { sql: "EXISTS (SELECT 1 FROM reviews WHERE org_id = ? AND id = ? AND state IN ('received', 'drafting', 'in_review'))", args: [org, reviewId] };
      await db.batch([
        enqueueIf(db, reviewEvent(REVIEW_EVENT_TYPES.approved, r, "approved", `${reviewId}:${at}`), now(), guard),
        db.prepare("UPDATE reviews SET state = 'approved', updated_at = ? WHERE org_id = ? AND id = ? AND state IN ('received', 'drafting', 'in_review')").bind(at, org, reviewId),
      ]);
    } else if (r.state === "received") {
      await db.prepare("UPDATE reviews SET state = 'in_review', updated_at = ? WHERE org_id = ? AND id = ? AND state = 'received'").bind(at, org, reviewId).run();
    }
  }

  /** An approved review some of whose applicable items are no longer approved goes back to `in_review`. */
  async function reopenIfIncomplete(org: string, reviewId: string): Promise<void> {
    const r = await readReview(org, reviewId);
    if (!r || r.state !== "approved") return;
    const items = await readItems(org, reviewId);
    const applicable = applicability(items);
    if (items.every((i) => i.state === "approved" || applicable.get(i.item_id) === false)) return;
    await db.prepare("UPDATE reviews SET state = 'in_review', updated_at = ? WHERE org_id = ? AND id = ? AND state = 'approved' AND updated_at IS ?").bind(iso(now()), org, reviewId, r.updated_at).run();
  }

  /** The statements that put a library answer in place at version 1 (or the next version of `existing`), guarded. */
  function answerStatements(
    org: string,
    a: { id: string; existing: AnswerRow | null; question: QuestionRow | { text: string; section: string; answerType: AnswerType }; text: string; citations: string[]; state: AnswerState; by: string; approvedBy: string | null },
    guard: { sql: string; args: (string | number)[] },
    at: string,
  ): { statements: D1PreparedStatement[]; version: number } {
    const version = (a.existing?.current_version ?? 0) + 1;
    const approved = a.state === "approved";
    const statements: D1PreparedStatement[] = [];
    if (!a.existing) {
      statements.push(
        db
          .prepare(
            `INSERT INTO answers (org_id, id, current_version, approved_version, state, question, question_norm, section_norm, answer_type, created_by, created_at, updated_at)
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard.sql}`,
          )
          .bind(org, a.id, version, approved ? version : null, a.state, a.question.text, normalizeText(a.question.text), normalizeText(a.question.section), a.question.answerType, a.by, at, at, ...guard.args),
      );
    } else {
      statements.push(
        db
          .prepare(`UPDATE answers SET current_version = ?, approved_version = CASE WHEN ? THEN ? ELSE approved_version END, state = ?, updated_at = ? WHERE org_id = ? AND id = ? AND current_version = ? AND ${guard.sql}`)
          .bind(version, approved ? 1 : 0, version, a.state, at, org, a.id, a.existing.current_version, ...guard.args),
      );
    }
    statements.push(
      db
        .prepare(`INSERT INTO answer_versions (org_id, answer_id, version, text, citations_json, state, created_by, approved_by, approved_at, created_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard.sql}`)
        .bind(org, a.id, version, a.text, JSON.stringify(a.citations), a.state, a.by, a.approvedBy, approved ? at : null, at, ...guard.args),
    );
    return { statements, version };
  }

  /** The drafting run itself, once `draft` holds the review's claim (`claimAt`). Ends the claim in its own batch. */
  async function draftClaimed(caller: Principal, r: ReviewRow, useDrafter: boolean, claimAt: string, after: ReviewState): Promise<Outcome<{ review: Review; items: ReviewItem[]; drafted: number; needsHuman: number }>> {
    const items = (await readItems(caller.org, r.id)).filter((i) => i.state === "open" || i.state === "needs_human");
    const lib = await library(caller.org);
    const runId = randomBase62(12);
    const at = iso(now());
    const statements: D1PreparedStatement[] = [];
    // Where each item's UPDATE sits in the batch, and what it would make the item: the counts answered are of what applied.
    const updates: { index: number; state: ItemState; itemId: string }[] = [];
    const left: ItemRow[] = [];
    // Every write of the run holds only while the review is still open: an archive or a submission that lands while a
    // drafter call is out leaves the review as it was left, its cards closed and nothing charged.
    const reviewOpen = "EXISTS (SELECT 1 FROM reviews WHERE org_id = ? AND id = ? AND state IN ('received', 'drafting', 'in_review', 'approved'))";
    const itemGuard = (i: ItemRow) => ({
      sql: `EXISTS (SELECT 1 FROM review_items WHERE org_id = ? AND item_id = ? AND state = ? AND updated_at IS ?) AND ${reviewOpen}`,
      args: [i.org_id, i.item_id, i.state, i.updated_at as string, r.org_id, r.id],
    });
    const setItem = (i: ItemRow, to: { state: ItemState; draft: string | null; citations: string[]; answerId: string | null; answerVersion: number | null; draftedBy: ItemRow["drafted_by"]; reason: ItemRow["reason"] }) => {
      const g = itemGuard(i);
      // Only a change of draft or state opens (or re-opens) the item's card.
      if (to.state !== i.state || to.draft !== i.draft) statements.push(enqueueIf(db, itemEvent(REVIEW_ITEM_EVENT_TYPES.proposed, i.org_id, i.review_id, i.item_id, "open", `${i.item_id}:${runId}`, to.answerId, to.citations), now(), g));
      statements.push(
        db
          .prepare(`UPDATE review_items SET state = ?, draft = ?, citations_json = ?, answer_id = ?, answer_version = ?, drafted_by = ?, reason = ?, updated_at = ? WHERE org_id = ? AND item_id = ? AND state = ? AND updated_at IS ? AND ${reviewOpen}`)
          .bind(to.state, to.draft, JSON.stringify(to.citations), to.answerId, to.answerVersion, to.draftedBy, to.reason, at, i.org_id, i.item_id, i.state, i.updated_at, r.org_id, r.id),
      );
      updates.push({ index: statements.length - 1, state: to.state, itemId: i.item_id });
    };

    for (const i of items) {
      const q = questionOf(i);
      const m = matchQuestion(q, lib.entries);
      const a = m ? lib.byId.get(m.answerId) : undefined;
      if (!m || !a) {
        left.push(i);
        continue;
      }
      // Cite or reject for the matcher too: an approved answer whose citations no longer resolve (withdrawn evidence) is not offered as approvable.
      const cited = await resolveCitations(caller.org, a.citations);
      if (cited.ok) setItem(i, { state: "drafted", draft: a.text, citations: cited.citations, answerId: m.answerId, answerVersion: m.version, draftedBy: "matcher", reason: null });
      else setItem(i, { state: "needs_human", draft: a.text, citations: a.citations, answerId: null, answerVersion: null, draftedBy: "matcher", reason: "uncited" });
    }

    let hold: { holdId: string; key: string; asked: number } | null = null;
    const forDrafter = useDrafter ? left.slice(0, DRAFT_LIMITS.questions) : [];
    const draftedByLlm: string[] = [];
    let receipt: string | null = null;
    if (forDrafter.length) {
      const key = `${METERS.answerDraft}:${r.id}:${runId}`;
      const agentId = caller.kind === "agent" ? caller.id : null;
      const held = await wallet.hold({ org: caller.org, idempotencyKey: `${key}.hold`, meter: METERS.answerDraft, micros: PRICES[METERS.answerDraft] * forDrafter.length, agentId });
      if (!held.ok && held.refused) return billingRefused(held.status, held.body);
      if (!held.ok) return fail("billing_unavailable", "billing did not answer; LLM drafting waits for it");
      hold = { holdId: held.holdId, key, asked: forDrafter.length };
      const questions: DraftQuestion[] = forDrafter.map((i) => {
        const q = questionOf(i);
        return { itemId: i.item_id, section: q.section, text: q.text, answerType: q.answerType, ...(q.options ? { options: q.options } : {}) };
      });
      const sources = [...lib.byId.entries()].slice(0, DRAFT_LIMITS.library).map(([answerId, v]) => ({ answerId, version: lib.entries.find((e) => e.answerId === answerId)!.version, question: v.question, text: v.text, citations: v.citations }));
      const out = await deps.drafter!.draft({ org: caller.org, reviewId: r.id, questions, library: sources });
      if (!out.ok) {
        await wallet.settle({ org: caller.org, holdId: held.holdId, idempotencyKey: `${key}.capture`, meter: METERS.answerDraft, micros: 0 }).catch((err) => log.warn("releasing a drafting hold failed", errorFields(err)));
        return fail("service_unavailable", out.message);
      }
      receipt = out.receipt;
      const byItem = new Map(out.drafts.map((d) => [d.itemId, d]));
      for (const i of forDrafter) {
        const d = byItem.get(i.item_id);
        if (!d) continue;
        draftedByLlm.push(i.item_id);
        const cited = await resolveCitations(caller.org, d.citations);
        // An uncited or unresolvable draft is kept for a person to finish, never offered as approvable.
        setItem(i, cited.ok ? { state: "drafted", draft: d.text, citations: cited.citations, answerId: null, answerVersion: null, draftedBy: "drafter", reason: null } : { state: "needs_human", draft: d.text, citations: d.citations, answerId: null, answerVersion: null, draftedBy: "drafter", reason: "uncited" });
      }
    }
    for (const i of left) {
      if (draftedByLlm.includes(i.item_id)) continue;
      if (i.state === "needs_human") continue;
      setItem(i, { state: "needs_human", draft: null, citations: [], answerId: null, answerVersion: null, draftedBy: null, reason: "no_match" });
    }

    // Recorded as not yet taken: marked sent only once the capture succeeds. If the capture fails, the hold lapses
    // (15 minutes) and the drain charges the same key through usage instead, so the charge is neither lost nor taken
    // twice. The claim keeps a second run of this review from drafting (and charging for) the same items meanwhile.
    const captureKey = hold ? `${hold.key}.capture` : "";
    // The quantity is what applied, counted in the batch after the item writes: a draft dropped because a person (or a
    // proposal) changed the item meanwhile, or because the review closed, is not charged.
    if (hold && draftedByLlm.length) {
      statements.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO meter_outbox (org_id, idempotency_key, meter, quantity, micros, agent_id, created_at, sent_at, attempts, next_at)
             SELECT ?, ?, ?, n, n * ?, ?, ?, NULL, 0, ? FROM (SELECT count(*) AS n FROM review_items WHERE org_id = ? AND item_id IN (SELECT value FROM json_each(?)) AND drafted_by = 'drafter' AND updated_at = ?) WHERE n > 0`,
          )
          .bind(caller.org, captureKey, METERS.answerDraft, PRICES[METERS.answerDraft], caller.kind === "agent" ? caller.id : null, iso(now()), iso(now() + HOLD_LAPSE_MS), caller.org, JSON.stringify(draftedByLlm), at),
      );
    }
    const planned = { drafted: updates.filter((u) => u.state === "drafted").length, needsHuman: updates.filter((u) => u.state !== "drafted").length };
    const reviewGuard = { sql: "EXISTS (SELECT 1 FROM reviews WHERE org_id = ? AND id = ? AND state IN ('received', 'drafting', 'in_review', 'approved'))", args: [r.org_id, r.id] };
    statements.push(enqueueIf(db, reviewEvent(REVIEW_EVENT_TYPES.drafted, r, "in_review", `${r.id}:${runId}`, planned), now(), reviewGuard));
    // The claim ends here: back to where the review stood (in review, or approved), unless a person's approval moved it meanwhile.
    statements.push(db.prepare("UPDATE reviews SET state = ?, updated_at = ? WHERE org_id = ? AND id = ? AND state = 'drafting' AND updated_at = ?").bind(after, at, r.org_id, r.id, claimAt));
    const releaseIndex = statements.length - 1;
    const results = await db.batch(statements);
    const applied = updates.filter((u) => ((results[u.index] as D1Result).meta.changes ?? 0) > 0);
    const drafted = applied.filter((u) => u.state === "drafted").length;
    const needsHuman = applied.length - drafted;
    const charged = applied.filter((u) => draftedByLlm.includes(u.itemId)).length;
    // The claim ended with the state the review had before it; if a Company OS commit sent an approved item back
    // meanwhile, an approved review is not approved any more.
    if (after === "approved" && ((results[releaseIndex] as D1Result).meta.changes ?? 0) > 0) await reopenIfIncomplete(caller.org, r.id);
    if (hold) {
      // Capture what was drafted, release the rest. A capture billing does not take lapses with the hold, and the
      // meter outbox row recorded above stays unsent, so the drain charges it later.
      try {
        await wallet.settle({ org: caller.org, holdId: hold.holdId, idempotencyKey: captureKey, meter: METERS.answerDraft, micros: PRICES[METERS.answerDraft] * charged });
        if (charged) await meterSentStatement(db, caller.org, captureKey, now()).run();
      } catch (err) {
        log.warn("settling a drafting hold failed; the charge waits in the meter outbox", { orgId: caller.org, reviewId: r.id, ...errorFields(err) });
      }
    }
    if (receipt) log.info("drafted through the gateway", { orgId: caller.org, reviewId: r.id, receipt });
    const now2 = await readReview(caller.org, r.id);
    return ok({ ...(await full(caller.org, now2!)), drafted, needsHuman });
  }

  const service = {
    // ---- reviews -------------------------------------------------------------------

    /**
     * Import a questionnaire from Candor's app space in Drive: an owner or admin, or an agent under the
     * workspace's policy. The whole file is read and checked first; a file with any problem imports nothing.
     * `candor.review` is charged before anything is written, and a refusal passes through unchanged.
     */
    async import(caller: Principal, body: unknown): Promise<Outcome<{ review: Review; problems: never[] }>> {
      if (caller.kind === "app" || (caller.kind === "person" && !isAdmin(caller))) return fail(caller.kind === "app" ? "person_required" : "forbidden", "an owner or admin, or an agent under the workspace's policy, imports a review");
      const b = ImportReview.safeParse(body);
      if (!b.success) return fail("invalid_request", issues(b.error));
      const fileId = fileIdOf(b.data.sourceDriveUrn);
      if (!fileId) return fail("invalid_request", "sourceDriveUrn: a file URN from Admetos Files (urn:admetos:drive:file:fil_...)");
      const f = await drive.file(caller.org, fileId);
      if (!f.ok) return f.code === "unavailable" ? fail("drive_unavailable", "Admetos Files did not respond. Try again.") : fail("file_not_ready", "Check that the item is in Candor's space in Admetos Files and has passed its safety scan.");
      if (!f.value.inCandorSpace || f.value.scan !== "clean" || f.value.trashed) return fail("file_not_ready", "Check that the item is in Candor's space in Admetos Files and has passed its safety scan.");
      // Evidence lives in the same app space. Importing an evidence file (or a watermarked copy of one) would hand its
      // cells to whoever reads the review, past the grants, the NDA and the disclosure log: a questionnaire is never evidence.
      const isEvidence = await db
        .prepare("SELECT 1 AS hit FROM evidence WHERE org_id = ?1 AND drive_urn = ?2 UNION ALL SELECT 1 FROM renditions WHERE org_id = ?1 AND drive_urn = ?2 LIMIT 1")
        .bind(caller.org, f.value.urn)
        .first();
      if (isEvidence) return fail("invalid_request", "sourceDriveUrn: that file is security evidence, not a questionnaire; upload the customer's questionnaire on its own");
      const clientKey = b.data.idempotencyKey ?? null;
      if (clientKey) {
        const replay = await db.prepare("SELECT * FROM reviews WHERE org_id = ? AND idempotency_key = ?").bind(caller.org, clientKey).first<ReviewRow>();
        if (replay) return replay.source_drive_urn === f.value.urn ? ok({ review: reviewView(replay), problems: [] }) : fail("invalid_request", "idempotencyKey: already used for another import");
      }
      if (f.value.bytes > QUESTIONNAIRE_LIMITS.bytes) return fail("invalid_request", `a questionnaire is at most ${QUESTIONNAIRE_LIMITS.bytes} bytes`);
      const read = await drive.read(caller.org, fileId, f.value.versionId);
      if (!read.ok) return read.code === "unavailable" ? fail("drive_unavailable", "Admetos Files did not respond. Try again.") : fail("file_not_ready", "the file could not be read from Candor's space");
      const bytes = await readAll(read.value.body, QUESTIONNAIRE_LIMITS.bytes);
      if (!bytes) return fail("invalid_request", `a questionnaire is at most ${QUESTIONNAIRE_LIMITS.bytes} bytes`);
      const table = await tableOf(bytes, read.value.mediaType || f.value.mediaType);
      if (!table.ok) return fail("invalid_request", table.message);
      const { rows, problems } = rowsFromTable(table.table);
      if (problems.length) return fail("invalid_request", problems.slice(0, 10).map((p) => `row ${p.row}: ${p.message}`).join("; ") + (problems.length > 10 ? `; and ${problems.length - 10} more` : ""));

      const reviewId = newId("review");
      // The charge's key names this import (specs/candor.md "Money"): the caller's key when it gave one, so a retry or a
      // race under it is one charge and (by the unique key on reviews) one review; else the new review's own id.
      const key = clientKey ? `${METERS.review}:${(await sha256Hex(`${caller.org}/${clientKey}`)).slice(0, 40)}` : `${METERS.review}:${reviewId}`;
      const agentId = caller.kind === "agent" ? caller.id : null;
      const charged = await wallet.charge({ org: caller.org, idempotencyKey: key, meter: METERS.review, micros: PRICES[METERS.review], quantity: 1, agentId });
      if (!charged.ok && charged.refused) return billingRefused(charged.status, charged.body);
      if (!charged.ok) log.warn("billing did not answer; the review charge waits in the meter outbox", { orgId: caller.org, reviewId });

      const at = iso(now());
      const row: ReviewRow = {
        org_id: caller.org,
        id: reviewId,
        idempotency_key: clientKey,
        scalar_org_urn: b.data.scalarOrgUrn ?? null,
        deal_urn: b.data.dealUrn ?? null,
        source_drive_urn: f.value.urn,
        source_version_id: f.value.versionId,
        recipient_domain: b.data.recipientDomain ?? null,
        state: "received",
        item_count: rows.length,
        created_by: caller.id,
        created_at: at,
        submitted_at: null,
        submitted_by: null,
        archived_at: null,
        updated_at: at,
      };
      const statements: D1PreparedStatement[] = [
        db
          .prepare(
            `INSERT INTO reviews (org_id, id, idempotency_key, scalar_org_urn, deal_urn, source_drive_urn, source_version_id, recipient_domain, state, item_count, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'received', ?, ?, ?, ?)`,
          )
          .bind(row.org_id, row.id, clientKey, row.scalar_org_urn, row.deal_urn, row.source_drive_urn, row.source_version_id, row.recipient_domain, row.item_count, row.created_by, at, at),
        meterStatement(db, { org: caller.org, key, meter: METERS.review, quantity: 1, agentId }, now(), charged.ok),
        enqueue(db, reviewEvent(REVIEW_EVENT_TYPES.received, row, "received", reviewId), now()),
      ];
      rows.forEach((q, position) => {
        statements.push(
          db
            .prepare("INSERT INTO review_items (org_id, review_id, item_id, question_json, citations_json, state, position, updated_at) VALUES (?, ?, ?, ?, '[]', 'open', ?, ?)")
            .bind(caller.org, reviewId, newId("review_item"), JSON.stringify(q), position, at),
        );
      });
      try {
        await db.batch(statements);
      } catch (err) {
        // Another import under the same key committed first: its review is this one's answer, under the one charge.
        const winner = clientKey ? await db.prepare("SELECT * FROM reviews WHERE org_id = ? AND idempotency_key = ?").bind(caller.org, clientKey).first<ReviewRow>() : null;
        if (winner) return ok({ review: reviewView(winner), problems: [] });
        throw err;
      }
      return ok({ review: reviewView(row), problems: [] });
    },

    /** Any member, or an agent: reviews, newest first. */
    async list(caller: Principal, query: unknown): Promise<Outcome<{ reviews: Review[]; cursor: string | null }>> {
      if (caller.kind === "app") return fail("person_required", "reviews are for the workspace's people and agents");
      const q = ListReviews.safeParse(query ?? {});
      if (!q.success) return fail("invalid_request", issues(q.error));
      const limit = q.data.limit ?? PAGE;
      const where = ["org_id = ?"];
      const args: (string | number)[] = [caller.org];
      if (q.data.state) (where.push("state = ?"), args.push(q.data.state));
      if (q.data.cursor) {
        const m = /^([0-9T:.\-Z]{20,30})~(rev_[0-9A-Za-z]{22})$/.exec(q.data.cursor);
        if (!m) return fail("invalid_request", "cursor: not one this list gave");
        where.push("(created_at < ? OR (created_at = ? AND id < ?))");
        args.push(m[1]!, m[1]!, m[2]!);
      }
      const { results } = await db.prepare(`SELECT * FROM reviews WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`).bind(...args, limit + 1).all<ReviewRow>();
      const page = results.slice(0, limit);
      const last = page[page.length - 1];
      return ok({ reviews: page.map(reviewView), cursor: results.length > limit && last ? `${last.created_at}~${last.id}` : null });
    },

    /** Any member, or an agent: one review with its items. The questions are the counterparty's words. */
    async get(caller: Principal, ref: unknown): Promise<Outcome<{ review: Review; items: ReviewItem[] }>> {
      if (caller.kind === "app") return fail("person_required", "reviews are for the workspace's people and agents");
      const r = await reviewFor(caller, ref);
      return r ? ok(await full(caller.org, r)) : fail("not_found", "no such review");
    },

    /**
     * Draft what is not drafted yet: the matcher for every open item, then, when asked and the workspace opted
     * in, the LLM drafter for what the matcher left. Any member, or an agent. Nothing is approved here.
     */
    async draft(caller: Principal, ref: unknown, body: unknown): Promise<Outcome<{ review: Review; items: ReviewItem[]; drafted: number; needsHuman: number }>> {
      if (caller.kind === "app") return fail("person_required", "reviews are drafted by the workspace's people and agents");
      const b = DraftBody.safeParse(body ?? {});
      if (!b.success) return fail("invalid_request", issues(b.error));
      const r = await reviewFor(caller, ref);
      if (!r) return fail("not_found", "no such review");
      if (!OPEN_STATES.includes(r.state)) return fail("conflict", `the review is ${r.state}`);
      const useDrafter = b.data.useDrafter === true;
      if (useDrafter && !(await llmOptIn(caller.org))) return fail("drafting_disabled", "LLM drafting is off for this workspace; an owner or admin turns it on in settings");
      if (useDrafter && !deps.drafter) return fail("service_unavailable", "no drafting agent is set up for Candor yet");

      // One drafting run per review at a time: the run claims the review (`drafting`) before it reads the items, holds
      // money or calls the drafter, so a double click or a retry is refused rather than drafted and charged twice. A
      // claim a crashed run left behind lapses after DRAFT_LEASE_MS.
      const claimAt = iso(now());
      const claimed = await db
        .prepare("UPDATE reviews SET state = 'drafting', updated_at = ? WHERE org_id = ? AND id = ? AND (state IN ('received', 'in_review', 'approved') OR (state = 'drafting' AND updated_at < ?))")
        .bind(claimAt, r.org_id, r.id, iso(now() - DRAFT_LEASE_MS))
        .run();
      if (!claimed.meta.changes) return fail("conflict", "the review is being drafted; try again when that run ends");
      const settled: ReviewState = r.state === "approved" ? "approved" : r.state === "received" ? "received" : "in_review";
      const release = async () => {
        await db.prepare("UPDATE reviews SET state = ?, updated_at = ? WHERE org_id = ? AND id = ? AND state = 'drafting' AND updated_at = ?").bind(settled, iso(now()), r.org_id, r.id, claimAt).run();
      };
      try {
        const out = await draftClaimed(caller, r, useDrafter, claimAt, settled === "received" ? "in_review" : settled);
        if (!out.ok) await release();
        return out;
      } catch (err) {
        await release();
        throw err;
      }
    },

    /**
     * A person approves one item (decision 7): the draft as it stands, or their own text and citations. Cite or
     * reject. The approved statement joins the library: the matched answer when the text and citations are
     * exactly its own, otherwise a new answer for this question. At most once per item.
     */
    async approveItem(caller: Principal, reviewRef: unknown, itemRef: unknown, body: unknown): Promise<Outcome<{ item: ReviewItem; answer: { id: string; urn: string; version: number } }>> {
      if (caller.kind !== "person") return fail("person_required", "a person approves every answer");
      if (!isAdmin(caller)) return fail("forbidden", "an owner or admin approves answers");
      const b = ApproveItem.safeParse(body ?? {});
      if (!b.success) return fail("invalid_request", issues(b.error));
      const r = await reviewFor(caller, reviewRef);
      if (!r) return fail("not_found", "no such review");
      const itemId = idOf("review_item", itemRef);
      const i = itemId ? await readItem(caller.org, r.id, itemId) : null;
      if (!i) return fail("not_found", "no such item");
      if (!OPEN_STATES.includes(r.state)) return fail("conflict", `the review is ${r.state}`);
      if (i.state === "approved") return fail("conflict", "that item is already approved");
      // Whatever the server holds is not necessarily what the person saw: an agent may have proposed a new draft since.
      // Anything taken from the stored item needs the version they saw; their own text and citations need nothing more.
      const ownStatement = b.data.text !== undefined && b.data.citations !== undefined;
      if (!ownStatement && b.data.seen === undefined) return fail("invalid_request", "seen: approving the draft as it stands needs the item's version as you saw it");
      if (b.data.seen !== undefined && b.data.seen !== (i.updated_at ?? "")) return fail("conflict", "the item changed since you saw it; read it again");
      const q = questionOf(i);
      const text = (b.data.text ?? i.draft ?? "").trim();
      if (!text) return fail("invalid_request", "text: nothing is drafted for this item; write the answer");
      if (!fitsType(q, text)) return fail("invalid_request", q.answerType === "yes_no" ? "text: a yes/no question is answered starting with Yes or No" : `text: one of ${(q.options ?? []).join(", ")}`);
      const cited = await resolveCitations(caller.org, b.data.citations ?? citationsOf(i.citations_json));
      if (!cited.ok) return fail("uncited", cited.message);

      const at = iso(now());
      // The item exactly as read: a Company OS commit that sent it back as stale, or a proposal that replaced its draft,
      // between the read and this batch makes the approval a conflict rather than approving what the person did not see.
      const guard = {
        sql: "EXISTS (SELECT 1 FROM review_items WHERE org_id = ? AND item_id = ? AND state = ? AND updated_at IS ? AND state <> 'approved') AND EXISTS (SELECT 1 FROM reviews WHERE org_id = ? AND id = ? AND state IN ('received', 'drafting', 'in_review', 'approved'))",
        args: [caller.org, i.item_id, i.state, i.updated_at as string, caller.org, r.id] as (string | number)[],
      };
      const statements: D1PreparedStatement[] = [];
      // Reuse the matched answer only when the statement is exactly its own; otherwise this question gets its own.
      let answer: { id: string; version: number } | null = null;
      if (i.answer_id) {
        const a = await readAnswer(caller.org, i.answer_id);
        const v = a?.approved_version ? await readVersion(caller.org, a.id, a.approved_version) : null;
        if (a && a.state === "approved" && v && v.text === text && JSON.stringify([...citationsOf(v.citations_json)].sort()) === JSON.stringify([...cited.citations].sort())) answer = { id: a.id, version: v.version };
      }
      if (!answer) {
        const id = newId("answer");
        const made = answerStatements(caller.org, { id, existing: null, question: q, text, citations: cited.citations, state: "approved", by: caller.id, approvedBy: caller.id }, guard, at);
        statements.push(enqueueIf(db, answerEvent(ANSWER_EVENT_TYPES.approved, caller.org, id, made.version, cited.citations, `${id}:${made.version}`), now(), guard), ...made.statements);
        answer = { id, version: made.version };
      }
      const draftedBy = text === i.draft && b.data.citations === undefined ? (i.drafted_by ?? "person") : "person";
      statements.push(
        // Keyed per approval: an item can be approved again after Company OS sends it back, and that card must close too.
        enqueueIf(db, itemEvent(REVIEW_ITEM_EVENT_TYPES.approved, caller.org, r.id, i.item_id, "done", `${i.item_id}:${at}`, answer.id, cited.citations), now(), guard),
        db
          .prepare(
            `UPDATE review_items SET state = 'approved', draft = ?, citations_json = ?, answer_id = ?, answer_version = ?, drafted_by = ?, reason = NULL, approved_by = ?, approved_at = ?, updated_at = ?
             WHERE org_id = ? AND item_id = ? AND state = ? AND updated_at IS ? AND state <> 'approved' AND EXISTS (SELECT 1 FROM reviews WHERE org_id = ? AND id = ? AND state IN ('received', 'drafting', 'in_review', 'approved'))`,
          )
          .bind(text, JSON.stringify(cited.citations), answer.id, answer.version, draftedBy, caller.id, at, at, caller.org, i.item_id, i.state, i.updated_at, caller.org, r.id),
      );
      const results = await db.batch(statements);
      if (!(results[results.length - 1] as D1Result).meta.changes) return fail("conflict", "the item or its review changed meanwhile");
      await settleReview(caller.org, r.id);
      const after = await readItems(caller.org, r.id);
      const applicable = applicability(after);
      const mine = after.find((x) => x.item_id === i.item_id)!;
      return ok({ item: itemView(mine, applicable.get(mine.item_id) ?? true), answer: { id: answer.id, urn: candorUrn("answer", answer.id), version: answer.version } });
    },

    /**
     * Submit (decision 7): a person, once, only when every item that applies is approved and every citation
     * still resolves. Logged in the disclosure log with the state change, in one batch. The facts a tool call
     * states (the recipient's domain, the item count) must be the review's own.
     */
    async submit(caller: Principal, ref: unknown, body: unknown, receipt: string | null = null): Promise<Outcome<{ review: Review }>> {
      if (caller.kind !== "person") return fail("person_required", "a person submits a review");
      if (!isAdmin(caller)) return fail("forbidden", "an owner or admin submits a review");
      const b = SubmitBody.safeParse(body ?? {});
      if (!b.success) return fail("invalid_request", issues(b.error));
      const r = await reviewFor(caller, ref);
      if (!r) return fail("not_found", "no such review");
      if (r.state === "submitted") return fail("conflict", "the review was already submitted");
      if (r.state === "archived") return fail("conflict", "the review is archived");
      if (b.data.recipientDomain !== undefined && r.recipient_domain === null) return fail("invalid_request", "recipientDomain: the review names no recipient domain yet; an owner or admin sets it on the review first");
      if (b.data.recipientDomain !== undefined && b.data.recipientDomain !== r.recipient_domain) return fail("invalid_request", "recipientDomain: not the review's");
      if (b.data.itemCount !== undefined && b.data.itemCount !== r.item_count) return fail("invalid_request", "itemCount: not the review's");
      const items = await readItems(caller.org, r.id);
      const applicable = applicability(items);
      const missing = items.filter((i) => i.state !== "approved" && applicable.get(i.item_id) !== false);
      if (missing.length) return fail("review_incomplete", `${missing.length} of ${items.length} items still need a person's approval`);
      const approved = items.filter((i) => i.state === "approved" && applicable.get(i.item_id) !== false);
      for (const i of approved) {
        const cited = await resolveCitations(caller.org, citationsOf(i.citations_json));
        if (!cited.ok) return fail("uncited", `row ${questionOf(i).sourceRow}: ${cited.message}`);
      }
      const at = iso(now());
      // What was checked above must still hold when the submission commits: every item exactly as read (state and
      // updated_at), and every cited evidence record not withdrawn. A Company OS commit, a withdrawal or a retire in
      // between makes the guard fail and nothing is submitted.
      const seen = JSON.stringify(items.map((i) => [i.item_id, i.state, i.updated_at]));
      const evidenceCited = JSON.stringify([...new Set(approved.flatMap((i) => citationsOf(i.citations_json)).map((c) => evidenceIdOf(c)).filter((x): x is string => Boolean(x)))]);
      const guard = {
        sql: `EXISTS (SELECT 1 FROM reviews WHERE org_id = ? AND id = ? AND state IN ('received', 'drafting', 'in_review', 'approved') AND recipient_domain IS ?)
          AND (SELECT count(*) FROM review_items WHERE org_id = ? AND review_id = ?) = ?
          AND (SELECT count(*) FROM review_items ri JOIN json_each(?) j ON ri.item_id = json_extract(j.value, '$[0]') AND ri.state = json_extract(j.value, '$[1]') AND ri.updated_at IS json_extract(j.value, '$[2]') WHERE ri.org_id = ? AND ri.review_id = ?) = ?
          AND NOT EXISTS (SELECT 1 FROM json_each(?) c WHERE NOT EXISTS (SELECT 1 FROM evidence e WHERE e.org_id = ? AND e.id = c.value AND e.status <> 'withdrawn'))`,
        args: [caller.org, r.id, r.recipient_domain as string, caller.org, r.id, items.length, seen, caller.org, r.id, items.length, evidenceCited, caller.org] as (string | number)[],
      };
      const appended = await appendLog(
        db,
        caller.org,
        { action: "review.submitted", actor: actorOf(caller), subject: candorUrn("review", r.id), data: { items: r.item_count, answered: approved.length } },
        {
          now: now(),
          guard,
          ...(receipt ? { receiptId: receipt } : {}),
          with: [
            enqueueIf(db, reviewEvent(REVIEW_EVENT_TYPES.submitted, r, "submitted", r.id), now(), guard),
            db.prepare(`UPDATE reviews SET state = 'submitted', submitted_at = ?, submitted_by = ?, updated_at = ? WHERE org_id = ? AND id = ? AND ${guard.sql}`).bind(at, caller.id, at, caller.org, r.id, ...guard.args),
          ],
        },
      );
      if (!appended.appended) return fail("conflict", "the review changed meanwhile");
      return ok({ review: reviewView((await readReview(caller.org, r.id))!) });
    },

    /**
     * An owner or admin, as a person, names (or corrects) the customer's domain a review will be submitted to, until
     * it is submitted. The `review_submit` tool states it as a policy fact, which must be the review's own.
     */
    async setRecipient(caller: Principal, ref: unknown, body: unknown): Promise<Outcome<{ review: Review }>> {
      if (caller.kind !== "person") return fail("person_required", "a person names a review's recipient");
      if (!isAdmin(caller)) return fail("forbidden", "an owner or admin names a review's recipient");
      const b = SetRecipient.safeParse(body ?? {});
      if (!b.success) return fail("invalid_request", issues(b.error));
      const r = await reviewFor(caller, ref);
      if (!r) return fail("not_found", "no such review");
      if (!OPEN_STATES.includes(r.state)) return fail("conflict", `the review is ${r.state}`);
      const done = await db
        .prepare("UPDATE reviews SET recipient_domain = ?, updated_at = ? WHERE org_id = ? AND id = ? AND state IN ('received', 'drafting', 'in_review', 'approved')")
        .bind(b.data.recipientDomain, iso(now()), caller.org, r.id)
        .run();
      if (!done.meta.changes) return fail("conflict", "the review changed meanwhile");
      return ok({ review: reviewView((await readReview(caller.org, r.id))!) });
    },

    /** Archive a review that was not submitted (the inverse of an import): an owner or admin, or an agent. */
    async archive(caller: Principal, ref: unknown): Promise<Outcome<{ review: Review }>> {
      if (caller.kind === "app" || (caller.kind === "person" && !isAdmin(caller))) return fail(caller.kind === "app" ? "person_required" : "forbidden", "an owner or admin, or an agent under the workspace's policy, archives a review");
      const r = await reviewFor(caller, ref);
      if (!r) return fail("not_found", "no such review");
      if (r.state === "submitted") return fail("conflict", "a submitted review stays as it was submitted");
      if (r.state !== "archived") {
        const at = iso(now());
        const guard = { sql: "EXISTS (SELECT 1 FROM reviews WHERE org_id = ? AND id = ? AND state IN ('received', 'drafting', 'in_review', 'approved'))", args: [caller.org, r.id] as (string | number)[] };
        const open = (await readItems(caller.org, r.id)).filter((i) => i.state === "drafted" || i.state === "needs_human");
        await db.batch([
          ...open.map((i) => enqueueIf(db, itemEvent(REVIEW_ITEM_EVENT_TYPES.canceled, caller.org, r.id, i.item_id, "canceled", `${i.item_id}:archived`), now(), guard)),
          enqueueIf(db, reviewEvent(REVIEW_EVENT_TYPES.archived, r, "archived", r.id), now(), guard),
          db.prepare("UPDATE reviews SET state = 'archived', archived_at = ?, updated_at = ? WHERE org_id = ? AND id = ? AND state IN ('received', 'drafting', 'in_review', 'approved')").bind(at, at, caller.org, r.id),
        ]);
      }
      return ok({ review: reviewView((await readReview(caller.org, r.id))!) });
    },

    /** Any member: the review's answers as CSV, to send back to the customer. Cells that would start a formula are neutralised. */
    async exportCsv(caller: Principal, ref: unknown): Promise<Outcome<string>> {
      if (caller.kind !== "person") return fail("person_required", "a person exports a review");
      const r = await reviewFor(caller, ref);
      if (!r) return fail("not_found", "no such review");
      const items = await readItems(caller.org, r.id);
      const applicable = applicability(items);
      const lines = [["id", "section", "question", "answer", "citations", "state"]];
      for (const i of items) {
        const q = questionOf(i);
        const state = applicable.get(i.item_id) === false ? "not_applicable" : i.state;
        lines.push([q.id, q.section, q.text, i.state === "approved" ? (i.draft ?? "") : "", i.state === "approved" ? citationsOf(i.citations_json).join(" ") : "", state]);
      }
      return ok(lines.map((l) => l.map(csvCell).join(",")).join("\r\n") + "\r\n");
    },

    // ---- answers -------------------------------------------------------------------

    /** Any member: the library, with each answer's current version. */
    async listAnswers(caller: Principal, query: unknown): Promise<Outcome<{ answers: Answer[] }>> {
      if (caller.kind === "app") return fail("person_required", "answers are for the workspace's people and agents");
      const q = ListAnswers.safeParse(query ?? {});
      if (!q.success) return fail("invalid_request", issues(q.error));
      const where = ["a.org_id = ?"];
      const args: (string | number)[] = [caller.org];
      if (q.data.state) (where.push("a.state = ?"), args.push(q.data.state));
      if (q.data.q) (where.push("a.question_norm LIKE ? ESCAPE '\\'"), args.push(`%${normalizeText(q.data.q).replace(/[\\%_]/g, (m) => `\\${m}`)}%`));
      const { results } = await db
        .prepare(
          `SELECT a.*, v.text, v.citations_json FROM answers a JOIN answer_versions v ON v.org_id = a.org_id AND v.answer_id = a.id AND v.version = a.current_version
           WHERE ${where.join(" AND ")} ORDER BY a.updated_at DESC, a.id LIMIT 200`,
        )
        .bind(...args)
        .all<AnswerRow & { text: string; citations_json: string }>();
      return ok({ answers: results.map((r) => ({ id: r.id, urn: candorUrn("answer", r.id), state: r.state, question: r.question, answerType: r.answer_type, version: r.current_version, approvedVersion: r.approved_version, text: r.text, citations: citationsOf(r.citations_json) })) });
    },

    /** Approved answers only, ranked by how alike their question is to the query (the matcher's measure). */
    async searchAnswers(caller: Principal, query: unknown, limit: unknown): Promise<Outcome<{ answers: (Answer & { score: number })[] }>> {
      if (caller.kind === "app") return fail("person_required", "answers are for the workspace's people and agents");
      if (typeof query !== "string" || !query.trim() || query.length > 4000) return fail("invalid_request", "query: the question to look for");
      const n = limit === undefined ? 10 : Number(limit);
      if (!Number.isInteger(n) || n < 1 || n > 50) return fail("invalid_request", "limit: 1 to 50");
      const lib = await library(caller.org);
      const target = { textNorm: normalizeText(query), sectionNorm: "" };
      const ranked = lib.entries
        .map((e) => ({ e, score: similarity(target, e) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || (a.e.answerId < b.e.answerId ? -1 : 1))
        .slice(0, n);
      return ok({
        answers: ranked.map(({ e, score }) => {
          const v = lib.byId.get(e.answerId)!;
          return { id: e.answerId, urn: candorUrn("answer", e.answerId), state: "approved" as const, question: v.question, answerType: e.answerType, version: e.version, approvedVersion: e.version, text: v.text, citations: v.citations, score };
        }),
      });
    },

    /**
     * Propose an answer: onto a review's item (a draft for a person to approve), or as a new library answer
     * waiting for approval. Never approves. An agent drafting onto a review's question is LLM drafting, so it
     * needs the workspace's opt-in. An uncited proposal is kept as `needs_human`.
     */
    async propose(caller: Principal, body: unknown): Promise<Outcome<{ item?: ReviewItem; answer?: Answer }>> {
      if (caller.kind === "app") return fail("person_required", "answers are proposed by the workspace's people and agents");
      const b = ProposeAnswer.safeParse(body);
      if (!b.success) return fail("invalid_request", issues(b.error));
      const cited = await resolveCitations(caller.org, b.data.citations);
      const at = iso(now());
      const by = caller.kind === "agent" ? "agent" : "person";

      if (b.data.review !== undefined) {
        if (caller.kind === "agent" && !(await llmOptIn(caller.org))) return fail("drafting_disabled", "drafting by an agent is off for this workspace; an owner or admin turns it on in settings");
        const r = await reviewFor(caller, b.data.review);
        if (!r) return fail("not_found", "no such review");
        const itemId = idOf("review_item", b.data.item);
        const i = itemId ? await readItem(caller.org, r.id, itemId) : null;
        if (!i) return fail("not_found", "no such item");
        if (!OPEN_STATES.includes(r.state)) return fail("conflict", `the review is ${r.state}`);
        if (i.state === "approved") return fail("conflict", "that item is already approved");
        const state: ItemState = cited.ok ? "drafted" : "needs_human";
        const citations = cited.ok ? cited.citations : [...new Set(b.data.citations)];
        const guard = { sql: "EXISTS (SELECT 1 FROM review_items WHERE org_id = ? AND item_id = ? AND state <> 'approved')", args: [caller.org, i.item_id] as (string | number)[] };
        await db.batch([
          enqueueIf(db, itemEvent(REVIEW_ITEM_EVENT_TYPES.proposed, caller.org, r.id, i.item_id, "open", `${i.item_id}:${randomBase62(12)}`, null, citations), now(), guard),
          db
            .prepare("UPDATE review_items SET state = ?, draft = ?, citations_json = ?, answer_id = NULL, answer_version = NULL, drafted_by = ?, reason = ?, updated_at = ? WHERE org_id = ? AND item_id = ? AND state <> 'approved'")
            .bind(state, b.data.text, JSON.stringify(citations), by, cited.ok ? null : "uncited", at, caller.org, i.item_id),
        ]);
        const after = await readItems(caller.org, r.id);
        const applicable = applicability(after);
        const mine = after.find((x) => x.item_id === i.item_id)!;
        return ok({ item: itemView(mine, applicable.get(mine.item_id) ?? true) });
      }

      const question = { text: b.data.question!, section: b.data.section ?? "", answerType: b.data.answerType! };
      const id = newId("answer");
      const state: AnswerState = cited.ok ? "draft" : "needs_human";
      const citations = cited.ok ? cited.citations : [...new Set(b.data.citations)];
      const made = answerStatements(caller.org, { id, existing: null, question, text: b.data.text, citations, state, by: caller.id, approvedBy: null }, { sql: "1 = 1", args: [] }, at);
      await db.batch([...made.statements, enqueue(db, answerEvent(ANSWER_EVENT_TYPES.proposed, caller.org, id, made.version, citations, `${id}:${made.version}`), now())]);
      return ok({ answer: { id, urn: candorUrn("answer", id), state, question: question.text, answerType: question.answerType, version: made.version, approvedVersion: null, text: b.data.text, citations } });
    },

    /** A person approves a library answer (a proposal, or a stale one again): a new approved version, cite or reject. */
    async approveAnswer(caller: Principal, ref: unknown, body: unknown): Promise<Outcome<{ answer: Answer }>> {
      if (caller.kind !== "person") return fail("person_required", "a person approves every answer");
      if (!isAdmin(caller)) return fail("forbidden", "an owner or admin approves answers");
      const b = ApproveAnswer.safeParse(body ?? {});
      if (!b.success) return fail("invalid_request", issues(b.error));
      const id = idOf("answer", ref);
      const a = id ? await readAnswer(caller.org, id) : null;
      if (!a) return fail("not_found", "no such answer");
      if (a.state === "retired") return fail("conflict", "a retired answer stays retired; propose a new one");
      const v = await readVersion(caller.org, a.id, a.current_version);
      const text = b.data.text ?? v?.text ?? "";
      const cited = await resolveCitations(caller.org, b.data.citations ?? (v ? citationsOf(v.citations_json) : []));
      if (!cited.ok) return fail("uncited", cited.message);
      if (a.state === "approved" && b.data.text === undefined && b.data.citations === undefined) return fail("conflict", "that answer is already approved");
      const at = iso(now());
      const guard = { sql: "EXISTS (SELECT 1 FROM answers WHERE org_id = ? AND id = ? AND current_version = ?)", args: [caller.org, a.id, a.current_version] as (string | number)[] };
      const made = answerStatements(caller.org, { id: a.id, existing: a, question: { text: a.question, section: "", answerType: a.answer_type }, text, citations: cited.citations, state: "approved", by: caller.id, approvedBy: caller.id }, guard, at);
      // The versions insert is guarded on the header still being at the version read, so it goes before the header moves.
      const [header, versionInsert] = made.statements;
      const results = await db.batch([enqueueIf(db, answerEvent(ANSWER_EVENT_TYPES.approved, caller.org, a.id, made.version, cited.citations, `${a.id}:${made.version}`), now(), guard), versionInsert!, header!]);
      if (!(results[2] as D1Result).meta.changes) return fail("conflict", "the answer changed meanwhile");
      return ok({ answer: { id: a.id, urn: candorUrn("answer", a.id), state: "approved", question: a.question, answerType: a.answer_type, version: made.version, approvedVersion: made.version, text, citations: cited.citations } });
    },

    /** An owner or admin retires an answer: never offered again; unapproved drafts that came from it go back to a person. */
    async retireAnswer(caller: Principal, ref: unknown): Promise<Outcome<{ answer: { id: string; state: AnswerState } }>> {
      if (caller.kind !== "person") return fail("person_required", "a person retires an answer");
      if (!isAdmin(caller)) return fail("forbidden", "an owner or admin retires answers");
      const id = idOf("answer", ref);
      const a = id ? await readAnswer(caller.org, id) : null;
      if (!a) return fail("not_found", "no such answer");
      if (a.state !== "retired") {
        const at = iso(now());
        const guard = { sql: "EXISTS (SELECT 1 FROM answers WHERE org_id = ? AND id = ? AND state <> 'retired')", args: [caller.org, a.id] as (string | number)[] };
        await db.batch([
          enqueueIf(db, answerEvent(ANSWER_EVENT_TYPES.retired, caller.org, a.id, a.current_version, [], `${a.id}:retired`), now(), guard),
          db.prepare("UPDATE review_items SET state = 'needs_human', reason = 'stale', updated_at = ? WHERE org_id = ? AND answer_id = ? AND state = 'drafted'").bind(at, caller.org, a.id),
          db.prepare("UPDATE answers SET state = 'retired', updated_at = ? WHERE org_id = ? AND id = ? AND state <> 'retired'").bind(at, caller.org, a.id),
        ]);
      }
      return ok({ answer: { id: a.id, state: "retired" } });
    },
  };
  return service;
}

export type ReviewService = ReturnType<typeof createReviews>;

// ---- Company OS's commits (staleness, decision 12) -------------------------------------

/**
 * `com.admetos.companyos.document.committed`, as statements for the webhook's batch: every approved answer
 * citing the document becomes `stale` (`answer.stale`), and every item of a review not yet submitted that
 * cites it, drafted or approved, goes back to a person (`needs_human`, reason `stale`), the review with it.
 * The document is the event's subject. Derived events carry Company OS's event as their cause.
 */
export async function companyOsStatements(db: D1Database, e: EventEnvelope, now: number): Promise<{ statements: D1PreparedStatement[]; ignored?: string }> {
  if (e.type !== COMPANY_OS_EVENT_TYPES.documentCommitted) return { statements: [], ignored: "not a Company OS event Candor acts on" };
  if (e.source !== `adm://${COMPANY_OS_APP}`) return { statements: [], ignored: "not from Company OS" };
  const dataOrg = e.data && typeof e.data === "object" ? (e.data as { org?: unknown }).org : undefined;
  if (dataOrg !== undefined && dataOrg !== e.orgid) return { statements: [], ignored: "payload names another workspace" };
  const doc = e.subject;
  if (!doc || parseUrn(doc)?.app !== COMPANY_OS_APP) return { statements: [], ignored: "no Company OS document named" };
  const at = iso(now);

  const { results: answers } = await db
    .prepare(
      `SELECT DISTINCT a.id, a.approved_version FROM answers a
       JOIN answer_versions v ON v.org_id = a.org_id AND v.answer_id = a.id AND v.version = a.approved_version, json_each(v.citations_json) j
       WHERE a.org_id = ? AND a.state = 'approved' AND j.value = ?`,
    )
    .bind(e.orgid, doc)
    .all<{ id: string; approved_version: number }>();
  const { results: items } = await db
    .prepare(
      `SELECT DISTINCT i.review_id, i.item_id, i.state FROM review_items i JOIN reviews r ON r.org_id = i.org_id AND r.id = i.review_id, json_each(i.citations_json) j
       WHERE i.org_id = ? AND r.state IN ('received', 'drafting', 'in_review', 'approved') AND i.state IN ('drafted', 'approved') AND j.value = ?`,
    )
    .bind(e.orgid, doc)
    .all<{ review_id: string; item_id: string; state: ItemState }>();
  if (!answers.length && !items.length) return { statements: [], ignored: "nothing cites that document" };

  const statements: D1PreparedStatement[] = [];
  for (const a of answers) {
    const ev = derived(e, { type: ANSWER_EVENT_TYPES.stale, org: e.orgid, subject: { noun: "answer", id: a.id }, data: { answerId: a.id, version: a.approved_version, object: { is: "document", title: "Approved answer" }, links: [{ rel: "about", urn: doc }] } }, a.id);
    if (ev) statements.push(enqueueIf(db, ev, now, { sql: "EXISTS (SELECT 1 FROM answers WHERE org_id = ? AND id = ? AND state = 'approved')", args: [e.orgid, a.id] }));
    statements.push(db.prepare("UPDATE answers SET state = 'stale', updated_at = ? WHERE org_id = ? AND id = ? AND state = 'approved'").bind(at, e.orgid, a.id));
  }
  const reviews = new Set<string>();
  for (const i of items) {
    const ev = derived(e, { type: REVIEW_ITEM_EVENT_TYPES.proposed, org: e.orgid, subject: { noun: "review_item", id: i.item_id }, data: { reviewId: i.review_id, itemId: i.item_id, object: { is: "work", title: "Answer to approve", state: "open" }, links: [{ rel: "part_of", urn: candorUrn("review", i.review_id), is: "work" }, { rel: "about", urn: doc }] } }, i.item_id);
    if (ev) statements.push(enqueueIf(db, ev, now, { sql: "EXISTS (SELECT 1 FROM review_items WHERE org_id = ? AND item_id = ? AND state IN ('drafted', 'approved'))", args: [e.orgid, i.item_id] }));
    statements.push(db.prepare("UPDATE review_items SET state = 'needs_human', reason = 'stale', approved_by = NULL, approved_at = NULL, updated_at = ? WHERE org_id = ? AND item_id = ? AND state IN ('drafted', 'approved')").bind(at, e.orgid, i.item_id));
    reviews.add(i.review_id);
  }
  for (const id of reviews) statements.push(db.prepare("UPDATE reviews SET state = 'in_review', updated_at = ? WHERE org_id = ? AND id = ? AND state = 'approved'").bind(at, e.orgid, id));
  return { statements };
}
