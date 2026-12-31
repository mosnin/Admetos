import {
  DRIVE_EDIT_LINK_UPLOADS,
  DRIVE_EVENT_TYPES,
  DRIVE_MAX_EDIT_LINK_DAYS,
  DRIVE_MAX_LINK_DAYS,
  DRIVE_READ_SCOPE,
  driveUrn,
  type DriveGrantee,
  type DriveRole,
  type DriveShareRole,
} from "@admetos/contracts";
import { fileFor, fileNode, folderFor, folderNode } from "../access/authority.js";
import { enforce, forRecipient } from "../access/delivery.js";
import { mayLink, requireShare } from "../access/policy.js";
import { EDITOR, MANAGER } from "../access/roles.js";
import { DriveError, type Drive } from "../core/context.js";
import { actorOf, type Principal } from "../core/identity.js";
import { auditStmt, evActor, eventStmt, type Guard } from "../core/journal.js";
import { currentActor } from "../current.js";
import { requireLinks } from "../guest.js";
import { editLinksOn } from "./edits.js";
import { abortRequestUploads } from "./revocation.js";
import { newId, randomText, sha256Hex } from "../util.js";

/** Update a named grant in place. Public, upload and cross-workspace links
 * use their own consent and expiry paths, and cannot be promoted here. */
export async function updateGrant(
  d: Drive,
  p: Principal,
  id: string,
  role: DriveRole,
  expiresAt: string | null,
  expected?: { role: DriveRole; expiresAt: string | null },
) {
  const grant = await d.db
    .prepare(
      "SELECT target_id,grantee_kind,grantee_id,role,expires_at FROM share WHERE id=? AND org_id=? AND grantee_kind<>'link' AND (expires_at IS NULL OR expires_at>?)",
    )
    .bind(id, p.orgId, d.now())
    .first<{ target_id: string; grantee_kind: string; grantee_id: string; role: DriveRole; expires_at: number | null }>();
  if (!grant || p.kind !== "person") throw new DriveError("not_found", "Share unavailable");
  if (
    expected &&
    (expected.role !== grant.role || (expected.expiresAt === null ? null : Date.parse(expected.expiresAt)) !== grant.expires_at)
  )
    throw new DriveError("conflict", "Access changed. Review the latest role and expiration.");
  if (grant.grantee_kind === "workspace" && grant.grantee_id !== p.orgId)
    throw new DriveError("forbidden", "Share belongs to another workspace");
  if (
    grant.grantee_kind === "agent" &&
    !(await currentActor(d, { kind: "agent", orgId: p.orgId, agentId: grant.grantee_id, scopes: [DRIVE_READ_SCOPE] }))
  )
    throw new DriveError("not_found", "Agent no longer available");
  const target = grant.target_id;
  const access = target.startsWith("fld_") ? await folderFor(d, p, target, EDITOR) : await fileFor(d, p, target, EDITOR);
  await requireShare(d, p, target, access.level);
  await enforce(
    d,
    grant.grantee_kind === "agent" ? forRecipient(p) : p,
    p.orgId,
    target,
    grant.grantee_kind === "agent" ? ["share", "apps"] : ["share"],
  );
  const node = "folder" in access ? access.folder : access.file;
  if (node.trashed_at !== null || node.org_id !== p.orgId) throw new DriveError("conflict", "Restore this item first");
  const exp = expiresAt === null ? null : Date.parse(expiresAt);
  if (exp !== null && (!Number.isFinite(exp) || exp <= d.now())) throw new DriveError("invalid", "Choose a future date");
  const [updated] = await d.db.batch([
    d.db
      .prepare(
        "UPDATE share SET role=?, expires_at=? WHERE id=? AND org_id=? AND role=? AND expires_at IS ? AND (expires_at IS NULL OR expires_at>?)",
      )
      .bind(role, exp, id, p.orgId, grant.role, grant.expires_at, d.now()),
    auditStmt(d, p.orgId, actorOf(p), "share.updated", target, { share: id, role, expiresAt: exp }, { when: "changes()=1", args: [] }),
  ]);
  if (!updated?.meta.changes) throw new DriveError("conflict", "Share changed");
  return null;
}

export async function share(
  d: Drive,
  p: Principal,
  id: string,
  input: { grantee: DriveGrantee; role: DriveRole; expiresAt?: string | undefined; message?: string },
): Promise<{ shareId: string; linkUrl?: string }> {
  if (p.kind === "app") throw new DriveError("forbidden", "Apps do not share files");
  const isFolder = id.startsWith("fld_");
  const target = isFolder ? await folderFor(d, p, id, EDITOR) : await fileFor(d, p, id, EDITOR);
  const node = "folder" in target ? folderNode(target.folder) : fileNode(target.file);
  const g = input.grantee;
  await requireShare(d, p, node.id, target.level, g.kind);
  await enforce(d, p, node.org_id, node.id, ["share"]);
  if (g.kind === "link" || (g.kind === "workspace" && g.orgId !== node.org_id))
    await enforce(d, forRecipient(p), node.org_id, node.id, ["external", "download"]);
  if (g.kind === "agent") {
    await enforce(d, forRecipient(p), node.org_id, node.id, ["apps"]);
    if (!(await currentActor(d, { kind: "agent", orgId: node.org_id, agentId: g.agentId, scopes: [DRIVE_READ_SCOPE] })))
      throw new DriveError("not_found", "Select an active agent in this workspace");
  }
  const exp = input.expiresAt ? Date.parse(input.expiresAt) : null;
  if (exp !== null && (!Number.isFinite(exp) || exp <= d.now())) throw new DriveError("invalid", "expiresAt must be in the future");
  // Out of the workspace (a link, another workspace) needs a manager; never an agent across workspaces.
  if (g.kind === "workspace" && g.orgId !== node.org_id) {
    if (p.kind !== "person" || target.level < MANAGER)
      throw new DriveError("forbidden", "Only an owner or admin shares with another workspace");
    if (input.role !== "viewer") throw new DriveError("invalid", "Another workspace may only view");
  }
  if (
    g.kind === "team" &&
    (p.kind !== "person" ||
      p.orgId !== node.org_id ||
      p.personal ||
      !(await d.db.prepare("SELECT 1 FROM team WHERE org_id=? AND team_id=? AND deleted_at IS NULL").bind(node.org_id, g.teamId).first()))
  )
    throw new DriveError("forbidden", "Choose an active team in this workspace");
  if (g.kind === "link") await requireLinks(d, node.org_id);
  const viewFolder = g.kind === "link" && isFolder && input.role === "viewer";
  if (viewFolder && (p.kind !== "person" || node.space_kind === "app" || !("folder" in target) || target.folder.trashed_at !== null))
    throw new DriveError("forbidden", "Only people can make view links to active personal, workspace or team folders");
  const editLink = g.kind === "link" && input.role === "editor";
  if (editLink) {
    // An edit link (decision 24): a person who manages the file, in a workspace that turned them on, for 7 days at most.
    if (p.kind !== "person" || node.kind !== "file" || target.level < MANAGER)
      throw new DriveError("forbidden", "Only a manager of the file makes an edit link");
    if (!(await editLinksOn(d, node.org_id))) throw new DriveError("forbidden", "Edit links are off in this workspace");
    if (exp === null || exp > d.now() + DRIVE_MAX_EDIT_LINK_DAYS * 86_400_000)
      throw new DriveError("invalid", "An edit link needs an end within 7 days");
  } else if (g.kind === "link") {
    if (input.role !== "viewer") throw new DriveError("invalid", "A link may only view");
    if (exp === null || exp > d.now() + DRIVE_MAX_LINK_DAYS * 86_400_000)
      throw new DriveError("invalid", "A link needs an end within 90 days");
  }
  if (g.kind === "link" && !mayLink(p.kind, target.level, node.space_kind))
    throw new DriveError("forbidden", "Only the space's owner makes links to it");
  const actor = actorOf(p);
  const shareId = newId("shr");
  const linkToken = g.kind === "link" ? `${editLink ? "dle" : viewFolder ? "dfv" : "dlk"}_${randomText(40)}` : null;
  const gid =
    g.kind === "team" ? g.teamId : g.kind === "person" ? g.userId : g.kind === "agent" ? g.agentId : g.kind === "workspace" ? g.orgId : "";
  // An edit link is written only while the workspace's edit links are on, checked in the insert itself: the check
  // above answers early, and this is what holds if they are turned off in between (their turning off ends every
  // edit link in one transaction, so no link made before it survives and none can be made after it).
  const made: Guard = { when: "EXISTS (SELECT 1 FROM share WHERE id = ?)", args: [shareId] };
  const stmts = [
    d.db
      .prepare(
        `INSERT INTO share (id, org_id, target_kind, target_id, grantee_kind, grantee_id, role, link_hash, expires_at, created_by_type, created_by, created_at, maker_role, max_files)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE (? = 0 OR EXISTS (SELECT 1 FROM org_usage WHERE org_id = ? AND edit_links = 1))
           AND (? = 0 OR EXISTS (SELECT 1 FROM folder WHERE id = ? AND org_id = ? AND trashed_at IS NULL))
           AND EXISTS (SELECT 1 FROM ${isFolder ? "folder" : "file"} WHERE id=? AND org_id=? AND space_kind=? AND space_ref=?)`,
      )
      .bind(
        shareId,
        node.org_id,
        node.kind,
        node.id,
        g.kind,
        gid,
        input.role,
        linkToken ? await sha256Hex(linkToken) : null,
        exp,
        actor.type,
        actor.id,
        d.now(),
        (editLink || viewFolder) && p.kind === "person" ? p.role : null,
        editLink ? DRIVE_EDIT_LINK_UPLOADS : null,
        editLink ? 1 : 0,
        node.org_id,
        viewFolder ? 1 : 0,
        node.id,
        node.org_id,
        node.id,
        node.org_id,
        node.space_kind,
        node.space_ref,
      ),
    auditStmt(d, node.org_id, actor, `${node.kind}.shared`, node.id, { share: shareId, grantee: g.kind }, made),
  ];
  if (input.message !== undefined && g.kind === "person" && p.kind === "person" && g.userId !== p.userId) {
    const id = "ntc_" + crypto.randomUUID().replaceAll("-", "");
    stmts.push(
      d.db
        .prepare(
          "INSERT INTO files_notice(id,org_id,user_id,target_id,share_id,sender_id,note,created_at) SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM share WHERE id=?)",
        )
        .bind(id, node.org_id, g.userId, node.id, shareId, p.userId, input.message.trim().slice(0, 500), d.now(), shareId),
    );
  }
  if (node.kind === "file")
    stmts.push(
      eventStmt(
        d,
        node.org_id,
        DRIVE_EVENT_TYPES.fileShared,
        driveUrn("file", node.id),
        { org: node.org_id, fileId: node.id, space: node.space_kind, by: evActor(actor), shareId, grantee: g.kind, role: input.role },
        made,
      ),
    );
  const [written] = await d.db.batch(stmts);
  if (editLink && !(await d.db.prepare("SELECT 1 AS x FROM share WHERE id = ?").bind(shareId).first()))
    throw new DriveError("forbidden", "Edit links are off in this workspace");
  if (viewFolder && !(await d.db.prepare("SELECT 1 FROM share WHERE id = ?").bind(shareId).first()))
    throw new DriveError("not_found", "Folder unavailable");
  if (!written?.meta.changes) throw new DriveError("conflict", "The location changed. Review sharing again.");
  // Only the Web holder page can browse a folder. Return a Web-relative
  // URL for the session Worker to resolve against its own trusted origin.
  return linkToken ? { shareId, linkUrl: viewFolder ? "/r/" + linkToken : `${d.publicUrl}/l/${linkToken}` } : { shareId };
}

export async function unshare(d: Drive, p: Principal, shareId: string): Promise<void> {
  const s = /^shr_[A-Za-z0-9]{16,40}$/.test(shareId)
    ? await d.db
        .prepare("SELECT * FROM share WHERE id = ?")
        .bind(shareId)
        .first<{ id: string; org_id: string; target_kind: "file" | "folder"; target_id: string; role: DriveShareRole }>()
    : null;
  if (!s) throw new DriveError("not_found", "No such share");
  const target = s.target_kind === "file" ? await fileFor(d, p, s.target_id, EDITOR) : await folderFor(d, p, s.target_id, EDITOR);
  await requireShare(d, p, s.target_id, target.level);
  const node = "folder" in target ? folderNode(target.folder) : fileNode(target.file);
  const actor = actorOf(p);
  const stmts = [
    d.db.prepare("DELETE FROM share WHERE id = ?").bind(s.id),
    auditStmt(d, s.org_id, actor, `${s.target_kind}.unshared`, s.target_id, { share: s.id }),
  ];
  if (node.kind === "file")
    stmts.push(
      eventStmt(d, s.org_id, DRIVE_EVENT_TYPES.fileUnshared, driveUrn("file", node.id), {
        org: s.org_id,
        fileId: node.id,
        space: node.space_kind,
        by: evActor(actor),
        shareId: s.id,
      }),
    );
  await d.db.batch(stmts);
  // A file request's uploads still open end with it, and give back the space they reserved now, not in a day.
  if (s.role === "upload" || s.role === "editor") await abortRequestUploads(d, [s.id]);
}
