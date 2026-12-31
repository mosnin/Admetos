import { DRIVE_EVENT_DATA, DRIVE_EVENT_TYPES, EventObjectData, ObjectUrn, parseUrn, type EventEnvelope, type Link } from "@admetos/contracts";
import { createEvent, eventId } from "@admetos/sdk/events";
import { deriveEvent } from "@admetos/sdk/safety";
import { z } from "zod";
import type { MemberRole, Principal } from "./auth.js";
import { fileIdOf, type DriveBytes, type DriveFailure, type DriveFileInfo, type DrivePort } from "./drive.js";
import { fail, ok, type ErrorCode, type Outcome } from "./errors.js";
import { CANDOR_APP, candorUrn, iso, isId, newId } from "./ids.js";
import { enqueue, enqueueIf } from "./outbox.js";

/**
 * Security evidence (ADR 0078 decisions 4 and 10, specs/candor.md "Records"):
 * one Drive file in Candor's app space, by URN and confirmed version, with a
 * tier, validity dates, watermark and download switches and the Company OS
 * documents it is evidence of. Candor holds no bytes.
 *
 * `open` is the one gate in front of evidence bytes, for a member's preview
 * now and for the portal in M4: only an `active` item within its dates, whose
 * file Drive still reports as Candor's, scanned clean, not in the trash and
 * at exactly the confirmed version, is read, and then only through the Drive
 * port's in-Worker signed read. A file Drive reports blocked is withdrawn on
 * the spot, without waiting for the `file.blocked` event.
 *
 * Every change writes its event to the outbox in the same batch, guarded on
 * the state it changes from, so a change raced by another reports once.
 * Events carry ids, the tier and the file's URN only, never the title.
 */

export const EVIDENCE_TIERS = ["public", "nda", "approval"] as const;
export type EvidenceTier = (typeof EVIDENCE_TIERS)[number];
/** Tiers in order of who may reach them: each one needs everything the one before it did, and more. */
const TIER_RANK: Record<EvidenceTier, number> = { public: 0, nda: 1, approval: 2 };
/** The tiers an item can be restricted to; nothing restricts to `public`. */
export const RESTRICTED_TIERS = ["nda", "approval"] as const satisfies readonly EvidenceTier[];
export const EVIDENCE_STATUSES = ["active", "needs_confirmation", "expired", "withdrawn"] as const;
export type EvidenceStatus = (typeof EVIDENCE_STATUSES)[number];
export type WithdrawnReason = "member" | "file_blocked" | "file_deleted";

export const EVIDENCE_EVENT_TYPES = {
  added: "com.admetos.candor.evidence.added",
  updated: "com.admetos.candor.evidence.updated",
  withdrawn: "com.admetos.candor.evidence.withdrawn",
  expiring: "com.admetos.candor.evidence.expiring",
} as const;

/** The Drive events Candor acts on (decision 4). */
export const DRIVE_SUBSCRIBED_TYPES = [DRIVE_EVENT_TYPES.fileBlocked, DRIVE_EVENT_TYPES.fileDeleted, DRIVE_EVENT_TYPES.fileVersioned] as const;

/** `evidence.expiring` is queued this long before `validUntil`. */
export const EXPIRING_NOTICE_MS = 30 * 86_400_000;
/** The Company OS app id: citations name its documents (decision 12). */
export const COMPANY_OS_APP = "companyos";
/** Citations per item: an event carries at most 20 links, one of them the Drive file. */
export const MAX_CITATIONS = 19;
const PAGE = 50;
const SWEEP_BATCH = 200;
/**
 * The largest file a member page uploads through the Worker (which holds it in memory while it sends the parts to
 * Drive). Larger reports go through `/v1/evidence/uploads`, whose client sends the parts to Drive itself.
 */
export const MAX_PAGE_UPLOAD_BYTES = 25 * 1024 ** 2;

export interface Evidence {
  id: string;
  urn: string;
  driveUrn: string;
  driveVersionId: string | null;
  title: string;
  tier: EvidenceTier;
  validFrom: string | null;
  validUntil: string | null;
  watermark: boolean;
  allowDownload: boolean;
  status: EvidenceStatus;
  withdrawnReason: WithdrawnReason | null;
  citations: string[];
  createdAt: string;
  updatedAt: string;
}

interface Row {
  org_id: string;
  id: string;
  drive_urn: string;
  drive_version_id: string | null;
  title: string;
  tier: EvidenceTier;
  valid_from: string | null;
  valid_until: string | null;
  watermark: number;
  allow_download: number;
  status: EvidenceStatus;
  withdrawn_reason: WithdrawnReason | null;
  citation_urns_json: string;
  expiring_noticed_at: string | null;
  created_at: string;
  updated_at: string;
}

const view = (r: Row): Evidence => ({
  id: r.id,
  urn: candorUrn("evidence", r.id),
  driveUrn: r.drive_urn,
  driveVersionId: r.drive_version_id,
  title: r.title,
  tier: r.tier,
  validFrom: r.valid_from,
  validUntil: r.valid_until,
  watermark: r.watermark === 1,
  allowDownload: r.allow_download === 1,
  status: r.status,
  withdrawnReason: r.withdrawn_reason,
  citations: JSON.parse(r.citation_urns_json) as string[],
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

// ---- input -------------------------------------------------------------------------

const When = z.string().datetime({ offset: true });
/** A Company OS document (or any record Company OS owns) by URN; resolution is Company OS's, checked when answers cite it (M5). */
const Citation = ObjectUrn.refine((u) => parseUrn(u)?.app === COMPANY_OS_APP, "a Company OS URN (urn:admetos:companyos:...)");
const Title = z.string().trim().min(1).max(200);

export const AddEvidence = z
  .object({
    driveUrn: z.string().max(256),
    selectedVersion: z.string().regex(/^ver_[a-zA-Z0-9]{16,40}$/).optional(),
    title: Title,
    tier: z.enum(EVIDENCE_TIERS),
    validFrom: When.optional(),
    validUntil: When.optional(),
    watermark: z.boolean().optional(),
    allowDownload: z.boolean().optional(),
    citations: z.array(Citation).max(MAX_CITATIONS).optional(),
  })
  .strict();

export const PatchEvidence = z
  .object({
    title: Title.optional(),
    tier: z.enum(EVIDENCE_TIERS).optional(),
    validFrom: When.nullable().optional(),
    validUntil: When.nullable().optional(),
    watermark: z.boolean().optional(),
    allowDownload: z.boolean().optional(),
    citations: z.array(Citation).max(MAX_CITATIONS).optional(),
    /** Accept the file's current Drive version as what is served (after `file.versioned`). */
    confirmVersion: z.literal(true).optional(),
  })
  .strict();

export const StartUpload = z
  .object({
    name: z.string().min(1).max(255),
    bytes: z.number().int().min(1).max(5 * 1024 ** 3),
    mediaType: z.string().max(100).optional(),
  })
  .strict();

const ListQuery = z
  .object({
    tier: z.enum(EVIDENCE_TIERS).optional(),
    status: z.enum(EVIDENCE_STATUSES).optional(),
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(PAGE).optional(),
  })
  .strict();

const issues = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
const ADMINS: readonly MemberRole[] = ["owner", "admin"];
const isAdmin = (c: Principal) => c.kind === "person" && c.role !== null && ADMINS.includes(c.role);

/** An item by id or by its Candor URN. */
export function evidenceIdOf(ref: unknown): string | null {
  if (typeof ref !== "string") return null;
  const p = ref.startsWith("urn:") ? parseUrn(ref) : null;
  const id = p ? (p.app === CANDOR_APP && p.kind === "evidence" ? p.id : "") : ref;
  return isId("evidence", id) ? id : null;
}

function driveRefusal(code: DriveFailure): { code: ErrorCode; message: string } {
  if (code === "unavailable") return { code: "drive_unavailable", message: "Admetos Files did not respond. Try again." };
  return { code: "file_not_ready", message: "Check that the item is in Candor's space in Admetos Files and has passed its safety scan." };
}

/** Whether Drive's view of a file lets Candor take it as evidence, or serve it. */
function servable(f: DriveFileInfo): boolean {
  return f.inCandorSpace && f.scan === "clean" && !f.trashed;
}

// ---- events ------------------------------------------------------------------------

type Verb = keyof typeof EVIDENCE_EVENT_TYPES;

function eventInput(verb: Verb, r: Pick<Row, "org_id" | "id" | "tier" | "drive_urn" | "citation_urns_json" | "valid_until">) {
  const links: Link[] = [{ rel: "from", urn: r.drive_urn, is: "file" }];
  for (const c of (JSON.parse(r.citation_urns_json) as string[]).slice(0, MAX_CITATIONS)) links.push({ rel: "about", urn: c, is: "document" });
  // The card names the kind of record, never its title: event data holds ids, not text (specs/candor.md, "Events").
  const shared = EventObjectData.parse({ object: { is: "document", title: "Security evidence" }, links });
  const extra = verb === "expiring" ? { validUntil: r.valid_until } : { tier: r.tier, driveUrn: r.drive_urn };
  return {
    source: `adm://${CANDOR_APP}`,
    type: EVIDENCE_EVENT_TYPES[verb],
    subject: candorUrn("evidence", r.id),
    orgid: r.org_id,
    // Published with Candor's machine token, which the bus lets speak only as Candor itself (ADR 0019).
    actortype: "system" as const,
    actorid: CANDOR_APP,
    data: { org: r.org_id, evidenceId: r.id, ...extra, ...shared },
  };
}

/** An origin event: its own correlation, hop 0, and an idempotency key naming the change. */
export function evidenceEvent(verb: Verb, r: Parameters<typeof eventInput>[1], key: string): EventEnvelope {
  const id = eventId();
  return createEvent({ ...eventInput(verb, r), id, correlationid: id, hopcount: 0, idempotencykey: `candor.evidence.${verb}:${r.id}:${key}` });
}

// ---- the service -------------------------------------------------------------------

export interface EvidenceDeps {
  db: D1Database;
  drive: DrivePort;
  now: () => number;
}

export function createEvidence(deps: EvidenceDeps) {
  const { db, drive, now } = deps;

  const read = (org: string, id: string) => db.prepare("SELECT * FROM evidence WHERE org_id = ? AND id = ?").bind(org, id).first<Row>();

  /** A strictly later stamp than `prev`, so a compare-and-set on `updated_at` never lets two writes share one. */
  const stampAfter = (prev: string) => {
    const t = Math.max(now(), Date.parse(prev) + 1);
    return iso(t);
  };

  /** Withdraw `r` for `reason`, reporting it once: the statements, for a batch. */
  function withdrawStatements(r: Row, reason: WithdrawnReason, at: string, event: EventEnvelope): D1PreparedStatement[] {
    const guard = { sql: "EXISTS (SELECT 1 FROM evidence WHERE org_id = ? AND id = ? AND status <> 'withdrawn')", args: [r.org_id, r.id] };
    return [
      enqueueIf(db, event, now(), guard),
      db.prepare("UPDATE evidence SET status = 'withdrawn', withdrawn_reason = ?, updated_at = ? WHERE org_id = ? AND id = ? AND status <> 'withdrawn'").bind(reason, at, r.org_id, r.id),
    ];
  }

  async function withdrawForBlock(r: Row): Promise<void> {
    await db.batch(withdrawStatements(r, "file_blocked", stampAfter(r.updated_at), evidenceEvent("withdrawn", r, "file_blocked")));
  }

  /** Apply a change to one item: compare-and-set on `updated_at`, its event in the same batch. */
  async function write(r: Row, next: Row, verb: Verb): Promise<Outcome<Evidence>> {
    const at = stampAfter(r.updated_at);
    const guard = { sql: "EXISTS (SELECT 1 FROM evidence WHERE org_id = ? AND id = ? AND updated_at = ? AND status <> 'withdrawn')", args: [r.org_id, r.id, r.updated_at] };
    const [, done] = await db.batch([
      enqueueIf(db, evidenceEvent(verb, next, at), now(), guard),
      db
        .prepare(
          `UPDATE evidence SET title = ?, tier = ?, valid_from = ?, valid_until = ?, watermark = ?, allow_download = ?, citation_urns_json = ?,
             drive_version_id = ?, status = ?, expiring_noticed_at = ?, updated_at = ?
           WHERE org_id = ? AND id = ? AND updated_at = ? AND status <> 'withdrawn'`,
        )
        .bind(next.title, next.tier, next.valid_from, next.valid_until, next.watermark, next.allow_download, next.citation_urns_json, next.drive_version_id, next.status, next.expiring_noticed_at, at, r.org_id, r.id, r.updated_at),
    ]);
    if (!(done as D1Result).meta.changes) return fail("conflict", "the item changed meanwhile; read it again");
    return ok(view((await read(r.org_id, r.id))!));
  }

  /** The status an item takes from its dates, unless a person has a version to confirm. */
  function dated(status: EvidenceStatus, validUntil: string | null): EvidenceStatus {
    if (status === "withdrawn" || status === "needs_confirmation") return status;
    if (validUntil !== null && validUntil <= iso(now())) return "expired";
    return "active";
  }

  const service = {
    /** Any member, or an agent: the workspace's evidence, newest first. Metadata only, never bytes or URLs. */
    async list(caller: Principal, query: unknown): Promise<Outcome<{ evidence: Evidence[]; cursor: string | null }>> {
      if (caller.kind === "app") return fail("person_required", "evidence is listed for the workspace's people and agents");
      const q = ListQuery.safeParse(query ?? {});
      if (!q.success) return fail("invalid_request", issues(q.error));
      const limit = q.data.limit ?? PAGE;
      const where = ["org_id = ?"];
      const args: (string | number)[] = [caller.org];
      if (q.data.tier) (where.push("tier = ?"), args.push(q.data.tier));
      if (q.data.status) (where.push("status = ?"), args.push(q.data.status));
      if (q.data.cursor) {
        const m = /^([0-9T:.\-Z]{20,30})~(ev_[0-9A-Za-z]{22})$/.exec(q.data.cursor);
        if (!m) return fail("invalid_request", "cursor: not one this list gave");
        where.push("(created_at < ? OR (created_at = ? AND id < ?))");
        args.push(m[1]!, m[1]!, m[2]!);
      }
      const { results } = await db.prepare(`SELECT * FROM evidence WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`).bind(...args, limit + 1).all<Row>();
      const page = results.slice(0, limit);
      const last = page[page.length - 1];
      return ok({ evidence: page.map(view), cursor: results.length > limit && last ? `${last.created_at}~${last.id}` : null });
    },

    /** One item, by id or URN; `not_found` across orgs. */
    async get(caller: Principal, ref: unknown): Promise<Outcome<Evidence>> {
      if (caller.kind === "app") return fail("person_required", "evidence is read by the workspace's people and agents");
      const id = evidenceIdOf(ref);
      const r = id ? await read(caller.org, id) : null;
      return r ? ok(view(r)) : fail("not_found", "no such evidence");
    },

    /** One item of `org`, for Candor's own gates (the portal); never a route by itself. */
    async find(org: string, ref: unknown): Promise<Evidence | null> {
      const id = evidenceIdOf(ref);
      const r = id ? await read(org, id) : null;
      return r ? view(r) : null;
    },

    /** An owner or admin opens an upload into Candor's app space; the page sends the parts to Drive itself. */
    async startUpload(caller: Principal, body: unknown) {
      if (!isAdmin(caller)) return fail(caller.kind === "person" ? "forbidden" : "person_required", "an owner or admin adds evidence");
      const b = StartUpload.safeParse(body);
      if (!b.success) return fail("invalid_request", issues(b.error));
      const r = await drive.startUpload(caller.org, b.data);
      if (!r.ok) return fail(r.code === "unavailable" ? "drive_unavailable" : "invalid_request", r.code === "unavailable" ? "Admetos Files did not respond. Try again." : "Admetos Files refused the upload.");
      const t = r.value;
      return ok({ upload: { url: t.url, token: t.token, partBytes: t.partBytes, parts: t.parts, expiresAt: t.expiresAt } });
    },

    /**
     * An owner or admin uploads a file's bytes into Candor's app space from the Worker itself (the member pages,
     * which run no script, post the file here). Answers the Drive file; it becomes evidence through `add` once
     * Drive has scanned it clean.
     */
    async uploadFile(caller: Principal, input: { name: string; data: Uint8Array; mediaType?: string }): Promise<Outcome<{ file: DriveFileInfo }>> {
      if (!isAdmin(caller)) return fail(caller.kind === "person" ? "forbidden" : "person_required", "an owner or admin adds evidence");
      const name = input.name.trim().slice(0, 255);
      if (!name) return fail("invalid_request", "file: choose a file");
      if (input.data.length < 1 || input.data.length > MAX_PAGE_UPLOAD_BYTES) return fail("invalid_request", `file: between 1 byte and ${MAX_PAGE_UPLOAD_BYTES / 1024 ** 2} MiB`);
      const mediaType = (input.mediaType ?? "").split(";")[0]!.trim().toLowerCase();
      const r = await drive.upload(caller.org, { name, data: input.data, ...(/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(mediaType) && mediaType.length <= 100 ? { mediaType } : {}) });
      if (!r.ok) return fail(r.code === "unavailable" ? "drive_unavailable" : "invalid_request", r.code === "unavailable" ? "Admetos Files did not respond. Try again." : "Admetos Files refused the upload.");
      if (!r.value.inCandorSpace) return fail("file_not_ready", "The file is outside Candor's space in Admetos Files.");
      return ok({ file: r.value });
    },

    /** An owner or admin makes a file in Candor's space into evidence. The file must be scanned clean. */
    async add(caller: Principal, body: unknown): Promise<Outcome<{ evidence: Evidence }>> {
      if (!isAdmin(caller)) return fail(caller.kind === "person" ? "forbidden" : "person_required", "an owner or admin adds evidence");
      const b = AddEvidence.safeParse(body);
      if (!b.success) return fail("invalid_request", issues(b.error));
      const input = b.data;
      const fileId = fileIdOf(input.driveUrn);
      if (!fileId) return fail("invalid_request", "driveUrn: a file URN from Admetos Files (urn:admetos:drive:file:fil_...)");
      const validFrom = input.validFrom ? iso(Date.parse(input.validFrom)) : null;
      const validUntil = input.validUntil ? iso(Date.parse(input.validUntil)) : null;
      if (validFrom && validUntil && validUntil <= validFrom) return fail("invalid_request", "validUntil: after validFrom");
      if (validUntil && validUntil <= iso(now())) return fail("invalid_request", "validUntil: in the future");
      const f = await drive.file(caller.org, fileId);
      if (!f.ok) return fail(driveRefusal(f.code).code, driveRefusal(f.code).message);
      if (!servable(f.value)) return fail("file_not_ready", "Check that the item is in Candor's space in Admetos Files and has passed its safety scan.");
      if(input.selectedVersion && input.selectedVersion!==f.value.versionId)return fail("file_not_ready","This file changed. Choose the version to review in Files again.");
      const at = iso(now());
      const row: Row = {
        org_id: caller.org,
        id: newId("evidence"),
        drive_urn: f.value.urn,
        drive_version_id: f.value.versionId,
        title: input.title,
        tier: input.tier,
        valid_from: validFrom,
        valid_until: validUntil,
        // Watermarked by default wherever a grant is needed (decision 10); download off unless a person turns it on.
        watermark: (input.watermark ?? input.tier !== "public") ? 1 : 0,
        allow_download: input.allowDownload ? 1 : 0,
        status: "active",
        withdrawn_reason: null,
        citation_urns_json: JSON.stringify([...new Set(input.citations ?? [])]),
        expiring_noticed_at: null,
        created_at: at,
        updated_at: at,
      };
      await db.batch([
        db
          .prepare(
            `INSERT INTO evidence (org_id, id, drive_urn, drive_version_id, title, tier, valid_from, valid_until, watermark, allow_download, status, citation_urns_json, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
          )
          .bind(row.org_id, row.id, row.drive_urn, row.drive_version_id, row.title, row.tier, row.valid_from, row.valid_until, row.watermark, row.allow_download, row.citation_urns_json, caller.id, at, at),
        enqueue(db, evidenceEvent("added", row, at), now()),
      ]);
      return ok({ evidence: view(row) });
    },

    /** An owner or admin changes an item; `confirmVersion` takes Drive's current version after a person looked at it. */
    async update(caller: Principal, ref: unknown, body: unknown): Promise<Outcome<{ evidence: Evidence }>> {
      if (!isAdmin(caller)) return fail(caller.kind === "person" ? "forbidden" : "person_required", "an owner or admin changes evidence");
      const b = PatchEvidence.safeParse(body);
      if (!b.success) return fail("invalid_request", issues(b.error));
      const id = evidenceIdOf(ref);
      const r = id ? await read(caller.org, id) : null;
      if (!r) return fail("not_found", "no such evidence");
      if (r.status === "withdrawn") return fail("conflict", "a withdrawn item does not change; add the file again");
      const p = b.data;
      const next: Row = { ...r };
      if (p.title !== undefined) next.title = p.title;
      if (p.tier !== undefined) next.tier = p.tier;
      if (p.watermark !== undefined) next.watermark = p.watermark ? 1 : 0;
      if (p.allowDownload !== undefined) next.allow_download = p.allowDownload ? 1 : 0;
      if (p.citations !== undefined) next.citation_urns_json = JSON.stringify([...new Set(p.citations)]);
      if (p.validFrom !== undefined) next.valid_from = p.validFrom === null ? null : iso(Date.parse(p.validFrom));
      if (p.validUntil !== undefined) next.valid_until = p.validUntil === null ? null : iso(Date.parse(p.validUntil));
      if (next.valid_from && next.valid_until && next.valid_until <= next.valid_from) return fail("invalid_request", "validUntil: after validFrom");
      // A new validity date is noticed again before it passes.
      if (next.valid_until !== r.valid_until) next.expiring_noticed_at = null;
      if (p.confirmVersion) {
        const f = await drive.file(caller.org, fileIdOf(r.drive_urn) ?? "");
        if (!f.ok) return fail(driveRefusal(f.code).code, driveRefusal(f.code).message);
        if (!servable(f.value)) return fail("file_not_ready", "the file's current version is not scanned clean, or the file is not in Candor's space");
        next.drive_version_id = f.value.versionId;
        if (next.status === "needs_confirmation") next.status = "active";
      }
      if (next.status === "expired" && dated("active", next.valid_until) === "active") {
        // Renewed. Expiry does not keep a version that waited for confirmation, and Drive's file.versioned passes an
        // expired item by, so the item is served again only if Drive still holds the version a person confirmed.
        if (p.confirmVersion) next.status = "active";
        else {
          const f = await drive.file(caller.org, fileIdOf(r.drive_urn) ?? "");
          if (!f.ok && f.code === "unavailable") return fail(driveRefusal(f.code).code, driveRefusal(f.code).message);
          next.status = f.ok && servable(f.value) && f.value.versionId === next.drive_version_id ? "active" : "needs_confirmation";
        }
      }
      next.status = dated(next.status, next.valid_until);
      const out = await write(r, next, "updated");
      return out.ok ? ok({ evidence: out.value }) : out;
    },

    /** Set the tier, for a person who may change evidence or an agent through the gateway; answers the tier it replaced. */
    async setTier(caller: Principal, ref: unknown, tier: unknown, opts: { restrictOnly?: boolean } = {}): Promise<Outcome<{ evidence: string; tier: EvidenceTier; previousTier: EvidenceTier }>> {
      if (caller.kind === "app" || (caller.kind === "person" && !isAdmin(caller))) return fail("forbidden", "an owner or admin, or an agent under the workspace's policy, sets a tier");
      const t = z.enum(EVIDENCE_TIERS).safeParse(tier);
      if (!t.success) return fail("invalid_request", "tier: public, nda or approval");
      const id = evidenceIdOf(ref);
      const r = id ? await read(caller.org, id) : null;
      if (!r) return fail("not_found", "no such evidence");
      if (r.status === "withdrawn") return fail("conflict", "a withdrawn item does not change");
      if (opts.restrictOnly && TIER_RANK[t.data] < TIER_RANK[r.tier]) return fail("conflict", `that would loosen the item from ${r.tier} to ${t.data}; only evidence_set_tier loosens`);
      // Publishing to the open trust page is a person's: an agent never loosens an item to public, whatever reached this far.
      if (caller.kind === "agent" && t.data === "public" && r.tier !== "public") return fail("forbidden", "an agent never makes evidence public; an owner or admin does");
      const out = r.tier === t.data ? ok(view(r)) : await write(r, { ...r, tier: t.data }, "updated");
      if (!out.ok) return out;
      return ok({ evidence: out.value.urn, tier: t.data, previousTier: r.tier });
    },

    /** An owner or admin withdraws an item for good. Withdrawing again answers the same. */
    async withdraw(caller: Principal, ref: unknown): Promise<Outcome<{ evidence: Evidence }>> {
      if (!isAdmin(caller)) return fail(caller.kind === "person" ? "forbidden" : "person_required", "an owner or admin withdraws evidence");
      const id = evidenceIdOf(ref);
      const r = id ? await read(caller.org, id) : null;
      if (!r) return fail("not_found", "no such evidence");
      if (r.status !== "withdrawn") {
        const at = stampAfter(r.updated_at);
        await db.batch(withdrawStatements(r, "member", at, evidenceEvent("withdrawn", r, "member")));
      }
      return ok({ evidence: view((await read(caller.org, r.id))!) });
    },

    /**
     * The gate in front of evidence bytes (decision 4). `not_found` for anything not servable, whatever the
     * reason: a withdrawn, expired, unconfirmed, blocked, trashed or foreign file reads as absent.
     */
    async open(org: string, ref: unknown): Promise<Outcome<{ evidence: Evidence; bytes: DriveBytes }>> {
      const id = evidenceIdOf(ref);
      const r = id ? await read(org, id) : null;
      const absent = fail("not_found", "no such evidence");
      if (!r || r.status !== "active" || !r.drive_version_id) return absent;
      const at = iso(now());
      if ((r.valid_until !== null && r.valid_until <= at) || (r.valid_from !== null && r.valid_from > at)) return absent;
      const fileId = fileIdOf(r.drive_urn);
      if (!fileId) return absent;
      const f = await drive.file(org, fileId);
      if (!f.ok) {
        if (f.code === "blocked") await withdrawForBlock(r);
        return f.code === "unavailable" ? fail("drive_unavailable", "Admetos Files did not respond. Try again.") : absent;
      }
      if (f.value.scan === "blocked") {
        await withdrawForBlock(r);
        return absent;
      }
      if (!servable(f.value) || f.value.versionId !== r.drive_version_id) return absent;
      const bytes = await drive.read(org, fileId, r.drive_version_id);
      if (!bytes.ok) {
        if (bytes.code === "blocked") await withdrawForBlock(r);
        return bytes.code === "unavailable" ? fail("drive_unavailable", "Admetos Files did not respond. Try again.") : absent;
      }
      return ok({ evidence: view(r), bytes: bytes.value });
    },
  };
  return service;
}

export type EvidenceService = ReturnType<typeof createEvidence>;

// ---- the cron ----------------------------------------------------------------------

/**
 * Validity (decision 10): queue `evidence.expiring` once per `validUntil`, 30 days before it, and move items
 * past it to `expired` with `evidence.updated`. Each row is its own batch, guarded on what it read, so two
 * runs never notice one date twice. Returns how many of each it did.
 */
export async function sweepEvidence(db: D1Database, now: number): Promise<{ expiring: number; expired: number }> {
  const at = iso(now);
  const soon = iso(now + EXPIRING_NOTICE_MS);
  let expiring = 0;
  let expired = 0;

  const { results: due } = await db
    .prepare("SELECT * FROM evidence WHERE status IN ('active', 'needs_confirmation') AND valid_until IS NOT NULL AND valid_until > ? AND valid_until <= ? AND expiring_noticed_at IS NULL ORDER BY valid_until LIMIT ?")
    .bind(at, soon, SWEEP_BATCH)
    .all<Row>();
  for (const r of due) {
    const guard = { sql: "EXISTS (SELECT 1 FROM evidence WHERE org_id = ? AND id = ? AND expiring_noticed_at IS NULL AND valid_until = ?)", args: [r.org_id, r.id, r.valid_until!] };
    const [, done] = await db.batch([
      enqueueIf(db, evidenceEvent("expiring", r, r.valid_until!), now, guard),
      db.prepare("UPDATE evidence SET expiring_noticed_at = ? WHERE org_id = ? AND id = ? AND expiring_noticed_at IS NULL AND valid_until = ?").bind(at, r.org_id, r.id, r.valid_until),
    ]);
    if ((done as D1Result).meta.changes) expiring++;
  }

  const { results: past } = await db
    .prepare("SELECT * FROM evidence WHERE status IN ('active', 'needs_confirmation') AND valid_until IS NOT NULL AND valid_until <= ? ORDER BY valid_until LIMIT ?")
    .bind(at, SWEEP_BATCH)
    .all<Row>();
  for (const r of past) {
    const guard = { sql: "EXISTS (SELECT 1 FROM evidence WHERE org_id = ? AND id = ? AND status IN ('active', 'needs_confirmation') AND valid_until = ?)", args: [r.org_id, r.id, r.valid_until!] };
    const [, done] = await db.batch([
      enqueueIf(db, evidenceEvent("updated", { ...r }, `expired:${r.valid_until}`), now, guard),
      db.prepare("UPDATE evidence SET status = 'expired', updated_at = ? WHERE org_id = ? AND id = ? AND status IN ('active', 'needs_confirmation') AND valid_until = ?").bind(at, r.org_id, r.id, r.valid_until),
    ]);
    if ((done as D1Result).meta.changes) expired++;
  }
  return { expiring, expired };
}

// ---- Drive's events ----------------------------------------------------------------

export interface InboundPlan {
  statements: D1PreparedStatement[];
  ignored?: string;
}

/**
 * Drive's file events (decision 4), as statements for the webhook's batch: `file.blocked` and `file.deleted`
 * withdraw every item on the file; `file.versioned` sends an active item back to a person to confirm the new
 * version before it is served. Each change's event is derived from Drive's (cause, hop, correlation, key).
 */
export async function driveStatements(db: D1Database, e: EventEnvelope, now: number): Promise<InboundPlan> {
  if (!(DRIVE_SUBSCRIBED_TYPES as readonly string[]).includes(e.type)) return { statements: [], ignored: "not a Drive event Candor acts on" };
  if (e.source !== "adm://drive") return { statements: [], ignored: "not from Drive" };
  const parsed = DRIVE_EVENT_DATA[e.type as (typeof DRIVE_SUBSCRIBED_TYPES)[number]].safeParse(e.data);
  if (!parsed.success) return { statements: [], ignored: "malformed payload" };
  const data = parsed.data as { org: string; fileId: string; versionId?: string };
  if (data.org !== e.orgid) return { statements: [], ignored: "payload names another workspace" };
  const urn = `urn:admetos:drive:file:${data.fileId}`;
  const at = iso(now);
  const { results } = await db.prepare("SELECT * FROM evidence WHERE org_id = ? AND drive_urn = ? AND status <> 'withdrawn'").bind(e.orgid, urn).all<Row>();
  if (!results.length) return { statements: [], ignored: "no evidence on that file" };

  const statements: D1PreparedStatement[] = [];
  const derived = (verb: Verb, r: Row) => {
    const d = deriveEvent(e, eventInput(verb, r), { key: r.id });
    return d.ok ? d.event : null;
  };

  if (e.type === DRIVE_EVENT_TYPES.fileVersioned) {
    for (const r of results) {
      if (r.status !== "active" || r.drive_version_id === data.versionId) continue;
      const ev = derived("updated", r);
      if (ev) statements.push(enqueueIf(db, ev, now, { sql: "EXISTS (SELECT 1 FROM evidence WHERE org_id = ? AND id = ? AND status = 'active')", args: [r.org_id, r.id] }));
      statements.push(db.prepare("UPDATE evidence SET status = 'needs_confirmation', updated_at = ? WHERE org_id = ? AND id = ? AND status = 'active'").bind(at, r.org_id, r.id));
    }
    return statements.length ? { statements } : { statements, ignored: "already at that version" };
  }

  const reason: WithdrawnReason = e.type === DRIVE_EVENT_TYPES.fileBlocked ? "file_blocked" : "file_deleted";
  for (const r of results) {
    const ev = derived("withdrawn", r);
    // A refused derivation (a hop limit, a cycle) still withdraws: safety does not wait on the bus.
    if (ev) statements.push(enqueueIf(db, ev, now, { sql: "EXISTS (SELECT 1 FROM evidence WHERE org_id = ? AND id = ? AND status <> 'withdrawn')", args: [r.org_id, r.id] }));
    statements.push(db.prepare("UPDATE evidence SET status = 'withdrawn', withdrawn_reason = ?, updated_at = ? WHERE org_id = ? AND id = ? AND status <> 'withdrawn'").bind(reason, at, r.org_id, r.id));
  }
  return { statements };
}
