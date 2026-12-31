import {
  DRIVE_MAX_DEPTH,
  DropApproval,
  type DropCommand,
  type DropReplies,
  type DriveSpace,
  type ReplacementReview,
} from "@admetos/contracts";
import { placeFor } from "./access/destinations.js";
import { visibleItem } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import type { Person, Principal } from "./core/identity.js";
import { reviewMove, reviewedWhen, type MoveSeal } from "./move-review.js";
import { fileState } from "./access-state.js";
import { canonicalJson, constantTimeEqual, hmacSha256Hex, sha256Hex } from "./util.js";

type Place = { kind: DriveSpace["kind"]; ref: string; folderId: string | null };
const stale = () => new DriveError("conflict", "Review the current upload destination and sharing again");
function sender(p: Person) {
  return [p.userId, p.orgId, p.personal, p.filesSession ?? null];
}
const seal = (d: Drive, data: unknown) => hmacSha256Hex(d.urlSecret, "files.upload.review.v1\n" + canonicalJson(data));

async function location(d: Drive, folder: string | null) {
  if (!folder) return;
  const info = await reviewMove(d, null, folder, d.now());
  if (!info) throw stale();
  return info;
}
async function approval(d: Drive, p: Person, place: Place, path: MoveSeal | undefined, nonce: string, expires: number) {
  const base = { root: place.folderId, nonce, expires };
  return { ...base, proof: await seal(d, [sender(p), base, place, path?.value ?? null]) };
}

/** Return only the chosen folder's own visible name. The opaque approval
 * covers the full path, including restricted parents, without naming them.
 * Counts reflect inherited grants, not a count of individual recipients. */
export async function reviewDrop(
  d: Drive,
  p: Person,
  a: DropCommand,
  receipt?: Pick<DropApproval, "nonce" | "expires">,
): Promise<DropReplies["reviewDrop"]> {
  if (p.guest) throw stale();
  const space: DriveSpace =
    a.space === "private"
      ? { kind: "private", userId: p.userId }
      : a.space === "workspace"
        ? { kind: "workspace" }
        : { kind: "team", teamId: a.space.slice(5) };
  const place = await placeFor(d, p, space, a.folder);
  if (place.kind === "app") throw stale();
  const path = await location(d, a.folder);
  const folder = a.folder ? (await visibleItem(d, p, a.folder))?.folder : undefined;
  if (a.folder && !folder) throw stale();
  return {
    ...(folder ? { name: folder.name } : {}),
    ...(p.filesSession && !p.consent ? {folderRecovery:true as const} : {}),
    audience: audience(p, place),
    levels: Math.max(0, DRIVE_MAX_DEPTH - 1 - (path?.ancestors.length ?? 0)),
    rootLevels: DRIVE_MAX_DEPTH - 1,
    access: path?.add ?? [],
    approval: await approval(d, p, place, path?.seal, receipt?.nonce ?? crypto.randomUUID(), receipt?.expires ?? d.now() + 24 * 3600000),
  };
}

function audience(p: Person, place: Place): DropReplies["reviewDrop"]["audience"] {
  if (place.kind === "team") return "team";
  if (place.kind === "private") return place.ref === p.userId ? "self" : "shared";
  return p.personal ? "account" : "workspace";
}

// A same-name replacement also inherits direct file permissions, verified
// invitations and apps that follow the latest version of the original.
const replacement = `SELECT json_array((
 ${fileState}
),(
 SELECT json_group_array(json_array(id,state,role,expires_at)) FROM
 (SELECT id,state,role,expires_at FROM file_invitation WHERE org_id=? AND target_id=? AND state IN ('accepted','pending') AND expires_at>? ORDER BY id LIMIT 513)
),(
 SELECT json_group_array(json_array(id,installation,action,expires_at)) FROM
 (SELECT id,installation,action,expires_at FROM files_app_grant WHERE org_id=? AND file_id=? AND revoked_at IS NULL AND version_id IS NULL AND expires_at>? ORDER BY id LIMIT 513)
)) AS value`;
async function fileSnapshot(d: Drive, org: string, person: string, id: string, version: string, folder: string | null) {
  const now = d.now();
  const args = [now, JSON.stringify([person]), id, org, org, id, now, org, id, now];
  const value = (
    await d.db
      .prepare(replacement)
      .bind(...args)
      .first<{ value: string }>()
  )?.value;
  if (!value || value.length > 48000) throw stale();
  const parts = JSON.parse(value);
  const parsed = typeof parts[0] === "string" ? JSON.parse(parts[0]) : parts[0];
  if (!parsed || parsed[0] !== version || parsed[3] !== folder) throw stale();
  // SQLite can strip the JSON subtype from scalar subqueries.
  function count(entries: unknown) {
    const list = typeof entries === "string" ? JSON.parse(entries) : entries;
    if (!Array.isArray(list) || list.length > 512) throw stale();
    return list.length;
  }
  return { value, args, direct: count(parsed[8]), external: count(parts[1]), apps: count(parts[2]) };
}
async function replacementProof(d: Drive, p: Person, id: string, next: Awaited<ReturnType<typeof fileSnapshot>>) {
  return seal(d, ["replace", sender(p), id, next.value]);
}
export async function reviewReplacement(
  d: Drive,
  p: Person,
  id: string,
  version: string,
  folder: string | null,
): Promise<ReplacementReview | undefined> {
  if (p.guest) return;
  try {
    const check = await fileSnapshot(d, p.orgId, p.userId, id, version, folder);
    return { proof: await replacementProof(d, p, id, check), direct: check.direct, external: check.external, apps: check.apps };
  } catch (err) {
    if (err instanceof DriveError && err.code === "conflict") return;
    throw err;
  }
}

type Existing = { id: string; version: string };

/** Bind the displayed destination and inherited access to this reservation,
 * including ancestors the uploader isn't allowed to see. Never broaden an
 * existing drop approval when resuming after a restart. */
export async function recoveryAudience(
  d: Drive,
  p: Person,
  place: Place,
  destination: string,
  transfer: { id: string; parts_revision: number; drop_review: string | null },
) {
  if (p.guest || place.kind === "app") throw stale();
  const current = await snapshot(d, p.orgId, p.userId, place);
  if (transfer.drop_review && transfer.drop_review !== current.stamp) throw stale();
  const scope = { audience: audience(p, place), access: current.point?.add ?? [] };
  const proof = await seal(d, ["recovery", sender(p), transfer.id, transfer.parts_revision, destination, scope, current.stamp]);
  return { review: { ...scope, proof }, stamp: current.stamp };
}

async function snapshot(d: Drive, org: string, person: string, place: Place, existing?: Existing) {
  const point = await location(d, place.folderId);
  const extra = existing ? await fileSnapshot(d, org, person, existing.id, existing.version, place.folderId) : undefined;
  const stamp = await sha256Hex(canonicalJson([org, person, place, point?.seal.value ?? null, existing ?? null, extra?.value ?? null]));
  const guard = (test: string, args: unknown[]) => d.db.prepare(`INSERT INTO files_upload_guard(valid) SELECT (${test})`).bind(...args);
  const path = point ? reviewedWhen(point.seal, d.now()) : undefined;
  return {
    point,
    extra,
    stamp,
    guards: [...(path ? [guard(path.when, path.args)] : []), ...(extra ? [guard(`(${replacement})=?`, [...extra.args, extra.value])] : [])],
  };
}

/** A recovery grant belongs to one review, generation and session. A
 * signed generation covers the whole batch. D1 bounds individual slots. */
export async function bindTree(d: Drive, base: DropApproval, id: string, revision: number): Promise<DropApproval> {
  if (base.replace || base.sources || base.tree) throw stale();
  const proof = await seal(d, ["folder-transfer", base.proof, id, revision]);
  return { ...base, proof, tree: { id, revision, slot: 0 } };
}
export async function checkTreeRoot(d: Drive, p: Person, space: DropCommand["space"], drop: DropApproval) {
  if (drop.replace || drop.sources || drop.tree) throw stale();
  const where: DriveSpace =
    space === "workspace"
      ? { kind: "workspace" }
      : space === "private"
        ? { kind: "private", userId: p.userId }
        : { kind: "team", teamId: space.slice(5) };
  const place = await placeFor(d, p, where, drop.root);
  return beginDrop(d, p, place, drop);
}

/** A folder import expands only under the reviewed root, through new
 * directories created for this batch. It must not follow an old sibling or
 * a grant added to a nested directory while the upload was in progress. */
export async function beginDrop(d: Drive, p: Principal, place: Place, raw: DropApproval, existing?: Existing, entry?: "file" | "folder") {
  const parsed = DropApproval.safeParse(raw);
  if (!parsed.success || p.kind !== "person" || p.guest || place.kind === "app") throw stale();
  const input = parsed.data;
  const { root, expires, nonce } = input;
  if (expires <= d.now() || !!existing !== !!input.replace) throw stale();
  const current = await snapshot(d, p.orgId, p.userId, place, existing);
  const top = place.folderId === root ? current.point : await location(d, root);
  const base = await approval(d, p, { ...place, folderId: root }, top?.seal, nonce, expires);
  const tree = input.tree;
  if (
    tree &&
    (!entry ||
      !p.filesSession ||
      p.consent ||
      input.sources ||
      existing ||
      (place.folderId === root) !== (entry === "folder" && tree.slot === 0))
  )
    throw stale();
  const expected = tree ? await bindTree(d, base, tree.id, tree.revision) : base;
  if (!constantTimeEqual(input.proof, expected.proof)) throw stale();
  if (existing && (!current.extra || !constantTimeEqual(input.replace!, await replacementProof(d, p, existing.id, current.extra))))
    throw stale();
  if (
    tree &&
    !(await d.db
      .prepare("SELECT 1 FROM files_tree_batch WHERE id=? AND org_id=? AND user_id=? AND nonce=? AND revision=? AND expires>?")
      .bind(tree.id, p.orgId, p.userId, input.nonce, tree.revision, d.now())
      .first())
  )
    throw stale();
  const batch = tree?.id ?? (await sha256Hex(input.proof));
  if (place.folderId !== root) {
    if (!current.point || (root && !current.point.ancestors.includes(root)) || existing) throw stale();
    const added = current.point.ancestors.filter((id) => !top?.ancestors.includes(id));
    if (!added.length) throw stale();
    const ok = await d.db
      .prepare(
        "SELECT COUNT(*) n FROM folder WHERE id IN(SELECT value FROM json_each(?)) AND org_id=? AND created_by_type='user' AND created_by=? AND drop_batch=? AND trashed_at IS NULL",
      )
      .bind(JSON.stringify(added), p.orgId, p.userId, batch)
      .first<{ n: number }>();
    if (ok?.n !== added.length) throw stale();
    // Compare exact ancestor rows from both reads to avoid combining
    // facts from different versions of the parent.
    const rows = JSON.parse(current.point.seal.value) as unknown[][];
    const inherited = rows.filter((row) => !added.includes(String(row[1])));
    if (
      rows.some((row) => added.includes(String(row[1])) && row[2] !== "folder") ||
      canonicalJson(inherited) !== canonicalJson(JSON.parse(top?.seal.value ?? "[]"))
    )
      throw stale();
  }
  return { stamp: current.stamp, guards: current.guards, batch };
}
/** Earlier tabs did not submit an audience review. For an ordinary new
 * file we can still reject a path that moved or gained readers since the
 * reservation. Check at publication, including a delayed scanner or cron
 * completion. A grant in the same millisecond has no provable ordering. */
export function guardEarlierDestination(d: Drive, uploadId: string) {
  return d.db.prepare(`
    WITH RECURSIVE path(id) AS (
      SELECT folder_id FROM upload WHERE id=?1
      UNION SELECT f.parent_id FROM folder f JOIN path p ON p.id=f.id WHERE f.parent_id IS NOT NULL
    )
    INSERT INTO files_upload_guard(valid)
    SELECT NOT EXISTS (
      SELECT 1 FROM path p LEFT JOIN folder f ON f.id=p.id
      WHERE f.id IS NULL OR f.org_id<>u.org_id OR f.space_kind<>u.space_kind OR f.space_ref<>u.space_ref
        OR f.trashed_at IS NOT NULL OR (f.remember_by IS NOT NULL AND f.remember_at>=u.created_at)
        OR EXISTS (SELECT 1 FROM audit_log a WHERE a.target=p.id AND a.at>=u.created_at AND a.action='folder.moved')
        OR EXISTS (SELECT 1 FROM share s WHERE s.target_kind='folder' AND s.target_id=p.id AND s.org_id=u.org_id
          AND s.role<>'upload' AND s.created_at>=u.created_at AND (s.expires_at IS NULL OR s.expires_at>?2)
          AND NOT (s.grantee_kind='person' AND s.grantee_id=u.by_id))
        OR EXISTS (SELECT 1 FROM file_invitation i WHERE i.org_id=u.org_id AND i.target_id=p.id
          AND i.state IN ('pending','accepted') AND i.expires_at>?2 AND i.updated_at>=u.created_at)
    ) FROM upload u WHERE u.id=?1
  `).bind(uploadId, d.now());
}

export async function publishDrop(
  d: Drive,
  u: {
    drop_review: string | null;
    by_id: string;
    org_id: string;
    space_kind: Place["kind"];
    space_ref: string;
    folder_id: string | null;
    replace_file_id: string | null;
    base_version_id: string | null;
  },
) {
  const current = await snapshot(
    d,
    u.org_id,
    u.by_id,
    { kind: u.space_kind, ref: u.space_ref, folderId: u.folder_id },
    u.replace_file_id ? { id: u.replace_file_id, version: u.base_version_id! } : undefined,
  );
  if (u.drop_review !== current.stamp) throw stale();
  return current.guards;
}
