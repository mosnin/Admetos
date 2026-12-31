import {
  DRIVE_EVENT_DATA,
  DRIVE_EVENT_TYPES,
  driveUrn,
  type FileLibraryRole,
  type TeamMoveCommand,
  type TeamMoveReplies,
  type TeamMoveReview,
} from "@admetos/contracts";
import { outboundTraceparent } from "@admetos/sdk/trace";
import { checkRelocation, enforceTree, forRecipient } from "./access/delivery.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canRead, canWrite, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { budgetError } from "./storage/capacity.js";
import { inspectPrivateTree, privateTreeSql } from "./handoff.js";
import { constantTimeEqual, hmacSha256Hex, newId } from "./util.js";

const stale = () => new DriveError("conflict", "The selection, access or storage changed. Review the transfer again.");
const denied = () => new DriveError("forbidden", "Choose your own private item and an active team library you can edit.");
const age = 10 * 60 * 1000;

// ?1 organization, ?2 selected item, ?3 now (shared with privateTreeSql),
// ?4 team, ?5 sender, ?6 already inspected ids. Only counts and the
// sender's own role leave this Worker. A roster swap with identical role
// counts still invalidates the review. Bind the inherited rule inputs too.
const destinationSql = `WITH RECURSIVE
 ids(id) AS (SELECT value FROM json_each(?6)),
 ancestry(id) AS (
  SELECT ?2
  UNION SELECT f.folder_id FROM file f JOIN ancestry x ON x.id=f.id WHERE f.org_id=?1 AND f.folder_id IS NOT NULL
  UNION SELECT h.parent_id FROM folder h JOIN ancestry x ON x.id=h.id WHERE h.org_id=?1 AND h.parent_id IS NOT NULL
 ),
 relevant(id) AS (SELECT id FROM ids UNION SELECT id FROM ancestry),
 versions AS MATERIALIZED (
  SELECT v.object_key,v.bytes,v.scan,v.counted FROM ids CROSS JOIN file_version v
  WHERE v.file_id=ids.id AND v.org_id=?1
 ),
 keys AS (SELECT object_key,max(bytes) bytes FROM versions GROUP BY object_key),
 costs AS (SELECT coalesce(sum(k.bytes),0) delta FROM keys k LEFT JOIN files_space_object o
  ON o.org_id=?1 AND o.area='team:'||?4 AND o.object_key=k.object_key WHERE o.object_key IS NULL),
 policies(k,id,detail) AS (
  SELECT 'delivery',target,json_array(scope,actions,revision) FROM files_delivery WHERE org_id=?1 AND target IN (SELECT id FROM relevant)
  UNION ALL SELECT 'policy',id,json_array(label,value,actions,mode) FROM files_data_rule WHERE org_id=?1
  UNION ALL SELECT 'exception',rule,json_array(target,expires_at) FROM files_exception
   WHERE org_id=?1 AND target IN (SELECT id FROM relevant) AND expires_at>?3
  UNION ALL SELECT 'label',target_id,json_array(label_id,value,updated_at) FROM file_assignment WHERE org_id=?1 AND target_id IN (SELECT id FROM relevant)
  UNION ALL SELECT 'control',target_id,created_at FROM files_share_lock WHERE org_id=?1 AND target_id IN (SELECT id FROM relevant)
 ), inheritance(k,id,detail) AS (
  SELECT 'ancestor',id,json_array(parent_id,name,remember_by) FROM folder WHERE org_id=?1 AND id IN (SELECT id FROM ancestry)
  UNION ALL SELECT 'inherited',id,json_array(target_id,grantee_kind,grantee_id,role,expires_at) FROM share WHERE org_id=?1
    AND target_id IN (SELECT id FROM ancestry WHERE id<>?2) AND (expires_at IS NULL OR expires_at>?3)
  UNION ALL SELECT 'sync',id,root_id FROM files_sync_pair WHERE org_id=?1 AND root_id IN (SELECT id FROM ids)
  UNION ALL SELECT 'desktop',id,root FROM files_desktop WHERE org_id=?1 AND root IN (SELECT id FROM ids) AND expires>?3
  UNION ALL SELECT 'offer',id,target_id FROM files_handoff WHERE org_id=?1 AND target_id IN (SELECT id FROM ids) AND status='pending' AND expires_at>?3
 ), rules(k,id,detail) AS (
  SELECT * FROM policies UNION ALL SELECT * FROM inheritance
  UNION ALL SELECT 'request',id,target_id FROM file_access_request WHERE org_id=?1 AND target_id IN (SELECT id FROM ids) AND decision IS NULL
  UNION ALL SELECT 'send',id,file_id FROM files_account_copy WHERE org_id=?1 AND file_id IN (SELECT id FROM ids) AND expires>?3
 ),
 roster AS (
  SELECT m.user_id,m.library_role,m.role_revision,coalesce(k.version,0) membership FROM team_member m
  LEFT JOIN member_mark k ON k.org_id=m.org_id AND k.user_id=m.user_id
  WHERE m.org_id=?1 AND m.team_id=?4 ORDER BY m.user_id LIMIT 5001
 )
 SELECT json_object(
 'roster',json((SELECT json_group_array(json_array(user_id,library_role,role_revision,membership)) FROM roster)),
 'rules',json((SELECT json_group_array(json_array(k,id,detail)) FROM (SELECT * FROM rules ORDER BY k,id,detail LIMIT 4001))),
 'versionCount',(SELECT count(*) FROM versions),
 'unscanned',EXISTS(SELECT 1 FROM versions WHERE scan<>'clean'),
 'held',EXISTS(SELECT 1 FROM files_hold_item i JOIN files_hold h ON h.id=i.hold_id
  WHERE i.org_id=?1 AND i.file_id IN (SELECT id FROM ids) AND h.closed_at IS NULL AND h.until_ts>?3),
 'pending',EXISTS(SELECT 1 FROM files_record WHERE org_id=?1 AND file_id IN (SELECT id FROM ids) AND state='pending' AND due_at>?3),
 'historyBytes',(SELECT coalesce(sum(bytes),0) FROM versions),
 'addedBytes',(SELECT delta FROM costs),
 'used',coalesce(s.used,0),'reserved',coalesce(s.reserved,0),'ceiling',s.ceiling,'revision',coalesce(s.revision,0)
 ) AS body FROM team t LEFT JOIN files_space_usage s ON s.org_id=t.org_id AND s.area='team:'||t.team_id
 WHERE t.org_id=?1 AND t.team_id=?4 AND t.deleted_at IS NULL
 AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?1 AND user_id=?5)`;

type Facts = {
  roster: [string, FileLibraryRole, number, number][];
  rules: [string, string, unknown][];
  unscanned: number;
  held: number;
  pending: number;
  versionCount: number;
  historyBytes: number;
  addedBytes: number;
  used: number;
  reserved: number;
  ceiling: number | null;
};

async function inspect(d: Drive, p: Person, a: TeamMoveCommand) {
  if (p.guest || p.personal || !p.filesSession || !canRead(p) || !canWrite(p)) throw denied();
  const { id, team } = a;
  const plan = await inspectPrivateTree(d, p, id);
  if (plan.preview.manager !== p.userId || plan.preview.departure) throw denied();
  const ids = JSON.stringify(plan.ids);
  const row = await d.db.prepare(destinationSql).bind(p.orgId, id, d.now(), team, p.userId, ids).first<{ body: string }>();
  if (!row) throw denied();
  const facts = JSON.parse(row.body) as Facts;
  const { roster, rules, ceiling, used, reserved, historyBytes, addedBytes } = facts;
  if (roster.length > 5000 || rules.length > 4000 || row.body.length > 400000)
    throw new DriveError("invalid", "Choose a smaller transfer or library");
  const effective = p.role !== "member" ? "manager" : roster.find((x) => x[0] === p.userId)?.[1];
  if (effective !== "manager" && effective !== "editor" && effective !== "librarian") throw denied();
  if (facts.held) throw new DriveError("preserved", "This selection includes preserved files.");
  if (facts.pending || facts.unscanned || facts.versionCount !== plan.summary.versions)
    throw new DriveError("conflict", "Check the versions and finish outstanding signature and reading requests first.");
  // Evaluate rules again after taking the additional policy snapshot.
  // Its bytes are compared within the commit, before any grant ends.
  await checkRelocation(d, p.orgId, id, null);
  await enforceTree(d, forRecipient(p), p.orgId, plan.ids, ["share"]);
  const roles: TeamMoveReview["roles"] = {};
  if (p.role !== "member") for (const [, role] of roster) roles[role] = (roles[role] ?? 0) + 1;
  const expires = a.op === "teamMove" ? a.expires : d.now() + age;
  const proof = await hmacSha256Hex(
    d.urlSecret,
    JSON.stringify(["files.library.transfer.1", p.orgId, p.userId, p.role, p.filesSession, id, team, expires, plan.body, row.body]),
  );
  const count = (kind: string) => rules.filter((r) => r[0] === kind).length;
  const review: TeamMoveReview = {
    ...plan.summary,
    id,
    name: plan.preview.name,
    folder: plan.preview.folder,
    team,
    role: effective,
    members: roster.length,
    roles,
    historyBytes,
    addedBytes,
    available: ceiling === null ? null : Math.max(0, ceiling - used - reserved),
    ceiling,
    fits: ceiling === null || used + reserved + addedBytes <= ceiling,
    syncs: count("sync"),
    desktops: count("desktop"),
    offers: count("offer") + count("send"),
    requests: count("request"),
    inheritedLock: plan.inheritedLock,
    expires,
    proof,
  };
  return { plan, ids, destination: row.body, review };
}

export async function handleTeamMove(d: Drive, p: Person, a: TeamMoveCommand): Promise<TeamMoveReplies[keyof TeamMoveReplies]> {
  if (a.op === "teamMove" && (!a.endsExistingShares || a.expires <= d.now())) throw stale();
  const { plan, review, ids, destination } = await inspect(d, p, a);
  if (a.op === "teamMoveReview") return review;
  const now = d.now(),
    { id, team } = a;
  if (!constantTimeEqual(review.proof, a.proof) || a.expires <= now || a.expires > now + age) throw stale();
  if (!review.fits) throw new DriveError("quota_exceeded", "This transfer would exceed the team's storage budget.");
  const token = newId("tmv");
  const guard = { when: "EXISTS(SELECT 1 FROM files_team_move WHERE id=?)", args: [token] };
  const step = (sql: string, ...args: unknown[]) => d.db.prepare(sql + " AND " + guard.when).bind(...args, token);
  const targets = " IN (SELECT value FROM json_each(?))";
  // Keep the full move, per-file events, access changes and budget triggers
  // in one transaction. A failed guard leaves even the audit log untouched.
  const type = DRIVE_EVENT_TYPES.fileMoved;
  const snap = JSON.parse(plan.body) as { nodes: [string, string | null][] };
  const events = snap.nodes
    .filter(([key]) => key.startsWith("fil_"))
    .map(([file, parent]) => [
      newId("dev"),
      driveUrn("file", file),
      JSON.stringify(
        DRIVE_EVENT_DATA[type].parse({
          org: p.orgId,
          fileId: file,
          space: "team",
          by: { type: "user", id: p.userId },
          folderId: file === id ? null : parent,
        }),
      ),
    ]);
  const [accepted] = await d.db
    .batch([
      d.db
        .prepare(
          `INSERT INTO files_team_move(id,org_id,actor,team,targets)
    SELECT ?7,?1,?5,?4,?6 WHERE (${privateTreeSql})=?8 AND (${destinationSql})=?9`,
        )
        .bind(p.orgId, id, now, team, p.userId, ids, token, plan.body, destination),
      step(
        `DELETE FROM zip_ticket WHERE org_id=? AND (folder_id${targets} OR EXISTS(
   SELECT 1 FROM json_each(items) WHERE json_extract(value,'$.file')${targets}))`,
        p.orgId,
        ids,
        ids,
      ),
      step(`DELETE FROM files_sync_pair WHERE org_id=? AND root_id${targets}`, p.orgId, ids),
      step(`DELETE FROM files_account_copy WHERE org_id=? AND file_id${targets}`, p.orgId, ids),
      step(
        `UPDATE folder SET space_kind='team',space_ref=?,parent_id=CASE WHEN id=? THEN NULL ELSE parent_id END,updated_at=?,
   remember_by=NULL,remember_at=NULL,remember_role=NULL,memory_pass=NULL,memory_walk_file=NULL,memory_walk_folder=NULL
   WHERE org_id=? AND id${targets}`,
        team,
        id,
        now,
        p.orgId,
        ids,
      ),
      step(
        `UPDATE file SET space_kind='team',space_ref=?,folder_id=CASE WHEN id=? THEN NULL ELSE folder_id END,
   updated_at=?,revision=revision+1,delivery_epoch=? WHERE org_id=? AND id${targets}`,
        team,
        id,
        now,
        token,
        p.orgId,
        ids,
      ),
      step(`DELETE FROM share WHERE org_id=? AND target_id${targets}`, p.orgId, ids),
      step(
        `UPDATE file_invitation SET state='revoked',updated_at=? WHERE org_id=? AND target_id${targets}
   AND state IN ('pending','accepted')`,
        now,
        p.orgId,
        ids,
      ),
      step(`UPDATE files_app_grant SET revoked_at=? WHERE org_id=? AND file_id${targets} AND revoked_at IS NULL`, now, p.orgId, ids),
      step(
        `UPDATE files_handoff SET status='cancelled',decided_at=? WHERE org_id=? AND target_id${targets} AND status='pending'`,
        now,
        p.orgId,
        ids,
      ),
      step(
        `UPDATE file_access_request SET decision='declined',decided_by=?,decided_at=? WHERE org_id=? AND target_id${targets} AND decision IS NULL`,
        p.userId,
        now,
        p.orgId,
        ids,
      ),
      ...(plan.inheritedLock
        ? [
            step(
              `INSERT OR IGNORE INTO files_share_lock(target_id,org_id,created_by,created_at) SELECT ?,?,?,? WHERE 1`,
              id,
              p.orgId,
              p.userId,
              now,
            ),
          ]
        : []),
      step(
        `INSERT INTO outbox(id,org_id,type,subject,data,trace_id,created_at)
     SELECT json_extract(value,'$[0]'),?,?,json_extract(value,'$[1]'),json_extract(value,'$[2]'),?,? FROM json_each(?) WHERE 1`,
        p.orgId,
        type,
        outboundTraceparent() ?? null,
        now,
        JSON.stringify(events),
      ),
      auditStmt(
        d,
        p.orgId,
        actorOf(p),
        "library.transferred",
        id,
        {
          team,
          files: review.files,
          folders: review.folders,
          versions: review.versions,
          added: review.addedBytes,
          direct: review.direct,
          invites: review.invitations,
          links: review.links + review.endLinks,
          apps: review.applications,
        },
        guard,
      ),
      d.db.prepare("DELETE FROM files_team_move WHERE id=?").bind(token),
    ])
    .catch((error) => {
      if (String(error).includes("team_move_stale")) throw stale();
      throw budgetError(error);
    });
  if (!accepted?.meta.changes) throw stale();
  return { id, team, files: review.files, folders: review.folders, versions: review.versions, addedBytes: review.addedBytes };
}
