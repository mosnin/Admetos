import { DRIVE_BULK_UNDO_DAYS } from "@admetos/contracts";
import { DriveError, type Drive } from "../core/context.js";
import { canRead, type Principal } from "../core/identity.js";
import { iso } from "../core/journal.js";
import type { FileRow, SpaceKind } from "../core/rows.js";
import type { MoveSeal } from "../move-review.js";
import { canonicalJson, newId, sha256Hex } from "../util.js";

export type BulkOp = "move" | "trash" | "restore";

/** A plan's operation: a bulk change, or a folder copy (decision 20), which `planCopy` makes and `applyBulkPlan` applies. */
export type PlanOp = BulkOp | "copy";

/**
 * A file as it stood when it was planned. `revision` moves on with every change to the file, so any change
 * since (even one undone again, a trash and a restore) makes the item stale.
 */
interface ItemState {
  folderId: string | null;
  revision: number;
  trashed: boolean;
}

/** Where a file was and how it was trashed, in full: what an undo writes back. */
export interface PriorState {
  folderId: string | null;
  trashedAt: number | null;
  /** The folder whose trashing trashed it, so restoring that folder still brings it back. */
  trashedVia: string | null;
}

export interface PlanItem {
  /** One session-bound destination receipt on the root of a folder copy. */
  drop?: import("@admetos/contracts").DropApproval;
  review?: MoveSeal;
  file: string;
  /** The folder a move or a restore puts it in; null is the root. Unused by trash. */
  to: string | null;
  state: ItemState;
  /** On a plan that takes another back: the state the file had before that plan changed it, written back whole. */
  prior?: PriorState;
  /** On a copy: what this item makes (`file` is its source), and where. `to` may be a folder an earlier item makes. */
  copy?: { id: string; kind: "file" | "folder"; name: string; space: { kind: SpaceKind; ref: string } };
  /** On a folder a copy made, in every undo and redo after it: the copy plan, which says what the copy made. */
  copyOf?: string;
}

export interface PlanRow {
  id: string;
  org_id: string;
  actor: string;
  op: PlanOp;
  items: string;
  count: number;
  digest: string;
  expires_at: number;
  claimed_until: number | null;
  applied_at: number | null;
  result: string | null;
  /** The plan this one takes back, if it is an undo. */
  undoes: string | null;
}

export interface BulkPlan {
  plan: string;
  digest: string;
  op: BulkOp;
  count: number;
  expiresAt: string;
  items: { file: string; name: string; from: string | null; to: string | null }[];
  /** Already as the plan would leave them: nothing to do. */
  unchanged: { file: string; reason: "already_there" | "already_trashed" | "not_trashed" }[];
  /** Not in the plan, with the reason the single tool would have given. */
  refused: { file: string; reason: string }[];
}

export interface BulkResult {
  plan: string;
  op: PlanOp;
  applied: string[];
  /** Changed since the plan, or no longer reachable: left as they are. */
  skipped: { file: string; reason: string }[];
  /** The plan that puts back what this one changed (ADR 0032): apply it to take this back. */
  undo: { plan: string; digest: string; count: number };
}

// A copy is taken back by trashing what it made: the folder, with everything in it, or the file (decision 20).
const INVERSE: Record<PlanOp, BulkOp> = { move: "move", trash: "restore", restore: "trash", copy: "trash" };

/** How long one apply holds a plan before whoever made it may resume it. Renewed with every item. */
export const BULK_LEASE_MS = 2 * 60_000;

export const actorKey = (p: Principal) =>
  p.kind === "person" ? `user:${p.userId}` : p.kind === "agent" ? `agent:${p.agentId}` : `app:${p.appId}`;

export const stateOf = (f: FileRow): ItemState => ({ folderId: f.folder_id, revision: f.revision, trashed: f.trashed_at !== null });

/** Store a plan; its digest covers its id, operation and every item, so a caller can only apply what it was shown. */
export async function storePlan(
  d: Drive,
  p: Principal,
  op: PlanOp,
  items: PlanItem[],
  ttlMs: number,
  undoes: string | null,
): Promise<{ id: string; digest: string; expiresAt: number; stmt: D1PreparedStatement }> {
  const id = newId("bpl");
  const digest = await sha256Hex(canonicalJson({ id, op, items }));
  const now = d.now();
  const expiresAt = now + ttlMs;
  const stmt = d.db
    .prepare(
      "INSERT INTO bulk_plan (id, org_id, actor, op, items, count, digest, undoes, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id, p.orgId, actorKey(p), op, JSON.stringify(items), items.length, digest, undoes, now, expiresAt);
  return { id, digest, expiresAt, stmt };
}

/** Make the answer and the plan that takes it back from the recorded outcomes, once; a racing finisher answers the same. */
export async function finishPlan(d: Drive, p: Principal, row: PlanRow): Promise<BulkResult> {
  const { results } = await d.db
    .prepare("SELECT n, file_id, outcome, reason, undo FROM bulk_plan_item WHERE plan_id = ? ORDER BY n")
    .bind(row.id)
    .all<{ n: number; file_id: string; outcome: "applied" | "skipped"; reason: string | null; undo: string | null }>();
  // A copy is taken back by trashing the folder it made, which takes what is inside with it; what went inside
  // carries no undo of its own. What a copy applied is what it made, folders included.
  const applied = results.filter((r) => r.outcome === "applied");
  const undo = applied.filter((r) => r.undo !== null).map((r) => JSON.parse(r.undo!) as PlanItem);
  const made = row.op === "copy" ? (JSON.parse(row.items) as PlanItem[]) : null;
  const back = await storePlan(d, p, INVERSE[row.op], undo, DRIVE_BULK_UNDO_DAYS * 86_400_000, row.id);
  const result: BulkResult = {
    plan: row.id,
    op: row.op,
    applied: made ? applied.map((r) => made[r.n]!.copy!.id) : undo.map((u) => u.file),
    skipped: results.filter((r) => r.outcome === "skipped").map((r) => ({ file: r.file_id, reason: r.reason ?? "changed" })),
    undo: { plan: back.id, digest: back.digest, count: undo.length },
  };
  await d.db.batch([
    d.db
      .prepare("UPDATE bulk_plan SET result = ?, applied_at = ?, expires_at = max(expires_at, ?) WHERE id = ? AND result IS NULL")
      .bind(JSON.stringify(result), d.now(), back.expiresAt, row.id),
    // The plan that takes it back exists only if this finisher's answer was the one kept.
    d.db
      .prepare(
        "INSERT INTO bulk_plan (id, org_id, actor, op, items, count, digest, undoes, created_at, expires_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM bulk_plan WHERE id = ? AND result = ?)",
      )
      .bind(
        back.id,
        p.orgId,
        actorKey(p),
        INVERSE[row.op],
        JSON.stringify(undo),
        undo.length,
        back.digest,
        row.id,
        d.now(),
        back.expiresAt,
        row.id,
        JSON.stringify(result),
      ),
    // A copy named by the undo lives as long as the undo does, so the check that spares what was added stays possible.
    d.db
      .prepare(
        "UPDATE bulk_plan SET expires_at = max(expires_at, ?) WHERE id IN (SELECT value FROM json_each(?)) AND op = 'copy' AND org_id = ? AND EXISTS (SELECT 1 FROM bulk_plan WHERE id = ? AND result = ?)",
      )
      .bind(
        back.expiresAt,
        JSON.stringify([...new Set(undo.flatMap((u) => (u.copyOf ? [u.copyOf] : [])))]),
        p.orgId,
        row.id,
        JSON.stringify(result),
      ),
  ]);
  const kept = await d.db.prepare("SELECT result FROM bulk_plan WHERE id = ?").bind(row.id).first<{ result: string | null }>();
  return kept?.result ? (JSON.parse(kept.result) as BulkResult) : result;
}

/** A plan its maker can read back: open, applied (with what it changed) or expired. What the gateway reads before an undo. */
export async function getBulkPlan(
  d: Drive,
  p: Principal,
  id: string,
): Promise<{
  plan: string;
  op: PlanOp;
  count: number;
  state: "open" | "applied" | "expired";
  expiresAt: string;
  applied: string[];
  skipped: BulkResult["skipped"];
}> {
  const row = /^bpl_[A-Za-z0-9]{16,40}$/.test(id)
    ? await d.db.prepare("SELECT * FROM bulk_plan WHERE id = ?").bind(id).first<PlanRow>()
    : null;
  if (!row || row.org_id !== p.orgId || row.actor !== actorKey(p) || !canRead(p)) throw new DriveError("not_found", "No such plan");
  const done = row.result ? (JSON.parse(row.result) as BulkResult) : null;
  const state = done ? "applied" : row.claimed_until === null && row.expires_at <= d.now() ? "expired" : "open";
  return {
    plan: row.id,
    op: row.op,
    count: row.count,
    state,
    expiresAt: iso(row.expires_at),
    applied: done?.applied ?? [],
    skipped: done?.skipped ?? [],
  };
}
