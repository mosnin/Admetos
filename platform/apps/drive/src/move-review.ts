import type { MoveAccess } from "@admetos/contracts";
import type { Drive } from "./core/context.js";

export type MoveSeal = { from: string | null; to: string | null; value: string };

/** Recompute in the SAME D1 statements as the outcome, audit, event, and move.
 * This also guards Undo. Ancestor reparenting, renames, changes to grantees,
 * expiry, memory, label assignment, or sharing controls require a new review.
 * No recipient, folder or token outside visible paths goes into a reply.
 */
const snapshot = `WITH RECURSIVE roots(id,side) AS (VALUES(?,0),(?,1)),
 tree(id,side) AS (SELECT id,side FROM roots WHERE id IS NOT NULL UNION
 SELECT f.parent_id,t.side FROM tree t JOIN folder f ON f.id=t.id WHERE f.parent_id IS NOT NULL),
 locations(side,node,kind,role,identity,who,extra) AS (
 SELECT side,f.id,'folder',f.name,f.parent_id,f.space_kind,json_array(f.space_ref,f.limited_id,f.trashed_at)
  FROM tree JOIN folder f ON tree.id=f.id
 UNION ALL SELECT side,f.id,'memory','remember',f.id,f.remember_by,f.remember_at
  FROM tree JOIN folder f ON tree.id=f.id WHERE f.remember_by IS NOT NULL
 UNION ALL SELECT side,t.id,'shareLock','manager',t.id,NULL,NULL
  FROM tree t JOIN files_share_lock x ON x.target_id=t.id
 ), facts(side,node,kind,role,identity,who,extra) AS (
 SELECT * FROM locations
 UNION ALL SELECT side,t.id,'label',a.value,a.label_id,NULL,a.updated_at
  FROM tree t JOIN file_assignment a ON a.target_id=t.id
 UNION ALL SELECT side,t.id,g.grantee_kind,g.role,g.id,g.grantee_id,g.expires_at
  FROM tree t JOIN share g ON g.target_id=t.id AND g.target_kind='folder' AND g.role<>'upload'
  WHERE g.expires_at IS NULL OR g.expires_at>?
 UNION ALL SELECT side,t.id,'guest',g.role,g.id,g.state,g.expires_at
  FROM tree t JOIN file_invitation g ON g.target_id=t.id
  WHERE g.state IN ('accepted','pending') AND g.expires_at>?
 )
 SELECT json_group_array(json_array(side,node,kind,role,identity,who,extra)) AS stamp
 FROM (SELECT * FROM facts ORDER BY side,node,kind,role,identity LIMIT 513)`;
export function reviewedWhen(seal: MoveSeal, now: number) {
  return { when: `(${snapshot})=?`, args: [seal.from, seal.to, now, now, seal.value] };
}
type Detail = [0 | 1, string, MoveAccess["kind"] | "folder" | "label", string, string | null, string | null, string | null];
export async function reviewMove(d: Drive, from: string | null, to: string | null, now: number) {
  const value = (await d.db.prepare(snapshot).bind(from, to, now, now).first<{ stamp: string }>())?.stamp;
  if (!value || value.length > 48000) return;
  const rows = JSON.parse(value) as Detail[];
  if (rows.length > 512) return;
  const folderRows = rows.filter((r) => r[2] === "folder");
  if ((to && !folderRows.some((r) => r[1] === to)) || (from && !folderRows.some((r) => r[1] === from))) return;
  const diff = (side: 0 | 1) => {
    const out: MoveAccess[] = [];
    for (const [position, , kind, role, grant] of rows) {
      if (kind === "folder" || kind === "label" || position !== side || rows.some((r) => r[0] !== side && r[2] === kind && r[4] === grant))
        continue;
      const prev = out.find((r) => r.kind === kind && r.role === role);
      if (prev) prev.count++;
      else out.push({ kind, role, count: 1 });
    }
    return out;
  };
  const path = (side: 0 | 1, folder: string | null) => {
    const names: string[] = [];
    while (folder && names.length <= folderRows.length) {
      const r = folderRows.find((t) => t[0] === side && t[1] === folder);
      if (!r) return "";
      names.unshift(r[3]);
      folder = r[4];
    }
    return names.join(" / ");
  };
  return {
    seal: { from, to, value },
    destination: folderRows.find((r) => r[0] === 1 && r[1] === to)?.[3],
    ancestors: [...new Set(folderRows.map((r) => r[1]))],
    from: path(0, from),
    to: path(1, to),
    add: diff(1),
    remove: diff(0),
  };
}
