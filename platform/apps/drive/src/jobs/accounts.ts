import { ACCOUNTS_EVENT_DATA, ACCOUNTS_EVENT_TYPES, membershipChangeApplies } from "@admetos/contracts";
import { outboundTraceparent } from "@admetos/sdk/trace";
import { z } from "zod";
import type { Drive } from "../core/context.js";
import type { Actor } from "../core/identity.js";
import { auditStmt, type Guard } from "../core/journal.js";
import { requestsLostSql, type RequestRow } from "../sharing/link-policy.js";
import { abortRequestUploads, REQUEST_UPLOADS_SWEPT } from "../sharing/revocation.js";
import { ensureOrg } from "../storage/capacity.js";
import { abort } from "../uploads/abort.js";
import type { UploadRow } from "../uploads/record.js";

const AccountsEnvelope = z.object({
  id: z.string().min(1).max(200),
  source: z.literal("adm://accounts"),
  type: z.string(),
  orgid: z.string().min(1),
  data: z.unknown(),
});

/**
 * Accounts hands lifecycle events over the service binding (ADR 0036
 * decision 10, the same path). Files are the workspace's: a member leaving
 * or an app removed changes who reaches them, never deletes them. Only a
 * deleted workspace takes its files with it, purged by the cron.
 */
export async function applyAccountsEvent(d: Drive, raw: unknown): Promise<boolean> {
  const env = AccountsEnvelope.safeParse(raw);
  if (!env.success) return false;
  const e = env.data;
  if (await d.db.prepare("SELECT 1 AS x FROM received_event WHERE source = 'accounts' AND id = ?").bind(e.id).first()) return false;
  const schema = (ACCOUNTS_EVENT_DATA as Record<string, z.ZodTypeAny>)[e.type];
  const parsed = schema?.safeParse(e.data);
  if (!parsed?.success || (parsed.data as { org?: string }).org !== e.orgid) return false;
  const data = parsed.data as Record<string, string> & { membershipVersion?: number; teams?: string[] };
  const org = e.orgid;
  const actor: Actor = { type: "system", id: "accounts" };
  const stmts: D1PreparedStatement[] = [];
  const endedRequests: string[] = [];
  const archivedUploads: UploadRow[] = [];
  const leftUploads: UploadRow[] = [];
  const seen = () =>
    d.db.prepare("INSERT OR IGNORE INTO received_event (source, id, received_at) VALUES ('accounts', ?, ?)").bind(e.id, d.now());
  // A person's footing (role, teams, membership) changes in any order and applies newest first
  // (`membershipChangeApplies`). The mark is moved first in the batch, and every write of the change is made
  // only while the mark is this change's own version after that, so of two changes applied at once only the
  // newer one's writes land, whichever read the mark first.
  const footing = async (): Promise<{ guard: Guard; mark: D1PreparedStatement | null } | null> => {
    const mark = await d.db
      .prepare("SELECT version FROM member_mark WHERE org_id = ? AND user_id = ?")
      .bind(org, data.userId)
      .first<{ version: number }>();
    if (!membershipChangeApplies(mark?.version, data.membershipVersion)) return null;
    if (data.membershipVersion === undefined)
      return {
        mark: null,
        guard: { when: "NOT EXISTS (SELECT 1 FROM member_mark WHERE org_id = ? AND user_id = ?)", args: [org, data.userId] },
      };
    return {
      mark: d.db
        .prepare(
          "INSERT INTO member_mark (org_id, user_id, version) VALUES (?, ?, ?) ON CONFLICT (org_id, user_id) DO UPDATE SET version = max(version, excluded.version)",
        )
        .bind(org, data.userId, data.membershipVersion),
      guard: {
        when: "(SELECT version FROM member_mark WHERE org_id = ? AND user_id = ?) = ?",
        args: [org, data.userId, data.membershipVersion],
      },
    };
  };
  const guarded = (g: Guard, sql: string, ...args: unknown[]) => d.db.prepare(`${sql} AND ${g.when}`).bind(...args, ...g.args);
  /** The person's teams, replaced whole by the footing that applied; a team it names exists. */
  const teamsStmts = (g: Guard, teams: readonly string[]) => [
    guarded(
      g,
      "DELETE FROM team_member WHERE org_id = ? AND user_id = ? AND team_id NOT IN (SELECT value FROM json_each(?))",
      org,
      data.userId,
      JSON.stringify(teams),
    ),
    ...teams.flatMap((t) => [
      d.db.prepare(`INSERT OR IGNORE INTO team (org_id, team_id) SELECT ?, ? WHERE ${g.when}`).bind(org, t, ...g.args),
      d.db
        .prepare(`INSERT OR IGNORE INTO team_member (org_id, user_id, team_id) SELECT ?, ?, ? WHERE ${g.when}`)
        .bind(org, data.userId, t, ...g.args),
    ]),
  ];
  switch (e.type) {
    case ACCOUNTS_EVENT_TYPES.memberRemoved: {
      // Leaving ends their shares and their teams, and hands their private space to the owners and admins; a
      // removal older than a footing already applied (they came back since) changes nothing. It ends their file
      // requests for good, as a role change ends those the new role could not make: each revoked and recorded
      // beside the change, its open uploads aborted after it. Coming back never revives one; they make a new
      // one. Their own uploads still open end too, so a ticket held from before cannot land after they left.
      const f = await footing();
      if (!f) {
        await seen().run();
        return false;
      }
      if (f.mark) stmts.push(f.mark);
      stmts.push(guarded(f.guard, "DELETE FROM file_preference WHERE org_id = ? AND user_id = ?", org, data.userId));
      stmts.push(guarded(f.guard, "DELETE FROM files_display WHERE org_id = ? AND user_id = ?", org, data.userId));
      stmts.push(guarded(f.guard, "DELETE FROM files_digest WHERE org_id = ? AND user_id = ?", org, data.userId));
      // Their file requests and their edit links (decision 24), each recorded as unshared from its own target.
      const theirs =
        "s.org_id = ? AND s.grantee_kind = 'link' AND (s.role IN ('upload', 'editor') OR (s.role='viewer' AND s.target_kind='folder' AND s.maker_role IS NOT NULL)) AND s.created_by_type = 'user' AND s.created_by = ?";
      const { results: open } = await d.db
        .prepare(
          `SELECT DISTINCT u.by_id FROM upload u JOIN share s ON s.id = u.by_id WHERE u.by_type = 'link' AND u.status IN ('open', 'completing') AND ${theirs} LIMIT ${REQUEST_UPLOADS_SWEPT}`,
        )
        .bind(org, data.userId)
        .all<{ by_id: string }>();
      endedRequests.push(...open.map((u) => u.by_id));
      const { results: held } = await d.db
        .prepare(
          `SELECT * FROM upload WHERE org_id = ? AND by_type = 'user' AND by_id = ? AND status = 'open' LIMIT ${REQUEST_UPLOADS_SWEPT}`,
        )
        .bind(org, data.userId)
        .all<UploadRow>();
      leftUploads.push(...held);
      stmts.push(
        d.db
          .prepare(
            `INSERT INTO audit_log (id, at, org_id, actor_type, actor_id, action, target, detail, trace_id)
             SELECT 'aud_' || lower(hex(randomblob(12))), ?, ?, 'system', 'accounts', s.target_kind || '.unshared', s.target_id, json_object('share', s.id, 'reason', 'member_removed'), ? FROM share s WHERE ${theirs} AND ${f.guard.when}`,
          )
          .bind(d.now(), org, outboundTraceparent() ?? null, org, data.userId, ...f.guard.args),
        d.db.prepare(`DELETE FROM share AS s WHERE ${theirs} AND ${f.guard.when}`).bind(org, data.userId, ...f.guard.args),
        d.db
          .prepare(`INSERT OR IGNORE INTO departed (org_id, user_id, at) SELECT ?, ?, ? WHERE ${f.guard.when}`)
          .bind(org, data.userId, d.now(), ...f.guard.args),
        guarded(f.guard, "DELETE FROM share WHERE org_id = ? AND grantee_kind = 'person' AND grantee_id = ?", org, data.userId),
        guarded(f.guard, "DELETE FROM team_member WHERE org_id = ? AND user_id = ?", org, data.userId),
        guarded(f.guard, "DELETE FROM files_app_receipt WHERE org_id=? AND person=?", org, data.userId),
        guarded(
          f.guard,
          "UPDATE files_app_grant SET revoked_at=? WHERE org_id=? AND owner=? AND revoked_at IS NULL",
          d.now(),
          org,
          data.userId,
        ),
        guarded(
          f.guard,
          "UPDATE file_invitation SET state='revoked',updated_at=? WHERE ((org_id=? AND sender_id=?) OR (accepted_org=? AND accepted_by=?)) AND state IN ('accepted','pending')",
          d.now(),
          org,
          data.userId,
          org,
          data.userId,
        ),
        auditStmt(d, org, actor, "member.departed", data.userId!, {}, f.guard),
      );
      break;
    }
    case ACCOUNTS_EVENT_TYPES.memberRoleChanged:
    case ACCOUNTS_EVENT_TYPES.memberTeamsChanged: {
      // A file request is held to the rule that let its maker make it, under their role now: one that applies
      // moves the maker's requests to the new role, and revokes, in the same batch, those the new role could not
      // make. Each upload checks the request again too (`requestStands`). The teams it carries replace the
      // person's whole, so a team left is out of reach on the next call; a role change from before teams
      // carries none and leaves them as they are.
      const f = await footing();
      if (!f) {
        await seen().run();
        return false;
      }
      if (f.mark) stmts.push(f.mark);
      // Someone with a footing in the workspace is in it: they came back if they had left.
      stmts.push(guarded(f.guard, "DELETE FROM departed WHERE org_id = ? AND user_id = ?", org, data.userId));
      if (data.teams) stmts.push(...teamsStmts(f.guard, data.teams));
      const role = data.role as RequestRow["maker_role"];
      // The whole set at once: the requests the new role could not have made are recorded and revoked by the
      // same selection, the rest move to the new role. Their open uploads end after the batch.
      const lost = requestsLostSql(role === "owner" || role === "admin");
      const sel = `s.org_id = ? AND (s.role = 'upload' OR (s.grantee_kind='link' AND s.role='viewer' AND s.target_kind='folder' AND s.maker_role IS NOT NULL)) AND s.created_by_type = 'user' AND s.created_by = ? AND ${lost} AND ${f.guard.when}`;
      const selArgs = [org, data.userId, ...f.guard.args];
      const { results: open } = await d.db
        .prepare(
          `SELECT DISTINCT u.by_id FROM upload u JOIN share s ON s.id = u.by_id WHERE u.by_type = 'link' AND u.status IN ('open', 'completing') AND s.org_id = ? AND s.role = 'upload' AND s.created_by_type = 'user' AND s.created_by = ? AND ${lost} LIMIT ${REQUEST_UPLOADS_SWEPT}`,
        )
        .bind(org, data.userId)
        .all<{ by_id: string }>();
      endedRequests.push(...open.map((u) => u.by_id));
      stmts.push(
        d.db
          .prepare(
            `INSERT INTO audit_log (id, at, org_id, actor_type, actor_id, action, target, detail, trace_id)
             SELECT 'aud_' || lower(hex(randomblob(12))), ?, ?, 'system', 'accounts', 'folder.unshared', s.target_id, json_object('share', s.id, 'reason', 'role_changed'), ? FROM share s WHERE ${sel}`,
          )
          .bind(d.now(), org, outboundTraceparent() ?? null, ...selArgs),
        d.db.prepare(`DELETE FROM share AS s WHERE ${sel}`).bind(...selArgs),
        guarded(
          f.guard,
          "UPDATE share SET maker_role = ? WHERE org_id = ? AND grantee_kind = 'link' AND (role IN ('upload','editor') OR (role='viewer' AND target_kind='folder' AND maker_role IS NOT NULL)) AND created_by_type = 'user' AND created_by = ? AND maker_role <> ?",
          role,
          org,
          data.userId,
          role,
        ),
        // What they asked Stored to remember is held to their role now too (decision 26).
        guarded(f.guard, "UPDATE folder SET remember_role = ? WHERE org_id = ? AND remember_by = ?", role, org, data.userId),
        guarded(f.guard, "DELETE FROM files_account_copy WHERE org_id=? AND user_id=?", org, data.userId),
        guarded(f.guard, "DELETE FROM files_tree_batch WHERE org_id=? AND user_id=?", org, data.userId),
        guarded(f.guard, "DELETE FROM files_hold_grant WHERE org_id=? AND (user_id=? OR by_id=?)", org, data.userId, data.userId),
        guarded(
          f.guard,
          "UPDATE files_hold SET requested_by=NULL,requested_at=NULL,revision=revision+1 WHERE org_id=? AND requested_by=? AND closed_at IS NULL",
          org,
          data.userId,
        ),
        // Their uploads still unfinished are completed under the role they hold now.
        guarded(
          f.guard,
          "UPDATE upload SET by_role = ? WHERE org_id = ? AND by_type = 'user' AND by_id = ? AND status IN ('open', 'completing')",
          role,
          org,
          data.userId,
        ),
      );
      stmts.push(auditStmt(d, org, actor, "member.role_changed", data.userId!, { role }, f.guard));
      break;
    }
    case ACCOUNTS_EVENT_TYPES.teamUpdated:
      // A team exists. Drive keeps no name: the pages ask Accounts. A deleted team is never brought back.
      stmts.push(
        d.db.prepare("INSERT OR IGNORE INTO team (org_id, team_id) VALUES (?, ?)").bind(org, data.teamId),
        auditStmt(d, org, actor, "team.updated", data.teamId!),
      );
      break;
    case ACCOUNTS_EVENT_TYPES.teamDeleted: {
      // The team's space keeps every file as a read-only archive (levelOn): only the workspace's owners and
      // admins reach it, to read and clear it out. Its members' footings no longer name it, and every share on
      // its files and folders ends (file requests included, each recorded beside the change); levelOn would
      // ignore one left behind anyway.
      const space = "space_kind = 'team' AND space_ref = ? AND org_id = ?";
      const onSpace = `s.org_id = ? AND ((s.target_kind = 'file' AND s.target_id IN (SELECT id FROM file WHERE ${space})) OR (s.target_kind = 'folder' AND s.target_id IN (SELECT id FROM folder WHERE ${space})))`;
      const spaceArgs = [org, data.teamId, org, data.teamId, org];
      const { results: open } = await d.db
        .prepare(
          `SELECT DISTINCT by_id FROM upload WHERE org_id = ? AND space_kind = 'team' AND space_ref = ? AND by_type = 'link' AND status IN ('open', 'completing') LIMIT ${REQUEST_UPLOADS_SWEPT}`,
        )
        .bind(org, data.teamId)
        .all<{ by_id: string }>();
      endedRequests.push(...open.map((u) => u.by_id));
      // The space's own uploads still open can never finish now (finishOpen refuses an archive): give their
      // space back at once. Any beyond the bound are given back when they expire.
      const { results: mine } = await d.db
        .prepare(
          `SELECT * FROM upload WHERE org_id = ? AND space_kind = 'team' AND space_ref = ? AND by_type <> 'link' AND status = 'open' LIMIT ${REQUEST_UPLOADS_SWEPT}`,
        )
        .bind(org, data.teamId)
        .all<UploadRow>();
      archivedUploads.push(...mine);
      stmts.push(
        d.db
          .prepare(
            "INSERT INTO team (org_id, team_id, deleted_at) VALUES (?, ?, ?) ON CONFLICT (org_id, team_id) DO UPDATE SET deleted_at = coalesce(deleted_at, excluded.deleted_at)",
          )
          .bind(org, data.teamId, d.now()),
        d.db.prepare("DELETE FROM team_member WHERE org_id = ? AND team_id = ?").bind(org, data.teamId),
        d.db
          .prepare(
            `INSERT INTO audit_log (id, at, org_id, actor_type, actor_id, action, target, detail, trace_id)
             SELECT 'aud_' || lower(hex(randomblob(12))), ?, ?, 'system', 'accounts', s.target_kind || '.unshared', s.target_id, json_object('share', s.id, 'reason', 'team_deleted'), ? FROM share s WHERE ${onSpace}`,
          )
          .bind(d.now(), org, outboundTraceparent() ?? null, ...spaceArgs),
        d.db.prepare(`DELETE FROM share AS s WHERE ${onSpace}`).bind(...spaceArgs),
        auditStmt(d, org, actor, "team.deleted", data.teamId!),
      );
      break;
    }
    case ACCOUNTS_EVENT_TYPES.agentRevoked:
      stmts.push(
        d.db.prepare("DELETE FROM share WHERE org_id = ? AND grantee_kind = 'agent' AND grantee_id = ?").bind(org, data.agentId),
        auditStmt(d, org, actor, "agent.revoked", data.agentId!),
      );
      break;
    case ACCOUNTS_EVENT_TYPES.installationRemoved:
      // The app's attachments stay the workspace's; its owners and admins see them in the app's space.
      stmts.push(
        d.db.prepare("DELETE FROM files_app_receipt WHERE org_id=? AND app_id=?").bind(org, data.appId),
        d.db
          .prepare("UPDATE files_app_grant SET revoked_at=? WHERE org_id=? AND app_id=? AND revoked_at IS NULL")
          .bind(d.now(), org, data.appId),
        d.db
          .prepare(
            "UPDATE files_linked_item SET urn=NULL,installation=NULL WHERE org_id=? AND app_id=? AND substr(installation,1,instr(installation,'.')-1)=?",
          )
          .bind(org, data.appId, data.installationId ?? ""),
        auditStmt(d, org, actor, "installation.removed", data.appId!),
      );
      break;
    case ACCOUNTS_EVENT_TYPES.organizationDeleted:
      await ensureOrg(d, org, false);
      stmts.push(d.db.prepare("DELETE FROM files_digest WHERE org_id=?").bind(org));
      stmts.push(
        d.db.prepare("DELETE FROM files_display WHERE org_id=?").bind(org),
        d.db.prepare("DELETE FROM file_preference WHERE org_id=?").bind(org),
      );
      stmts.push(
        d.db.prepare("DELETE FROM files_app_receipt WHERE org_id=?").bind(org),
        d.db.prepare("UPDATE org_usage SET deleting = 1 WHERE org_id = ?").bind(org),
        d.db.prepare("DELETE FROM share WHERE org_id = ? OR (grantee_kind = 'workspace' AND grantee_id = ?)").bind(org, org),
        auditStmt(d, org, actor, "organization.deleting", org),
      );
      break;
    default:
      await seen().run();
      return false;
  }
  stmts.push(seen());
  await d.db.batch(stmts);
  // Only the requests the batch did end: one whose revocation a newer change overtook still stands.
  const ended: string[] = [];
  for (const id of new Set(endedRequests))
    if (!(await d.db.prepare("SELECT 1 AS x FROM share WHERE id = ?").bind(id).first())) ended.push(id);
  await abortRequestUploads(d, ended);
  for (const u of archivedUploads) await abort(d, u);
  // Only if the removal applied: a newer footing overtook it when they are no longer departed.
  if (
    leftUploads.length &&
    (await d.db.prepare("SELECT 1 AS x FROM departed WHERE org_id = ? AND user_id = ?").bind(org, data.userId).first())
  )
    for (const u of leftUploads) await abort(d, u);
  return true;
}
