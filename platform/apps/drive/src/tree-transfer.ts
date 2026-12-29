import {
  DriveName,
  type DropApproval,
  type DropCommand,
  type FolderTransferReview,
  type TreeTransferCommand,
  type TreeTransferReplies,
} from "@admetos/contracts";
import { canRead, canWrite, DriveError, ensureOrg, pendingTransfers, type Drive } from "./drive.js";
import { bindTree, checkTreeRoot, reviewDrop } from "./drop.js";
import type { Person } from "./guest.js";
import { canonicalJson, constantTimeEqual, hmacSha256Hex, newId } from "./util.js";

type Input<T extends TreeTransferCommand["op"]> = Extract<TreeTransferCommand, { op: T }>;
type Row = {
  id: string;
  org_id: string;
  user_id: string;
  nonce: string;
  expires: number;
  created: number;
  space: DropCommand["space"];
  root: string | null;
  name: string;
  stamp: string;
  fingerprint: string;
  bytes: number;
  files: number;
  folders: number;
  revision: number;
  saved: number;
  discarded: number;
  empty_slots: string;
  created_dirs: number;
};
type Slot = { kind: "file" | "folder"; slot: number; ref: string; status: string | null };
const iso = (t: number) => new Date(t).toISOString();
const conflict = () => new DriveError("conflict", "Check the original folder, access and progress again");
const missing = () => new DriveError("not_found", "Folder upload unavailable");
const active = "expires>? AND (saved+discarded<files OR empty_left>0)";
const owner = "org_id=? AND user_id=?";

async function list(d: Drive, p: Person): Promise<TreeTransferReplies["folderTransfers"]> {
  const data = await d.db
    .prepare(
      `SELECT b.*,(SELECT count(*) FROM files_tree_slot WHERE batch=b.id AND kind='file') started
 FROM files_tree_batch b WHERE ${owner} AND ${active} ORDER BY created DESC,id LIMIT 12`,
    )
    .bind(p.orgId, p.userId, d.now())
    .all<Row & { started: number }>();
  return data.results.map((b) => ({
    id: b.id,
    revision: b.revision,
    name: b.name,
    salt: b.nonce,
    created: iso(b.created),
    expires: iso(b.expires),
    bytes: b.bytes,
    files: b.files,
    folders: b.folders,
    saved: b.saved,
    discarded: b.discarded,
    started: b.started,
    createdFolders: b.created_dirs,
  }));
}

async function start(d: Drive, p: Person, a: Input<"startFolderTransfer">) {
  const now = d.now();
  if (!DriveName.safeParse(a.name).success || a.drop.expires > now + 86400000) throw conflict();
  await ensureOrg(d, p.orgId, p.personal);
  const current = await checkTreeRoot(d, p, a.space, a.drop);
  const empty = a.empty ?? [];
  if (a.files + empty.length > 2000 || new Set(empty).size !== empty.length || empty.some((n) => n === 0 || n >= a.folders))
    throw conflict();
  const slots = JSON.stringify(empty);
  const id = newId("trq");
  const insert = d.db
    .prepare(
      `INSERT OR IGNORE INTO files_tree_batch
 (id,org_id,user_id,nonce,expires,created,space,root,name,stamp,fingerprint,bytes,files,folders,empty_slots,empty_left)
 SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?
 WHERE NOT EXISTS(SELECT 1 FROM departed WHERE org_id=? AND user_id=?)
 AND NOT EXISTS(SELECT 1 FROM org_usage WHERE org_id=? AND deleting=1)
 AND (SELECT count(*) FROM files_tree_batch WHERE ${owner} AND ${active})<12
 AND (SELECT count(*) FROM files_tree_batch WHERE ${owner} AND expires>?)<256`,
    )
    .bind(
      id,
      p.orgId,
      p.userId,
      a.drop.nonce,
      a.drop.expires,
      now,
      a.space,
      a.drop.root,
      a.name,
      current.stamp,
      a.fingerprint,
      a.bytes,
      a.files,
      a.folders,
      slots,
      empty.length,
      p.orgId,
      p.userId,
      p.orgId,
      p.orgId,
      p.userId,
      now,
      p.orgId,
      p.userId,
      now,
    );
  await d.db.batch([...current.guards, insert]).catch(() => {
    throw conflict();
  });
  // Return the same receipt after a lost response. A new generation or
  // changed source is never silently attached to an old upload.
  const row = await d.db
    .prepare(`SELECT * FROM files_tree_batch WHERE ${owner} AND nonce=? AND ${active}`)
    .bind(p.orgId, p.userId, a.drop.nonce, d.now())
    .first<Row>();
  if (!row) throw new DriveError("rate_limited", "Finish or forget another folder upload before saving more recovery information");
  if (
    row.revision !== 1 ||
    row.stamp !== current.stamp ||
    row.space !== a.space ||
    row.fingerprint !== a.fingerprint ||
    row.files !== a.files ||
    row.folders !== a.folders ||
    row.empty_slots !== slots ||
    row.bytes !== a.bytes ||
    row.expires !== a.drop.expires ||
    row.name !== a.name
  )
    throw conflict();
  return bindTree(d, a.drop, row.id, 1);
}

// Match the extra ancestor facts rejected at individual upload time.
// Check previously created branches on review and again in the takeover
// transaction. A skipped empty directory never follows a real folder.
const intact = `NOT EXISTS (
 SELECT 1 FROM files_tree_slot s LEFT JOIN folder f ON f.id=s.ref AND f.org_id=files_tree_batch.org_id
 WHERE s.batch=files_tree_batch.id AND s.kind='folder' AND substr(s.ref,1,1)<>'~'
 AND (f.drop_batch IS NOT files_tree_batch.id OR f.trashed_at IS NOT NULL
  OR f.created_by_type<>'user' OR f.created_by<>files_tree_batch.user_id
  OR f.remember_by IS NOT NULL
  OR EXISTS(SELECT 1 FROM files_share_lock l WHERE l.target_id=s.ref)
  OR EXISTS(SELECT 1 FROM file_assignment a WHERE a.target_id=s.ref)
  OR EXISTS(SELECT 1 FROM share g WHERE g.target_id=s.ref AND g.target_kind='folder' AND g.role<>'upload'
    AND (g.expires_at IS NULL OR g.expires_at>?))
  OR EXISTS(SELECT 1 FROM file_invitation i WHERE i.target_id=s.ref AND i.state IN ('accepted','pending') AND i.expires_at>?)
 ))`;
async function inspect(d: Drive, p: Person, a: Input<"reviewFolderTransfer" | "resumeFolderTransfer">) {
  const row = await d.db
    .prepare(`SELECT *,${intact} AS intact FROM files_tree_batch WHERE id=? AND ${owner} AND ${active}`)
    .bind(d.now(), d.now(), a.id, p.orgId, p.userId, d.now())
    .first<Row & { intact: number }>();
  if (!row) throw missing();
  if (!row.intact || row.revision !== a.revision || !constantTimeEqual(row.fingerprint, a.fingerprint)) throw conflict();
  const { approval, ...destination } = await reviewDrop(d, p, { op: "reviewDrop", space: row.space, folder: row.root }, row);
  const root = await checkTreeRoot(d, p, row.space, approval);
  if (root.stamp !== row.stamp) throw conflict();
  const slots = await d.db
    .prepare(
      `SELECT s.kind,s.slot,s.ref,u.status FROM files_tree_slot s
 LEFT JOIN upload u ON s.kind='file' AND s.ref=u.id AND u.org_id=? AND u.by_type='user' AND u.by_id=?
 WHERE s.batch=? ORDER BY s.kind,s.slot`,
    )
    .bind(p.orgId, p.userId, row.id)
    .all<Slot>();
  const pending = slots.results.some((s) => s.status === "open") ? (await pendingTransfers(d, p)).items : [];
  const folders: number[] = [],
    files: FolderTransferReview["files"] = [];
  for (const s of slots.results) {
    if (s.kind === "folder") {
      folders.push(s.slot);
      continue;
    }
    const t = pending.find((item) => item.id === s.ref);
    if (t?.review && t.destination && !t.busy && !t.inspection) files.push({ slot: s.slot, state: "reserved", transfer: t });
    else
      files.push({
        slot: s.slot,
        state: s.status === "completed" ? "saved" : s.status === "aborted" || s.ref.startsWith("~") ? "discarded" : "unavailable",
      });
  }
  const state = { space: row.space, root: row.root, destination, folders, files };
  const proof = await hmacSha256Hex(
    d.urlSecret,
    "files.folder.review.v1\n" + canonicalJson([row.id, row.revision, row.fingerprint, approval, state]),
  );
  if (a.op === "reviewFolderTransfer") return { ...state, proof };
  if (!constantTimeEqual(a.proof, proof)) throw conflict();
  // Retire other tabs' authority to start new entries. Each existing
  // reservation still needs its own exact part proof and handle rotation.
  const advance = d.db
    .prepare(
      `UPDATE files_tree_batch SET revision=revision+1
 WHERE id=? AND ${owner} AND revision=? AND ${active}
 AND (SELECT count(*) FROM files_tree_slot WHERE batch=?)=? AND ${intact}`,
    )
    .bind(row.id, p.orgId, p.userId, row.revision, d.now(), row.id, slots.results.length, d.now(), d.now());
  const applied = await d.db.batch([...root.guards, advance]).catch(() => {
    throw conflict();
  });
  if (applied.at(-1)?.meta.changes !== 1) throw conflict();
  return bindTree(d, approval, row.id, row.revision + 1);
}

export async function handleTreeTransfer(
  d: Drive,
  p: Person,
  a: TreeTransferCommand,
): Promise<TreeTransferReplies[keyof TreeTransferReplies]> {
  if (p.guest || p.consent || !p.filesSession || !canRead(p) || !canWrite(p)) throw missing();
  switch (a.op) {
    case "folderTransfers":
      return list(d, p);
    case "startFolderTransfer":
      return start(d, p, a);
    case "reviewFolderTransfer":
    case "resumeFolderTransfer":
      return inspect(d, p, a);
    case "cancelFolderEntries": {
      // A start that won this race is aborted through its private upload
      // handle. Never replace or cancel another tab's existing reservation.
      const values = [...a.files.map((n) => ["file", n]), ...a.empty.map((n) => ["folder", n])];
      if (!values.length || values.length > 2000) throw conflict();
      const result = await d.db
        .prepare(
          `INSERT OR IGNORE INTO files_tree_slot(batch,kind,slot,ref)
 SELECT b.id, json_extract(j.value,'$[0]'), json_extract(j.value,'$[1]'), '~'||b.id||':'||j.value
 FROM files_tree_batch b, json_each(?) j WHERE b.id=? AND b.org_id=? AND b.user_id=? AND b.revision=? AND b.expires>?
 AND CASE WHEN json_extract(j.value,'$[0]')='file' THEN json_extract(j.value,'$[1]')<b.files
 ELSE json_extract(j.value,'$[1]') IN (SELECT value FROM json_each(b.empty_slots)) END`,
        )
        .bind(JSON.stringify(values), a.id, p.orgId, p.userId, a.revision, d.now())
        .run();
      if (
        !result.meta.changes &&
        !(await d.db
          .prepare(`SELECT 1 FROM files_tree_batch WHERE id=? AND ${owner} AND revision=? AND expires>?`)
          .bind(a.id, p.orgId, p.userId, a.revision, d.now())
          .first())
      )
        throw missing();
      return null;
    }
    case "forgetFolderTransfer": {
      const r = await d.db
        .prepare(`DELETE FROM files_tree_batch WHERE id=? AND ${owner} AND revision=?`)
        .bind(a.id, p.orgId, p.userId, a.revision)
        .run();
      if (!r.meta.changes) throw missing();
      return null;
    }
  }
}

/** D1 guard and position claim are committed with the folder or upload
 * itself. Racing starts cannot both charge the account or publish an item. */
export function treeSlotWrites(d: Drive, drop: DropApproval | undefined, kind: "folder" | "file", ref: string, name: string) {
  if (!drop?.tree) return [];
  const { id, revision, slot } = drop.tree;
  return [
    d.db
      .prepare(
        `INSERT INTO files_upload_guard(valid) SELECT EXISTS(
     SELECT 1 FROM files_tree_batch WHERE id=? AND revision=? AND expires>? AND nonce=? AND expires=?
     AND ?<${kind === "folder" ? "folders" : "files"}
     AND (?=0 OR name=?)
   )`,
      )
      .bind(id, revision, d.now(), drop.nonce, drop.expires, slot, kind === "folder" && slot === 0 ? 1 : 0, name),
    d.db.prepare("INSERT INTO files_tree_slot(batch,kind,slot,ref) VALUES (?,?,?,?)").bind(id, kind, slot, ref),
  ];
}
export function isTreeConflict(err: unknown) {
  return /upload_target_unavailable|UNIQUE constraint failed: files_tree_slot\./.test(String(err));
}

/** Only reuse the exact folder created for that slot. A rename, move or
 * deletion must not redirect later files into a same-name directory. */
export async function existingTreeFolder(d: Drive, drop: DropApproval, org: string, parent: string | null, name: string) {
  const { id, revision, slot } = drop.tree!;
  const row = await d.db
    .prepare(
      `SELECT f.id FROM files_tree_slot s
 LEFT JOIN files_tree_batch b ON b.id=s.batch AND b.org_id=? AND b.revision=? AND b.expires>? AND b.nonce=?
 LEFT JOIN folder f ON f.id=s.ref AND f.org_id=b.org_id AND f.drop_batch=b.id AND f.parent_id IS ?
 AND f.name=? AND f.trashed_at IS NULL AND f.created_by_type='user' AND f.created_by=b.user_id
 WHERE s.batch=? AND s.kind='folder' AND s.slot=?`,
    )
    .bind(org, revision, d.now(), drop.nonce, parent, name, id, slot)
    .first<{ id: string | null }>();
  if (row && !row.id) throw conflict();
  return row?.id;
}
