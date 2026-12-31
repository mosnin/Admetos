import { DRIVE_BULK_MAX_ITEMS, DRIVE_BULK_PLAN_SECONDS, DRIVE_BULK_UNDO_DAYS, DRIVE_EVENT_TYPES, driveUrn } from "@admetos/contracts";
import { fileFor, folderFor, folderRow } from "../access/authority.js";
import { checkRelocation } from "../access/delivery.js";
import { sameBoundary } from "../access/policy.js";
import { ARRANGE, KEEPER, REMOVE } from "../access/roles.js";
import { DriveError, type Drive } from "../core/context.js";
import { actorOf, canWrite, type Principal } from "../core/identity.js";
import { auditStmt, evActor, eventStmt, iso, type Guard } from "../core/journal.js";
import type { FileRow, FolderRow } from "../core/rows.js";
import { applyCopyPlan } from "./copy.js";
import {
  actorKey,
  BULK_LEASE_MS,
  finishPlan,
  stateOf,
  storePlan,
  type BulkOp,
  type BulkPlan,
  type BulkResult,
  type PlanItem,
  type PlanRow,
  type PriorState,
} from "./plans.js";
import { reviewedWhen, type MoveSeal } from "../move-review.js";
import { afterTrash, endEditLinksStmts } from "../sharing/revocation.js";
import { constantTimeEqual } from "../util.js";

/**
 * Plan a move, trash or restore of up to DRIVE_BULK_MAX_ITEMS files. Nothing changes: the answer lists what
 * would, file by file, with what is already done and what is refused, and a plan id and digest that
 * `applyBulkPlan` takes. Each file is checked exactly as its single tool (`moveFile`, `trash`, `restore`)
 * checks it, no more and no less.
 */
export async function planBulk(
  d: Drive,
  p: Principal,
  input: { op: BulkOp; files: string[]; folderId?: string | null },
  review?: { seal: MoveSeal; version: string; name: string },
): Promise<BulkPlan> {
  if (!canWrite(p)) throw new DriveError("forbidden", "This token cannot write to Files");
  const ids = [...new Set(input.files)];
  if (ids.length === 0) throw new DriveError("invalid", "Name at least one file");
  if (ids.length > DRIVE_BULK_MAX_ITEMS) throw new DriveError("invalid", `A plan names at most ${DRIVE_BULK_MAX_ITEMS} files`);
  let target: FolderRow | null = null;
  if (input.op === "move") {
    if (input.folderId === undefined) throw new DriveError("invalid", "A move names a folder, or null for the root");
    // As moveFile: the destination needs an editor, and must not be in the trash.
    if (input.folderId !== null) {
      target = (await folderFor(d, p, input.folderId, ARRANGE)).folder;
      if (target.trashed_at !== null) throw new DriveError("conflict", "That folder is in the trash");
    }
  } else if (input.folderId !== undefined) throw new DriveError("invalid", "Only a move names a folder");
  const out: BulkPlan = { plan: "", digest: "", op: input.op, count: 0, expiresAt: "", items: [], unchanged: [], refused: [] };
  const items: PlanItem[] = [];
  for (const id of ids) {
    let file: FileRow;
    try {
      // As the single tools: trashing asks what trash asks (an archive's keeper may), anything else an editor.
      file = (await fileFor(d, p, id, input.op === "trash" ? KEEPER : input.op === "restore" ? REMOVE : ARRANGE)).file;
    } catch (err) {
      if (!(err instanceof DriveError)) throw err;
      out.refused.push({ file: id, reason: err.code });
      continue;
    }
    let to: string | null = file.folder_id;
    if (input.op === "move") {
      if (!(await sameBoundary(d, file.folder_id, input.folderId ?? null))) {
        out.refused.push({ file: id, reason: "invalid" });
        continue;
      }
      if (target && (target.org_id !== file.org_id || target.space_kind !== file.space_kind || target.space_ref !== file.space_ref)) {
        out.refused.push({ file: id, reason: "invalid" });
        continue;
      }
      to = target?.id ?? null;
      if (file.folder_id === to) {
        out.unchanged.push({ file: id, reason: "already_there" });
        continue;
      }
    } else if (input.op === "trash") {
      if (file.trashed_at !== null) {
        out.unchanged.push({ file: id, reason: "already_trashed" });
        continue;
      }
    } else {
      if (file.trashed_at === null) {
        out.unchanged.push({ file: id, reason: "not_trashed" });
        continue;
      }
      // As restore: a file whose folder stays in the trash comes back to the root.
      if (file.folder_id && (await folderRow(d, file.folder_id))?.trashed_at !== null) to = null;
    }
    if (review) {
      if (
        input.op !== "move" ||
        review.version !== file.version_id ||
        review.name !== file.name ||
        review.seal.from !== file.folder_id ||
        review.seal.to !== to
      )
        throw new DriveError("conflict", "Review the file again");
      await checkRelocation(d, file.org_id, file.id, to);
    }
    items.push({ file: file.id, to, state: stateOf(file), ...(review ? { review: review.seal } : {}) });
    out.items.push({ file: file.id, name: file.name, from: file.folder_id, to: input.op === "trash" ? file.folder_id : to });
  }
  const stored = await storePlan(d, p, input.op, items, DRIVE_BULK_PLAN_SECONDS * 1000, null);
  await stored.stmt.run();
  return { ...out, plan: stored.id, digest: stored.digest, count: items.length, expiresAt: iso(stored.expiresAt) };
}

/**
 * Apply a plan exactly as it was made, by whoever made it, before it expires. Each item is checked again as
 * its single tool would check it, and changed only if the file's revision is still the one planned, in the
 * same transaction as its event, its audit row and its outcome: a file changed since is skipped and reported,
 * never changed with what it holds now. An apply holds the plan under a lease renewed with every item; if it
 * stops, whoever made the plan may apply it again once the lease runs out, which does only the items with no
 * outcome yet. Once every item has one, the answer and the plan that takes it back are made from the outcomes,
 * and a later apply answers that.
 */
export async function applyBulkPlan(d: Drive, p: Principal, input: { plan: string; digest: string; count: number }): Promise<BulkResult> {
  const read = () => d.db.prepare("SELECT * FROM bulk_plan WHERE id = ?").bind(input.plan).first<PlanRow>();
  const row = /^bpl_[A-Za-z0-9]{16,40}$/.test(input.plan) ? await read() : null;
  if (!row || row.org_id !== p.orgId || row.actor !== actorKey(p)) throw new DriveError("not_found", "No such plan");
  if (!canWrite(p)) throw new DriveError("forbidden", "This token cannot write to Files");
  if (!constantTimeEqual(row.digest, input.digest))
    throw new DriveError("conflict", "That digest is not this plan's; apply the plan you were shown");
  if (row.count !== input.count) throw new DriveError("conflict", `This plan changes ${row.count} files, not ${input.count}`);
  if (row.result) return JSON.parse(row.result) as BulkResult;
  const now = d.now();
  if (row.claimed_until === null && row.expires_at <= now) throw new DriveError("conflict", "This plan has expired; plan it again");
  // Begun, the plan is kept as long as the plan that would take it back, so it can be resumed and read back.
  const claimed = await d.db
    .prepare(
      `UPDATE bulk_plan SET claimed_until = ?1, expires_at = max(expires_at, ?2)
       WHERE id = ?3 AND result IS NULL AND ((claimed_until IS NULL AND expires_at > ?4) OR claimed_until <= ?4)`,
    )
    .bind(now + BULK_LEASE_MS, now + DRIVE_BULK_UNDO_DAYS * 86_400_000, row.id, now)
    .run();
  if (!claimed.meta.changes) {
    const again = await read();
    if (again?.result) return JSON.parse(again.result) as BulkResult;
    throw new DriveError("conflict", "This plan is being applied; try again in a few minutes");
  }

  const actor = actorOf(p);
  const items = JSON.parse(row.items) as PlanItem[];
  if (row.op === "copy") return applyCopyPlan(d, p, row, items);
  const done = new Set(
    (await d.db.prepare("SELECT n FROM bulk_plan_item WHERE plan_id = ?").bind(row.id).all<{ n: number }>()).results.map((r) => r.n),
  );
  const outcome = (n: number, file: string, what: "applied" | "skipped", reason: string | null, undo: PlanItem | null, guard?: Guard) =>
    d.db
      .prepare(
        `INSERT OR IGNORE INTO bulk_plan_item (plan_id, n, file_id, outcome, reason, undo) SELECT ?, ?, ?, ?, ?, ?${guard ? ` WHERE ${guard.when}` : ""}`,
      )
      .bind(row.id, n, file, what, reason, undo ? JSON.stringify(undo) : null, ...(guard?.args ?? []));
  const renew = () =>
    d.db.prepare("UPDATE bulk_plan SET claimed_until = ? WHERE id = ? AND result IS NULL").bind(d.now() + BULK_LEASE_MS, row.id);
  const folders = new Map<string, FolderRow | DriveError>();
  for (const [n, item] of items.entries()) {
    if (done.has(n)) continue;
    const at = d.now();
    const checkLocked = async (err: unknown) => {
      if (!String(err).includes("files_content_locked")) throw err;
      await d.db.batch([outcome(n, item.file, "skipped", "locked", null), renew()]);
    };
    if (item.file.startsWith("fld_")) {
      await d.db.batch(await folderPlanStmts(d, p, row, n, item, at, outcome, renew)).catch(checkLocked);
      continue;
    }
    let file: FileRow;
    try {
      file = (await fileFor(d, p, item.file, row.op === "trash" ? KEEPER : row.op === "restore" ? REMOVE : ARRANGE)).file;
      if (file.revision !== item.state.revision) throw new DriveError("conflict", "changed");
      // Only a move needs an editor on the folder it goes to, as moveFile does; a restore keeps its folder, as restore does.
      const destination = item.prior ? item.prior.folderId : row.op === "trash" ? file.folder_id : item.to;
      if (destination !== file.folder_id) await checkRelocation(d, file.org_id, item.file, destination);
      if (row.op === "move" && item.to !== null) {
        if (!folders.has(item.to)) {
          const f = await folderFor(d, p, item.to, ARRANGE).then(
            (r) => r.folder,
            (err: unknown) => (err instanceof DriveError ? err : Promise.reject(err)),
          );
          folders.set(item.to, f);
        }
        const folder = folders.get(item.to)!;
        if (folder instanceof DriveError) throw folder;
        if (folder.org_id !== file.org_id || folder.space_kind !== file.space_kind || folder.space_ref !== file.space_ref)
          throw new DriveError("invalid", "A file moves within its own space");
      }
    } catch (err) {
      if (!(err instanceof DriveError)) throw err;
      await d.db.batch([outcome(n, item.file, "skipped", err.message === "changed" ? "changed" : err.code, null), renew()]);
      continue;
    }
    const st = item.state;
    const prior = item.prior;
    // The file at the revision planned, and the folder it lands in out of the trash when it lands live, read in
    // the transaction that changes it: the outcome, the audit row, the event and the change are written only while
    // it holds. An undo that puts a file back into the trash puts it back under its folder whatever that folder is.
    const into = prior ? (prior.trashedAt === null ? prior.folderId : null) : row.op === "trash" ? null : item.to;
    if (
      (prior ? prior.folderId !== file.folder_id : row.op !== "trash" && item.to !== file.folder_id) &&
      !(await sameBoundary(d, file.folder_id, prior ? prior.folderId : item.to))
    ) {
      await d.db.batch([outcome(n, item.file, "skipped", "invalid", null), renew()]);
      continue;
    }
    const guard: Guard = {
      when: "EXISTS (SELECT 1 FROM file WHERE id = ? AND revision = ?) AND (? IS NULL OR EXISTS (SELECT 1 FROM folder WHERE id = ? AND trashed_at IS NULL))",
      args: [file.id, st.revision, into, into],
    };
    if (item.review) {
      const check = reviewedWhen(item.review, at);
      guard.when += " AND " + check.when;
      guard.args.push(...check.args);
    }
    // The whole state this changes, read at the revision the guard holds it to: an undo writes all of it back.
    const was: PriorState = { folderId: file.folder_id, trashedAt: file.trashed_at, trashedVia: file.trashed_via };
    const next: PriorState =
      prior ??
      (row.op === "move"
        ? { ...was, folderId: item.to }
        : row.op === "trash"
          ? { ...was, trashedAt: at, trashedVia: null }
          : { folderId: item.to, trashedAt: null, trashedVia: null });
    const back: PlanItem = {
      ...(item.review ? { review: item.review } : {}),
      file: file.id,
      to: was.folderId,
      state: { folderId: next.folderId, revision: st.revision + 1, trashed: next.trashedAt !== null },
      prior: was,
    };
    const subject = driveUrn("file", file.id);
    const base = { org: file.org_id, fileId: file.id, space: file.space_kind, by: evActor(actor) };
    const change = prior
      ? [
          row.op === "move"
            ? auditStmt(d, file.org_id, actor, "file.moved", file.id, { folder: prior.folderId, plan: row.id }, guard)
            : auditStmt(d, file.org_id, actor, row.op === "trash" ? "file.trashed" : "file.restored", file.id, { plan: row.id }, guard),
          row.op === "move"
            ? eventStmt(d, file.org_id, DRIVE_EVENT_TYPES.fileMoved, subject, { ...base, folderId: prior.folderId }, guard)
            : eventStmt(
                d,
                file.org_id,
                row.op === "trash" ? DRIVE_EVENT_TYPES.fileTrashed : DRIVE_EVENT_TYPES.fileRestored,
                subject,
                base,
                guard,
              ),
          d.db
            .prepare(
              `UPDATE file SET folder_id = ?, trashed_at = ?, trashed_via = ?, updated_at = CASE WHEN ? THEN ? ELSE updated_at END, revision = revision + 1 WHERE id = ? AND ${guard.when}`,
            )
            .bind(prior.folderId, prior.trashedAt, prior.trashedVia, row.op === "move" ? 1 : 0, at, file.id, ...guard.args),
        ]
      : row.op === "move"
        ? [
            auditStmt(
              d,
              file.org_id,
              actor,
              "file.moved",
              file.id,
              { folder: item.to, plan: row.id, ...(item.review ? { reviewed: 1 } : {}) },
              guard,
            ),
            eventStmt(d, file.org_id, DRIVE_EVENT_TYPES.fileMoved, subject, { ...base, folderId: item.to }, guard),
            d.db
              .prepare(`UPDATE file SET folder_id = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND ${guard.when}`)
              .bind(item.to, at, file.id, ...guard.args),
          ]
        : row.op === "trash"
          ? [
              auditStmt(d, file.org_id, actor, "file.trashed", file.id, { plan: row.id }, guard),
              eventStmt(d, file.org_id, DRIVE_EVENT_TYPES.fileTrashed, subject, base, guard),
              d.db
                .prepare(`UPDATE file SET trashed_at = ?, trashed_via = NULL, revision = revision + 1 WHERE id = ? AND ${guard.when}`)
                .bind(at, file.id, ...guard.args),
            ]
          : [
              auditStmt(d, file.org_id, actor, "file.restored", file.id, { plan: row.id }, guard),
              eventStmt(d, file.org_id, DRIVE_EVENT_TYPES.fileRestored, subject, base, guard),
              d.db
                .prepare(
                  `UPDATE file SET trashed_at = NULL, trashed_via = NULL, folder_id = ?, revision = revision + 1 WHERE id = ? AND ${guard.when}`,
                )
                .bind(item.to, file.id, ...guard.args),
            ];
    // The outcome first, under the same guard: an applied item and its record commit together or not at all.
    // If the guard fails, the second outcome records the skip; if it held, that insert is ignored.
    // A file this puts in the trash (a trash, or an undo that sends one back) loses its edit links in the same batch.
    const ends = next.trashedAt !== null ? endEditLinksStmts(d, file.org_id, actor, { sql: "SELECT ?", args: [file.id] }) : [];
    await d.db
      .batch([
        outcome(n, file.id, "applied", null, back, guard),
        ...change,
        ...ends,
        outcome(n, file.id, "skipped", "changed", null),
        renew(),
      ])
      .catch(checkLocked);
  }
  await afterTrash(d, p.orgId, actor);
  return finishPlan(d, p, row);
}

/**
 * A folder in a trash or restore plan: only a plan that takes a copy back names one (decision 20). Trashing it
 * trashes everything in it with it, as `trash` does, and restoring it brings back what went with it, as
 * `restore` does; each only while the folder is still as the plan found it, with the outcome in the same batch.
 */
async function folderPlanStmts(
  d: Drive,
  p: Principal,
  row: PlanRow,
  n: number,
  item: PlanItem,
  at: number,
  outcome: (
    n: number,
    file: string,
    what: "applied" | "skipped",
    reason: string | null,
    undo: PlanItem | null,
    guard?: Guard,
  ) => D1PreparedStatement,
  renew: () => D1PreparedStatement,
): Promise<D1PreparedStatement[]> {
  const actor = actorOf(p);
  let folder: FolderRow;
  try {
    folder = (await folderFor(d, p, item.file, row.op === "trash" ? KEEPER : REMOVE)).folder;
    if (row.op === "move") throw new DriveError("invalid", "changed");
  } catch (err) {
    if (!(err instanceof DriveError)) throw err;
    return [outcome(n, item.file, "skipped", err.message === "changed" ? "changed" : err.code, null), renew()];
  }
  const trashing = row.op === "trash";
  // Taking a copy back removes only what the copy made: a folder that now holds anything else (a file moved
  // or uploaded in, a new subfolder, live or trashed) is left alone and reported as changed since.
  // The copy is named on the item itself and carried through every undo and redo, however many came between.
  const copied =
    trashing && item.copyOf
      ? await d.db
          .prepare("SELECT id FROM bulk_plan WHERE id = ? AND op = 'copy' AND org_id = ?")
          .bind(item.copyOf, folder.org_id)
          .first<{ id: string }>()
      : null;
  // A copy whose plan is gone can no longer say what it made, so nothing in it is taken back.
  if (trashing && item.copyOf && !copied) return [outcome(n, folder.id, "skipped", "changed_since", null), renew()];
  const foreign: Guard | null = copied
    ? {
        when: `EXISTS (WITH RECURSIVE u(id) AS (SELECT ? UNION ALL SELECT f.id FROM folder f JOIN u ON f.parent_id = u.id)
          SELECT 1 FROM (SELECT id FROM u UNION ALL SELECT id FROM file WHERE folder_id IN (SELECT id FROM u)) x
          WHERE NOT EXISTS (SELECT 1 FROM json_each((SELECT items FROM bulk_plan WHERE id = ?)) j WHERE json_extract(j.value, '$.copy.id') = x.id))`,
        args: [folder.id, copied.id],
      }
    : null;
  const guard: Guard = trashing
    ? {
        when: `EXISTS (SELECT 1 FROM folder WHERE id = ? AND trashed_at IS NULL)${foreign ? ` AND NOT ${foreign.when}` : ""}`,
        args: [folder.id, ...(foreign?.args ?? [])],
      }
    : { when: "EXISTS (SELECT 1 FROM folder WHERE id = ? AND trashed_at IS NOT NULL AND trashed_via IS NULL)", args: [folder.id] };
  const back: PlanItem = {
    file: folder.id,
    to: folder.parent_id,
    state: { folderId: folder.parent_id, revision: 0, trashed: trashing },
    ...(item.copyOf ? { copyOf: item.copyOf } : {}),
  };
  const sub = `WITH RECURSIVE t(id) AS (SELECT ? UNION ALL SELECT f.id FROM folder f JOIN t ON f.parent_id = t.id) `;
  const change = trashing
    ? [
        d.db
          .prepare(
            `${sub}UPDATE folder SET trashed_at = ?, trashed_via = ? WHERE id IN (SELECT id FROM t) AND id <> ? AND trashed_at IS NULL AND ${guard.when}`,
          )
          .bind(folder.id, at, folder.id, folder.id, ...guard.args),
        d.db
          .prepare(
            `${sub}UPDATE file SET trashed_at = ?, trashed_via = ?, revision = revision + 1 WHERE folder_id IN (SELECT id FROM t) AND trashed_at IS NULL AND ${guard.when}`,
          )
          .bind(folder.id, at, folder.id, ...guard.args),
        auditStmt(d, folder.org_id, actor, "folder.trashed", folder.id, { plan: row.id }, guard),
        d.db.prepare(`UPDATE folder SET trashed_at = ? WHERE id = ? AND ${guard.when}`).bind(at, folder.id, ...guard.args),
        ...endEditLinksStmts(d, folder.org_id, actor, { sql: "SELECT id FROM file WHERE trashed_via = ?", args: [folder.id] }),
      ]
    : [
        d.db
          .prepare(`UPDATE file SET trashed_at = NULL, trashed_via = NULL, revision = revision + 1 WHERE trashed_via = ? AND ${guard.when}`)
          .bind(folder.id, ...guard.args),
        d.db
          .prepare(`UPDATE folder SET trashed_at = NULL, trashed_via = NULL WHERE trashed_via = ? AND ${guard.when}`)
          .bind(folder.id, ...guard.args),
        auditStmt(d, folder.org_id, actor, "folder.restored", folder.id, { plan: row.id }, guard),
        d.db.prepare(`UPDATE folder SET trashed_at = NULL WHERE id = ? AND ${guard.when}`).bind(folder.id, ...guard.args),
      ];
  const since = foreign ? [outcome(n, folder.id, "skipped", "changed_since", null, foreign)] : [];
  return [
    outcome(n, folder.id, "applied", null, back, guard),
    ...change,
    ...since,
    outcome(n, folder.id, "skipped", "changed", null),
    renew(),
  ];
}
