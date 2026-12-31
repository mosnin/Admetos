import type { FilesContext, HandoffCommand, HandoffReplies, HandoffSummary, HandoffPreview } from "@admetos/contracts";
import { checkRelocation, enforceTree, forRecipient } from "./access/delivery.js";
import { visibleItem } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canRead, canWrite, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { newId, sha256Hex } from "./util.js";
import { exitReview } from "./exit-review.js";
const iso = (n: number) => new Date(n).toISOString();
const week = 7 * 86400000;
const changed = () => new DriveError("conflict", "This handoff changed. Review the items and sharing again.");
const denied = () => new DriveError("forbidden", "Only a private manager and an active recipient in the same workspace can arrange a handoff.");
type Offer = {
  id: string;
  target_id: string;
  manager: string;
  sender: string;
  recipient: string;
  former: "none" | "viewer" | "editor";
  keep_links: number;
  digest: string;
  summary: string;
  expires_at: number;
};
type Snapshot = {
  nodes: [string, string | null, string, string, string, string, number, number, number, number, number, number, string | null, number][];
  grants: [string, string, string, string, string, string, number | null][];
  inherited: number;
  inheritedLock: number;
  busy: number;
  allowed: number;
};
// The same ordered snapshot is used at preview, request, acceptance and in
// the conditional commit. All four bind org + root + now. No master link,
// guest address, object key or file content enters a stored offer.
export const privateTreeSql = `WITH RECURSIVE
 dirs(id) AS (
   SELECT id FROM folder WHERE org_id=?1 AND id=?2
   UNION SELECT h.id FROM folder h JOIN dirs x ON h.parent_id=x.id WHERE h.org_id=?1 LIMIT 501
 ),
 nodes(id,parent,name,space,manager,version,bytes,revision,trashed,restricted,remembered,versions,epoch,locked) AS (
   SELECT h.id,h.parent_id,h.name,h.space_kind,h.space_ref,'',0,coalesce(h.updated_at,h.created_at),h.trashed_at IS NOT NULL,
    h.limited_id IS NOT NULL,h.remember_by IS NOT NULL,0,NULL,0 FROM folder h JOIN dirs d ON d.id=h.id
   UNION ALL
   SELECT f.id,f.folder_id,f.name,f.space_kind,f.space_ref,f.version_id,f.bytes,f.revision,f.trashed_at IS NOT NULL,
    (f.scan<>'clean' OR EXISTS(SELECT 1 FROM folder h WHERE h.id=f.folder_id AND h.limited_id IS NOT NULL)),0,
    (SELECT count(*) FROM file_version v WHERE v.file_id=f.id),f.delivery_epoch,
    (EXISTS(SELECT 1 FROM files_content_lock k WHERE k.file_id=f.id AND (k.mode='freeze' OR k.expires_at>?3))
      OR EXISTS(SELECT 1 FROM files_approval a WHERE a.file_id=f.id AND a.state='pending' AND a.due_at>?3))
   FROM file f WHERE f.org_id=?1 AND (f.id=?2 OR f.folder_id IN (SELECT id FROM dirs)) LIMIT 501
 ),
 parents(id) AS (
  SELECT parent FROM nodes WHERE id=?2 AND parent IS NOT NULL
  UNION SELECT h.parent_id FROM folder h JOIN parents p ON p.id=h.id WHERE h.parent_id IS NOT NULL AND h.org_id=?1
 ),
 grants(id,target,kind,ref,role,state,expires) AS (
  SELECT id,target_id,grantee_kind,grantee_id,role,'live',expires_at FROM share
    WHERE org_id=?1 AND target_id IN (SELECT id FROM nodes) AND (expires_at IS NULL OR expires_at>?3)
  UNION ALL SELECT id,target_id,'invite',sender_id,role,state,expires_at FROM file_invitation WHERE org_id=?1 AND target_id IN (SELECT id FROM nodes)
    AND state IN ('pending','accepted') AND expires_at>?3
  UNION ALL SELECT id,file_id,'app',app_id,action,'live',expires_at FROM files_app_grant WHERE org_id=?1 AND file_id IN (SELECT id FROM nodes)
    AND revoked_at IS NULL AND expires_at>?3 LIMIT 1001
 )
 SELECT json_object(
 'nodes',json((SELECT json_group_array(json_array(id,parent,name,space,manager,version,bytes,revision,trashed,restricted,remembered,versions,epoch,locked)) FROM (SELECT * FROM nodes ORDER BY id))),
 'grants',json((SELECT json_group_array(json_array(id,target,kind,ref,role,state,expires)) FROM (SELECT * FROM grants ORDER BY id))),
 'inherited',(SELECT count(*) FROM share WHERE org_id=?1 AND target_id IN (SELECT id FROM parents) AND (expires_at IS NULL OR expires_at>?3))+
   (SELECT count(*) FROM file_invitation WHERE org_id=?1 AND target_id IN (SELECT id FROM parents) AND expires_at>?3 AND state IN ('pending','accepted')),
 'inheritedLock',EXISTS(SELECT 1 FROM files_share_lock WHERE org_id=?1 AND target_id IN (SELECT id FROM parents)),
 'busy',EXISTS(SELECT 1 FROM upload u WHERE u.org_id=?1 AND u.status IN ('open','completing')
   AND (u.replace_file_id IN (SELECT id FROM nodes) OR u.folder_id IN (SELECT id FROM dirs))),
 'allowed',EXISTS(SELECT 1 FROM org_usage WHERE org_id=?1 AND deleting=0 AND personal=0 AND used_bytes+reserved_bytes<=quota_bytes)
 ) AS body`;
export async function inspectPrivateTree(d: Drive, p: Person, id: string, accepted?: Offer) {
  if (!accepted) {
    const item = await visibleItem(d, p, id),
      node = item?.file ?? item?.folder;
    if (!node || !item?.writable || node.space.kind !== "private" || (node.space.userId !== p.userId && p.role === "member")) throw denied();
  }
  const result = await d.db.prepare(privateTreeSql).bind(p.orgId, id, d.now()).first<{ body: string }>();
  if (!result) throw changed();
  const snap = JSON.parse(result.body) as Snapshot;
  const root = snap.nodes.find((n) => n[0] === id);
  if (!root || root[3] !== "private" || !snap.nodes.every((n) => n[3] === "private" && n[4] === root[4])) throw denied();
  const manager = root[4],
    departure = manager !== (accepted?.sender ?? p.userId);
  if (departure && !(await d.db.prepare("SELECT 1 FROM departed WHERE org_id=? AND user_id=?").bind(p.orgId, manager).first())) throw denied();
  if (accepted && manager !== accepted.manager) throw changed();
  await checkRelocation(d, p.orgId, id, null);
  await enforceTree(
    d,
    forRecipient(p),
    p.orgId,
    snap.nodes.map((n) => n[0]),
    ["share"],
  );
  if (!snap.allowed) throw new DriveError("quota_exceeded", "This workspace cannot accept a handoff");
  if (snap.nodes.length > 500 || snap.grants.length > 1000 || result.body.length > 400000)
    throw new DriveError("invalid", "Select a smaller folder with up to 500 items and 1,000 grants");
  if (snap.busy || snap.nodes.some((n) => n[8] || n[9] || n[13]))
    throw new DriveError("conflict", "Finish uploads and reviews. Remove restricted, unscanned or trashed descendants from the selection.");
  const folders = snap.nodes.filter((n) => n[0].startsWith("fld_")).length;
  const links = snap.grants.filter((n) => n[2] === "link");
  const summary: HandoffSummary = {
    files: snap.nodes.length - folders,
    folders,
    versions: snap.nodes.reduce((n, i) => n + i[11], 0),
    bytes: snap.nodes.reduce((n, i) => n + i[6], 0),
    direct: snap.grants.filter((n) => !["invite", "app", "link"].includes(n[2])).length,
    inherited: snap.inherited,
    invitations: snap.grants.filter((n) => n[2] === "invite").length,
    applications: snap.grants.filter((n) => n[2] === "app").length,
    links: links.filter((n) => n[1].startsWith("fil_") && n[4] === "viewer").length,
    endLinks: links.filter((n) => n[1].startsWith("fld_") || n[4] !== "viewer").length,
    memory: snap.nodes.filter((n) => n[10]).length,
  };
  const preview: HandoffPreview = {
    ...summary,
    id,
    folder: id.startsWith("fld_"),
    name: root[2],
    manager,
    digest: await sha256Hex(result.body),
    departure,
  };
  return { body: result.body, preview, summary, ids: snap.nodes.map((n) => n[0]), inheritedLock: !!snap.inheritedLock };
}

async function offer(d: Drive, p: Person, a: Extract<HandoffCommand, { op: "offerHandoff" }>, ctx: FilesContext) {
  if (!ctx.memberRole || p.userId === a.recipient) throw denied();
  const { preview, summary } = await inspectPrivateTree(d, p, a.id);
  if (preview.digest !== a.digest) throw changed();
  if (preview.manager === a.recipient || (preview.departure && a.former !== "none")) throw denied();
  const id = newId("hof"),
    now = d.now(),
    data = JSON.stringify({ ...summary, titleHash: await sha256Hex(preview.name) });
  const [, stored] = await d.db.batch([
    d.db
      .prepare("UPDATE files_handoff SET status='expired',decided_at=? WHERE org_id=? AND expires_at<=? AND status='pending'")
      .bind(now, p.orgId, now),
    d.db
      .prepare(
        `INSERT OR IGNORE INTO files_handoff(id,org_id,target_id,manager,sender,recipient,former,keep_links,digest,summary,created_at,expires_at,status)
   SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,'pending' WHERE NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?2 AND user_id IN (?5,?6))
   AND (SELECT count(*) FROM files_handoff WHERE org_id=?2 AND sender=?5 AND status='pending')<50
   AND EXISTS(SELECT 1 FROM ${preview.folder ? 'folder' : 'file'} WHERE org_id=?2 AND id=?3 AND space_kind='private' AND space_ref=?4 AND trashed_at IS NULL)`,
      )
      .bind(id, p.orgId, a.id, preview.manager, p.userId, a.recipient, a.former, +a.keepLinks, a.digest, data, now, now + week),
    auditStmt(
      d,
      p.orgId,
      actorOf(p),
      "handoff.offered",
      a.id,
      { id, recipient: a.recipient, files: summary.files },
      { when: "changes()=1", args: [] },
    ),
  ]);
  if (!stored?.meta.changes)
    throw new DriveError("conflict", "Check the recipient and pending handoffs. Each person can have up to 50 sent offers.");
  return { id };
}
async function queue(d: Drive, p: Person, offset: number): Promise<HandoffReplies["handoffs"]> {
  const { results } = await d.db
    .prepare(
      `SELECT o.*,coalesce(f.name,h.name) title,
 sum(o.recipient=?1) OVER () incoming
 FROM files_handoff o
 LEFT JOIN file f ON f.id=o.target_id AND f.org_id=o.org_id AND f.trashed_at IS NULL AND f.scan='clean' AND f.space_ref=o.manager
 LEFT JOIN folder h ON h.id=o.target_id AND h.org_id=o.org_id AND h.trashed_at IS NULL AND h.space_ref=o.manager
 WHERE o.org_id=?2 AND ?1 IN (o.sender,o.recipient) AND o.status='pending' AND o.expires_at>?3
 ORDER BY o.recipient=?1 DESC,o.created_at DESC,o.id LIMIT 26 OFFSET ?4`,
    )
    .bind(p.userId, p.orgId, d.now(), offset)
    .all<Offer & { title: string | null; incoming: number }>();
  const items = await Promise.all(
    results.slice(0, 25).map(async (r) => {
      const { titleHash, ...summary } = JSON.parse(r.summary) as HandoffSummary & { titleHash: string };
      const name = r.title && (await sha256Hex(r.title)) === titleHash ? r.title : "Item changed or unavailable";
      return {
        ...summary,
        id: r.id,
        target: r.target_id,
        name,
        folder: r.target_id.startsWith("fld_"),
        from: r.sender,
        to: r.recipient,
        incoming: r.recipient === p.userId,
        former: r.former,
        keepLinks: !!r.keep_links,
        expires: iso(r.expires_at),
        departure: r.sender !== r.manager,
      };
    }),
  );
  return { items, incoming: results[0]?.incoming ?? 0, ...(results.length > 25 ? { next: offset + 25 } : {}) };
}

async function answer(d: Drive, p: Person, a: Extract<HandoffCommand, { op: "answerHandoff" }>, ctx: FilesContext): Promise<{ ok: true }> {
  const row = await d.db
    .prepare("SELECT * FROM files_handoff WHERE id=? AND org_id=? AND status='pending' AND expires_at>?")
    .bind(a.id, p.orgId, d.now())
    .first<Offer>();
  if (!row || p.userId !== (a.decision === "cancel" ? row.sender : row.recipient)) throw denied();
  if (a.decision !== "accept") {
    const status = a.decision === "cancel" ? "cancelled" : "declined";
    const [update] = await d.db.batch([
      d.db.prepare("UPDATE files_handoff SET status=?,decided_at=? WHERE id=? AND status='pending'").bind(status, d.now(), row.id),
      auditStmt(d, p.orgId, actorOf(p), "handoff." + status, row.target_id, { id: row.id }, { when: "changes()=1", args: [] }),
    ]);
    if (!update?.meta.changes) throw changed();
    return { ok: true };
  }
  if (!ctx.memberRole || row.sender !== a.sender || (row.manager !== row.sender && ctx.memberRole === "member")) throw denied();
  const plan = await inspectPrivateTree(d, p, row.target_id, row);
  if (row.digest !== plan.preview.digest) throw changed();
  const token = newId("hft"),
    now = d.now(),
    targets = JSON.stringify(plan.ids);
  const guard = { when: "EXISTS(SELECT 1 FROM files_handoff WHERE id=? AND transition_id=? AND status='accepted')", args: [row.id, token] };
  const onTree = (sql: string, ...args: unknown[]) => d.db.prepare(sql + " AND " + guard.when).bind(...args, ...guard.args);
  const all = " IN (SELECT value FROM json_each(?))";
  const [updated] = await d.db.batch([
    d.db
      .prepare(
        `UPDATE files_handoff SET status='accepted',transition_id=?4,decided_at=?3 WHERE id=?5 AND org_id=?1 AND target_id=?2
   AND recipient=?6 AND status='pending' AND expires_at>?3 AND digest=?7
   AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?1 AND user_id IN (sender,recipient))
   AND (manager=sender OR EXISTS(SELECT 1 FROM departed WHERE org_id=?1 AND user_id=manager))
   AND (${privateTreeSql})=?8`,
      )
      .bind(p.orgId, row.target_id, now, token, row.id, p.userId, row.digest, plan.body),
    // Short-lived ZIP tickets are invalidated too. Remove ones listing a
    // former filename even when the new recipient keeps a public view link.
    onTree(
      `DELETE FROM zip_ticket WHERE org_id=? AND (folder_id${all} OR EXISTS(SELECT 1 FROM json_each(items) WHERE json_extract(value,'$.file')${all}))`,
      p.orgId,
      targets,
      targets,
    ),
    onTree(
      `UPDATE folder SET space_ref=?,parent_id=CASE WHEN id=? THEN NULL ELSE parent_id END,updated_at=?,
    remember_by=NULL,remember_at=NULL,remember_role=NULL,memory_pass=NULL,memory_walk_file=NULL,memory_walk_folder=NULL
    WHERE org_id=? AND id${all}`,
      p.userId,
      row.target_id,
      now,
      p.orgId,
      targets,
    ),
    onTree(
      `UPDATE file SET space_ref=?,folder_id=CASE WHEN id=? THEN NULL ELSE folder_id END,updated_at=?,revision=revision+1,delivery_epoch=?
    WHERE org_id=? AND id${all}`,
      p.userId,
      row.target_id,
      now,
      token,
      p.orgId,
      targets,
    ),
    // File and folder IDs, immutable revisions and the workspace's total
    // bytes all stay in place. Folder links, uploads and guest edits end.
    onTree(
      `DELETE FROM share WHERE org_id=? AND target_id${all} AND (
   (grantee_kind='person' AND grantee_id IN (?,?)) OR
   (grantee_kind='link' AND (?=0 OR role<>'viewer' OR target_kind<>'file')))`,
      p.orgId,
      targets,
      row.manager,
      p.userId,
      row.keep_links,
    ),
    onTree(
      `UPDATE file_invitation SET state='revoked',updated_at=? WHERE org_id=? AND target_id${all} AND state IN ('pending','accepted')`,
      now,
      p.orgId,
      targets,
    ),
    onTree(`UPDATE files_app_grant SET revoked_at=? WHERE org_id=? AND file_id${all} AND revoked_at IS NULL`, now, p.orgId, targets),
    onTree(
      `UPDATE files_handoff SET status='cancelled',decided_at=? WHERE org_id=? AND target_id${all} AND status='pending'`,
      now,
      p.orgId,
      targets,
    ),
    ...(plan.inheritedLock
      ? [
          onTree(
            "INSERT OR IGNORE INTO files_share_lock(target_id,org_id,created_by,created_at) SELECT ?,?,?,? WHERE 1",
            row.target_id,
            p.orgId,
            p.userId,
            now,
          ),
        ]
      : []),
    ...(row.former !== "none" && !plan.preview.departure
      ? [
          onTree(
            `INSERT INTO share(id,org_id,target_kind,target_id,grantee_kind,grantee_id,role,created_by_type,created_by,created_at)
    SELECT ?,?,?,?,'person',?,?,'user',?,? WHERE 1`,
            newId("shr"),
            p.orgId,
            plan.preview.folder ? "folder" : "file",
            row.target_id,
            row.manager,
            row.former,
            p.userId,
            now,
          ),
        ]
      : []),
    auditStmt(
      d,
      p.orgId,
      actorOf(p),
      "handoff.accepted",
      row.target_id,
      { id: row.id, from: row.manager, role: row.former, files: plan.summary.files },
      guard,
    ),
  ]);
  if (!updated?.meta.changes) throw changed();
  return { ok: true };
}
export async function handleHandoff(d: Drive, p: Person, a: HandoffCommand, ctx: FilesContext): Promise<HandoffReplies[keyof HandoffReplies]> {
  if (p.guest || p.personal || !canRead(p)) throw denied();
  switch (a.op) {
    case "handoffPreview":
      return (await inspectPrivateTree(d, p, a.id)).preview;
    case "handoffs":
      return queue(d, p, a.offset ?? 0);
    case "offerHandoff":
      if (!canWrite(p)) throw denied();
      return offer(d, p, a, ctx);
    case "answerHandoff":
      if (!canWrite(p)) throw denied();
      return answer(d, p, a, ctx);
    default:
      if (p.role === "member") throw denied();
      return exitReview(d, p, a);
  }
}
