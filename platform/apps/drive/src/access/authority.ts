import {
  DRIVE_MAX_DEPTH,
  type DeliveryAction,
  type DeliveryFlags,
  type DriveRole,
  type FileAccessSource,
  type FileLibraryRole,
} from "@admetos/contracts";
import { CONTRIBUTE, EDITOR, KEEPER, MANAGER, NONE, permits, ROLE_LEVEL, roleFor, TEAM_LEVEL, VIEWER } from "./roles.js";
import { DriveError, type Drive } from "../core/context.js";
import { actorOf, canRead, canWrite, type Principal } from "../core/identity.js";
import { auditStmt, iso } from "../core/journal.js";
import type { FileRow, FolderRow } from "../core/rows.js";
import type { PageAccess } from "../page-access.js";

export async function ancestors(d: Drive, folderId: string | null): Promise<FolderRow[]> {
  if (!folderId) return [];
  const { results } = await d.db
    .prepare(
      `WITH RECURSIVE chain(id, depth) AS (SELECT ?, 0 UNION ALL SELECT f.parent_id, chain.depth + 1 FROM folder f JOIN chain ON f.id = chain.id WHERE f.parent_id IS NOT NULL AND chain.depth < ${DRIVE_MAX_DEPTH})
       SELECT folder.* FROM chain JOIN folder ON folder.id = chain.id ORDER BY chain.depth`,
    )
    .bind(folderId)
    .all<FolderRow>();
  return results;
}

export interface Node {
  kind: "file" | "folder";
  id: string;
  org_id: string;
  space_kind: FileRow["space_kind"];
  space_ref: string;
  parent: string | null;
}

export async function levelOn(
  d: Drive,
  p: Principal,
  node: Node,
  sources?: FileAccessSource[],
  inherited?: Map<number, string>,
  facts?: PageAccess,
): Promise<number> {
  if (
    (p.kind !== "person" || p.orgId !== node.org_id) &&
    !node.id.startsWith("root:") &&
    (await restricted(d, p, node.org_id, [node.id], p.kind === "person" ? ["external"] : ["apps"], true)).size
  )
    return NONE;
  return effectiveLevel(d, p, node, sources, inherited, facts);
}

// Only after the delivery policy check, either on this item or on the
// entire same-workspace page containing it.
export async function effectiveLevel(
  d: Drive,
  p: Principal,
  node: Node,
  sources?: FileAccessSource[],
  inherited?: Map<number, string>,
  facts?: PageAccess,
): Promise<number> {
  if (p.kind === "app" && p.selection)
    return p.orgId === node.org_id && p.selection.file === node.id && node.kind === "file" ? EDITOR : NONE;
  if (p.kind === "person" && p.guest) return p.guest.item === node.id && p.orgId === node.org_id ? ROLE_LEVEL[p.guest.role] : NONE;
  let base = NONE;
  let ceiling = MANAGER;
  if (node.space_kind === "team") {
    // One read for the team: whether it was deleted, and whether `p` is in it.
    const team = facts
      ? facts.known
        ? facts
        : null
      : await d.db
          .prepare(
            "SELECT deleted_at, (SELECT m.library_role FROM team_member m WHERE m.org_id = team.org_id AND m.team_id = team.team_id AND m.user_id = ?) AS member FROM team WHERE org_id = ? AND team_id = ?",
          )
          .bind(p.kind === "person" ? p.userId : "", node.org_id, node.space_ref)
          .first<{ deleted_at: number | null; member: FileLibraryRole | null }>();
    // A deleted team's space is an archive: its owners and admins keep it, and nothing else reaches it, not a
    // share or a link made before or after, so nothing can open it again.
    if (team && team.deleted_at !== null) {
      const keeper = p.kind === "person" && p.orgId === node.org_id && p.role !== "member";
      if (keeper) sources?.push({ via: "archive", role: "viewer" });
      return keeper ? KEEPER : NONE;
    }
    // A team Accounts named: its owners and admins manage it, its members edit it as their newest footing
    // says. Anyone else, and any team Drive never heard of, reaches nothing but what is shared with them.
    if (team && p.kind === "person" && p.orgId === node.org_id) {
      if (p.role !== "member") base = MANAGER;
      else if (team.member) {
        base = TEAM_LEVEL[team.member] ?? NONE;
        // An explicit team role is a ceiling within this library. A direct
        // editor grant made before a demotion cannot widen the member’s role.
        if (team.member !== "editor") {
          if (!sources) return base;
          // For a review include redundant direct and parent grants as well.
          // They stay visible so managers can remove them before a role change.
          ceiling = base;
        }
      }
    }
  } else if (p.orgId === node.org_id) {
    if (p.kind === "person") {
      const manager = p.role === "owner" || p.role === "admin";
      if (node.space_kind === "workspace") base = manager ? MANAGER : EDITOR;
      else if (node.space_kind === "private") {
        if (node.space_ref === p.userId) base = MANAGER;
        else if (
          manager &&
          (facts
            ? !!facts.departed
            : await d.db.prepare("SELECT 1 AS x FROM departed WHERE org_id = ? AND user_id = ?").bind(node.org_id, node.space_ref).first())
        )
          base = MANAGER;
      } else if (manager) base = MANAGER;
    } else if (p.kind === "agent") {
      if (node.space_kind === "workspace") base = EDITOR;
    } else if (node.space_kind === "app" && node.space_ref === p.appId) base = MANAGER;
  }
  // No share grants more than EDITOR, so there is no reason to walk the
  // parent chain for a workspace member or another existing editor.
  const initial = roleFor(base);
  if (initial !== "none") sources?.push({ via: node.space_kind, role: initial });
  if ((base >= EDITOR && !sources) || p.kind === "app") return base;
  if (facts) return facts.grant_role ? Math.max(base, ROLE_LEVEL[facts.grant_role]) : base;
  const targets = [node.id, ...(await ancestors(d, node.parent)).map((f) => f.id)];
  const marks = targets.map(() => "?").join(",");
  const { results } = await d.db
    .prepare(
      `SELECT id, target_id, grantee_kind, grantee_id, role, expires_at FROM share WHERE target_id IN (${marks}) AND grantee_kind <> 'link' AND (expires_at IS NULL OR expires_at > ?)
      AND (grantee_kind<>'team' OR EXISTS(SELECT 1 FROM team_member m JOIN team t ON t.org_id=m.org_id AND t.team_id=m.team_id
        WHERE m.user_id=? AND m.org_id=share.org_id AND m.team_id=share.grantee_id AND t.deleted_at IS NULL))`,
    )
    .bind(...targets, d.now(), p.kind === "person" ? p.userId : "")
    .all<{ id: string; target_id: string; grantee_kind: string; grantee_id: string; role: DriveRole; expires_at: number | null }>();
  for (const s of results) {
    let reaches = false;
    if (p.kind === "person" && p.orgId === node.org_id)
      reaches =
        s.grantee_kind === "team" ||
        (s.grantee_kind === "person" && s.grantee_id === p.userId) ||
        (s.grantee_kind === "workspace" && s.grantee_id === p.orgId);
    // Another workspace's member reads only through a grant to their workspace, named as consent (ADR 0002).
    else if (p.kind === "person") reaches = s.grantee_kind === "workspace" && s.grantee_id === p.orgId && p.consent === s.id;
    else if (p.kind === "agent" && p.orgId === node.org_id) reaches = s.grantee_kind === "agent" && s.grantee_id === p.agentId;
    if (reaches) {
      base = Math.max(base, ROLE_LEVEL[s.role]);
      if (sources && s.target_id !== node.id) inherited?.set(sources.length, s.target_id);
      sources?.push({
        role: s.role,
        via:
          s.grantee_kind === "team"
            ? s.target_id === node.id
              ? "teamGrant"
              : "teamFolder"
            : s.target_id !== node.id
              ? "folder"
              : s.grantee_kind === "workspace"
                ? "group"
                : "direct",
        ...(s.target_id === node.id ? { grant: s.id } : {}),
        ...(s.expires_at === null ? {} : { expiresAt: iso(s.expires_at) }),
      });
    }
  }
  return Math.min(base, ceiling);
}

export const fileNode = (f: Pick<FileRow, "id" | "org_id" | "folder_id" | "space_kind" | "space_ref">): Node => ({
  kind: "file",
  id: f.id,
  org_id: f.org_id,
  space_kind: f.space_kind,
  space_ref: f.space_ref,
  parent: f.folder_id,
});

export const folderNode = (f: FolderRow): Node => ({
  kind: "folder",
  id: f.id,
  org_id: f.org_id,
  space_kind: f.space_kind,
  space_ref: f.space_ref,
  parent: f.parent_id,
});

export async function fileRow(d: Drive, id: string): Promise<FileRow | null> {
  return d.db
    .prepare("SELECT * FROM file WHERE id = ? AND NOT EXISTS (SELECT 1 FROM file_deletion WHERE target_id=file.id)")
    .bind(id)
    .first<FileRow>();
}

export async function folderRow(d: Drive, id: string): Promise<FolderRow | null> {
  return d.db
    .prepare(
      "SELECT *, EXISTS(SELECT 1 FROM files_project WHERE folder_id=folder.id) meeting FROM folder WHERE id = ? AND NOT EXISTS (SELECT 1 FROM file_deletion WHERE target_id=folder.id)",
    )
    .bind(id)
    .first<FolderRow>();
}

/** The file, if `p` reaches it at `need` or better. Anything less is "not found": existence is information. */
export async function deliveryLevel(d: Drive, p: Principal, id: string): Promise<number> {
  return (id.startsWith("fld_") ? await folderFor(d, p, id, VIEWER) : await fileFor(d, p, id, VIEWER)).level;
}

export async function fileFor(d: Drive, p: Principal, id: string, need: number): Promise<{ file: FileRow; level: number }> {
  const file = /^fil_[A-Za-z0-9]{16,40}$/.test(id) ? await fileRow(d, id) : null;
  if (!file || (need > VIEWER ? !canWrite(p) : !canRead(p))) throw new DriveError("not_found", "No such file");
  const level = await levelOn(d, p, fileNode(file));
  if (level < VIEWER) throw new DriveError("not_found", "No such file");
  if (!permits(level, need)) throw new DriveError("forbidden", "You may not change this file");
  return { file, level };
}

export async function folderFor(d: Drive, p: Principal, id: string, need: number): Promise<{ folder: FolderRow; level: number }> {
  const folder = /^fld_[A-Za-z0-9]{16,40}$/.test(id) ? await folderRow(d, id) : null;
  if (!folder || (need > VIEWER ? !canWrite(p) : !canRead(p))) throw new DriveError("not_found", "No such folder");
  const level = await levelOn(d, p, folderNode(folder));
  if (level < VIEWER) throw new DriveError("not_found", "No such folder");
  if (!permits(level, need)) throw new DriveError("forbidden", "You may not change this folder");
  return { folder, level };
}

/**
 * SQL true when the row aliased `t` (a file, folder or upload) lies in a deleted team's space: the same archive
 * `levelOn` answers, for the few paths that hold no principal (a link, an upload finishing, a share listing).
 */
export const archivedSql = (t: string) =>
  `(${t}.space_kind = 'team' AND EXISTS (SELECT 1 FROM team a WHERE a.org_id = ${t}.org_id AND a.team_id = ${t}.space_ref AND a.deleted_at IS NOT NULL))`;

export const denied = () => new DriveError("forbidden", "A file manager or workspace policy restricts this action. Contact the manager.");

type Hit = {
  item: string;
  target: string;
  rule: string | null;
  actions: string;
  approval_until: number | null;
  mode: "observe" | "block";
  scope: "readers" | "nonManagers" | "all";
};

export const unique = <T>(values: T[]) => [...new Set(values)];

// Downloads are also possible through copies, ZIPs, integrations and the
// offline cache. Closing the original download closes those routes too.
function expand(actions: DeliveryAction[]) {
  return unique<DeliveryAction>(
    actions.flatMap((action) =>
      action === "download" ? ["download", "copy", "apps", "offline"] : action === "copy" ? ["copy", "offline"] : [action],
    ),
  );
}

type RuleHit = Hit & { mask: DeliveryAction[] };

const matchSql = `WITH RECURSIVE
 roots(id) AS (SELECT value FROM json_each(?2)),
 path(item,id) AS (
  SELECT id,id FROM roots UNION SELECT f.id,f.folder_id FROM roots r CROSS JOIN file f ON r.id=f.id WHERE f.org_id=?1 AND f.folder_id IS NOT NULL
  UNION SELECT x.item,h.parent_id FROM path x JOIN folder h ON h.id=x.id WHERE h.org_id=?1 AND h.parent_id IS NOT NULL
 ), device AS (
    SELECT exports,offline,coalesce((SELECT expires FROM files_session_grant
      WHERE org_id=?1 AND session_key=?4 AND user_id=?5 AND granted=1 AND expires>?3),0) approved
    FROM files_device_policy WHERE org_id=?1
 )
 SELECT p.item,p.id target,NULL rule,s.actions,'block' mode,s.scope,NULL approval_until FROM path p JOIN files_delivery s ON s.org_id=?1 AND s.target=p.id AND s.actions<>'[]'
 UNION ALL
 SELECT DISTINCT p.item,coalesce(a.target_id,p.item),r.id,r.actions,r.mode,'all',NULL
 FROM path p JOIN files_data_rule r ON r.org_id=?1
 LEFT JOIN file_assignment a ON a.org_id=?1 AND a.target_id=p.id AND a.label_id=r.label AND (r.value IS NULL OR a.value=r.value)
 WHERE (r.label IS NULL OR a.target_id IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM files_exception e WHERE e.org_id=?1 AND e.target=p.item AND e.rule=r.id AND e.expires_at>?3)
 UNION ALL
 SELECT id,id,'session.exports','["download","print","external"]','block','all',NULL
 FROM roots,device WHERE exports='none' OR (exports='approved' AND NOT approved)
 UNION ALL
 SELECT id,id,'session.offline','["offline"]','block','all',NULL
 FROM roots,device WHERE offline='none' OR (offline='approved' AND NOT approved)
 UNION ALL
 SELECT id,id,NULL,'[]','observe','all',approved FROM roots,device
 WHERE approved>0 AND (exports='approved' OR offline='approved')`;

export async function applicable(
  d: Drive,
  p: Principal | null,
  org: string,
  ids: string[],
  visitor = false,
  levels = new Map<string, number>(),
) {
  const result = new Map<string, RuleHit[]>();
  if (!ids.length) return result;
  const session = !visitor && p?.kind === "person" && !p.guest && p.orgId === org ? p : null;
  const rows = await d.db
    .prepare(matchSql)
    .bind(org, JSON.stringify(ids), d.now(), session?.filesSession ?? "", session?.userId ?? "")
    .all<Hit>();
  for (const row of rows.results) {
    if (row.scope !== "all" && !visitor && p?.kind === "person" && !p.guest && p.orgId === org) {
      let level = levels.get(row.item);
      if (level === undefined) {
        level = await deliveryLevel(d, p, row.item);
        levels.set(row.item, level);
      }
      if (level >= (row.scope === "readers" ? CONTRIBUTE : 4)) continue;
    }
    const hits = result.get(row.item) ?? [];
    hits.push({ ...row, mask: expand(JSON.parse(row.actions) as DeliveryAction[]) });
    result.set(row.item, hits);
  }
  return result;
}

export function summarize(hits: RuleHit[]): DeliveryFlags {
  const expiry = hits.find((r) => r.approval_until)?.approval_until;
  const rules = hits.filter((r) => r.mode === "block");
  return {
    ...(expiry ? { approvedUntil: iso(expiry) } : {}),
    denied: unique(rules.flatMap((r) => r.mask)),
    workspace: unique(rules.filter((r) => r.rule).flatMap((r) => r.mask)),
    inherited: unique(rules.filter((r) => r.item !== r.target).flatMap((r) => r.mask)),
    ...(rules.some((r) => r.rule?.startsWith("session.")) ? { session: true } : {}),
  };
}

export async function permissions(d: Drive, p: Principal, id: string, org = p.orgId, visitor = false): Promise<DeliveryFlags> {
  return summarize((await applicable(d, p, org, [id], visitor)).get(id) ?? []);
}

/** Call only after normal access has been established. A user who issues a
 * bearer credential cannot pass their own exemption on to its holder. */
export async function restricted(d: Drive, p: Principal | null, org: string, ids: string[], actions: DeliveryAction[], visitor = false) {
  const denied = new Set<string>();
  const events: D1PreparedStatement[] = [];
  const hits = await applicable(d, p, org, ids, visitor);
  for (const [id, rules] of hits) {
    for (const hit of rules) {
      const action = actions.find((a) => hit.mask.includes(a));
      if (!action) continue;
      if (hit.mode === "block") denied.add(id);
      if (hit.rule)
        events.push(
          auditStmt(
            d,
            org,
            p ? actorOf(p) : { type: "link", id: "anonymous" },
            hit.mode === "block" ? "policy.denied" : "policy.observed",
            id,
            {
              action,
              rule: hit.rule,
            },
          ),
        );
      if (events.length >= 80) {
        await d.db.batch(events.splice(0));
      }
    }
  }
  if (events.length) await d.db.batch(events);
  return denied;
}

export async function enforce(d: Drive, p: Principal | null, org: string, id: string, actions: DeliveryAction[], visitor = false) {
  if ((await restricted(d, p, org, [id], actions, visitor)).size) throw denied();
}

export async function enforceTree(d: Drive, p: Principal, org: string, ids: string[], actions: DeliveryAction[], visitor = false) {
  for (let i = 0; i < ids.length; i += 100) if ((await restricted(d, p, org, ids.slice(i, i + 100), actions, visitor)).size) throw denied();
}

/** A move, including an undo or a private handoff, must not strip an
 * inherited restriction by detaching the protected node from its parent. */
export async function checkRelocation(d: Drive, org: string, id: string, destination: string | null) {
  const rules = await applicable(d, null, org, destination ? [id, destination] : [id], true);
  const keep = destination ? (rules.get(destination) ?? []) : [];
  if (rules.get(id)?.some((h) => h.mode === "block" && h.target !== id && !keep.some((k) => k.target === h.target && k.rule === h.rule)))
    throw denied();
}
