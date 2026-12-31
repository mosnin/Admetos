import { DRIVE_READ_SCOPE, type DriveCaller, type FileAccess, type FileAccessSource } from "@admetos/contracts";
import { fileFor, fileNode, folderFor, folderNode, levelOn } from "./authority.js";
import { recipientPermissions } from "./delivery.js";
import { copyable, shareState } from "./policy.js";
import { EDITOR, LIBRARIAN, libraryHint, MANAGER, NONE, ROLE_LEVEL, roleFor, VIEWER } from "./roles.js";
import { visiblePage } from "./visibility.js";
import { DriveError, type Drive } from "../core/context.js";
import { actorOf, canWrite, type Principal } from "../core/identity.js";
import { auditStmt } from "../core/journal.js";
import { currentActor } from "../current.js";

export async function sharingControls(d: Drive, p: Principal, id: string, editorsCanShare?: boolean) {
  if (p.kind !== "person" || p.guest) throw new DriveError("forbidden", "Only people can manage sharing");
  const { level } = id.startsWith("fld_") ? await folderFor(d, p, id, VIEWER) : await fileFor(d, p, id, VIEWER);
  const manager = level >= LIBRARIAN && canWrite(p);
  let rule = await shareState(d, id);
  if (editorsCanShare !== undefined) {
    if (!manager || rule.limited || rule.inherited)
      throw new DriveError("forbidden", "Sharing is controlled by a manager or a parent folder");
    await d.db.batch([
      editorsCanShare
        ? d.db.prepare("DELETE FROM files_share_lock WHERE target_id=? AND org_id=?").bind(id, p.orgId)
        : d.db
            .prepare("INSERT OR IGNORE INTO files_share_lock(target_id,org_id,created_by,created_at) VALUES (?,?,?,?)")
            .bind(id, p.orgId, p.userId, d.now()),
      auditStmt(d, p.orgId, actorOf(p), "share.control", id, { editorsCanShare: editorsCanShare ? 1 : 0 }),
    ]);
    rule = await shareState(d, id);
  }
  const audience = (await recipientPermissions(d, p.orgId, id)).denied;
  return {
    ...rule,
    manager,
    canShare: manager || (!rule.locked && level >= EDITOR && canWrite(p)),
    ...(audience.length ? { audience } : {}),
  };
}

/** Resolve an agent's Files permissions without issuing a token, changing the
 * audience, or implying that Chat can grant the agent an execution scope.
 * A pinned link may point to an older revision. The caller cannot use this
 * to discover the names or rights of agents on an inaccessible file. */
export async function agentAccess(d: Drive, p: Principal, id: string, agentId: string, version?: string) {
  if (p.kind !== "person" || p.guest) throw new DriveError("forbidden", "Only workspace members can attach files");
  const { file, level } = await fileFor(d, p, id, VIEWER);
  copyable(p, file, file.scan);
  const rule = await shareState(d, id);
  if (rule.limited || file.space_kind === "app") throw new DriveError("forbidden", "This file cannot be attached here");
  if (
    version &&
    version !== file.version_id &&
    !(await d.db.prepare("SELECT 1 FROM file_version WHERE id=? AND file_id=? AND scan='clean'").bind(version, id).first())
  )
    throw new DriveError("not_found", "This revision is unavailable");
  const subject: Principal = { kind: "agent", orgId: p.orgId, agentId, scopes: [DRIVE_READ_SCOPE] };
  const role = roleFor(await levelOn(d, subject, fileNode(file)));
  const edit = canWrite(p) && level >= EDITOR;
  const audience = (await recipientPermissions(d, p.orgId, id)).denied;
  const connect = edit && !audience.includes("apps"),
    grant = connect && !audience.includes("share") && (!rule.locked || level >= MANAGER);
  return { role, versionId: file.version_id, canShare: grant, canPin: connect, canCopy: grant && !audience.includes("copy") };
}

/** Resolve the same grants used by fileFor, without the fast path that stops
 * at the first editor. The session verifies membership. Accounts checks
 * agents independently, and only editors may review another recipient. */
export async function accessReport(
  d: Drive,
  p: Principal,
  id: string,
  member?: { userId: string; role: DriveCaller["role"] },
  explain = false,
  agentId?: string,
): Promise<FileAccess> {
  if (p.kind !== "person" || p.guest || (member && agentId)) throw new DriveError("forbidden", "Only members can review access");
  const need = agentId || (member && member.userId !== p.userId) ? EDITOR : VIEWER;
  const node = id.startsWith("fld_")
    ? folderNode((await folderFor(d, p, id, need)).folder)
    : fileNode((await fileFor(d, p, id, need)).file);
  if (node.org_id !== p.orgId) throw new DriveError("not_found", "Unavailable");
  const subject = agentId
    ? await currentActor(d, { kind: "agent", agentId, orgId: p.orgId, scopes: [DRIVE_READ_SCOPE] })
    : member
      ? { ...p, ...member }
      : p;
  if (!subject) throw new DriveError("not_found", "Recipient unavailable");
  const sources: FileAccessSource[] = [];
  const inherited = new Map<number, string>();
  const level = await levelOn(d, subject, node, sources, inherited);
  const locations: FileAccess["locations"] = {};
  if (explain && inherited.size) {
    // A direct editor of a file need not be able to open its parent. Resolve
    // the locations against the reviewer, independently of the grantee.
    const parents = await visiblePage(d, p, [...new Set(inherited.values())]);
    for (const [index, parent] of inherited) {
      const f = parents.get(parent)?.folder;
      if (f) locations[index] = { id: f.id, name: f.name };
    }
  }
  const without: FileAccess["without"] = {};
  for (const grant of sources)
    if (grant.grant) {
      without[grant.grant] = roleFor(
        Math.min(level, Math.max(NONE, ...sources.filter((s) => s.grant !== grant.grant).map((s) => ROLE_LEVEL[s.role]))),
      );
    }
  const ceiling = level < EDITOR && sources.some((s) => s.via === "team") ? roleFor(level) : "none";
  return {
    ...(ceiling !== "none" ? { ceiling } : {}),
    ...libraryHint(node.space_kind, level),
    role: roleFor(level),
    manager: level >= LIBRARIAN,
    sources,
    without,
    ...(Object.keys(locations).length ? { locations } : {}),
  };
}
