import {
  DRIVE_EVENT_TYPES,
  type FilesContext,
  type SharePeopleCommand,
  type SharePeopleReplies,
  type SharePersonResult,
} from "@admetos/contracts";
import { enforce } from "./access/authority.js";
import { requireShare } from "./access/policy.js";
import { accessReport } from "./access/review.js";
import { EDITOR } from "./access/roles.js";
import { visiblePage } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canWrite, type Person } from "./core/identity.js";
import { auditStmt, eventStmt } from "./core/journal.js";
import { fileState } from "./access-state.js";
import { reviewedWhen, reviewMove } from "./move-review.js";
import { canonicalJson, constantTimeEqual, hmacSha256Hex, newId } from "./util.js";

const stale = () => new DriveError("conflict", "Review the current item, people and access again");
const unavailable = () => new DriveError("not_found", "The item or a workspace member is no longer available");
const rank = { none: 0, viewer: 1, commenter: 2, editor: 3 };

// Folder grants and sharing controls are covered by reviewMove. Also bind
// the people, their teams (including indirect grants), labels and policy
// exceptions that can change eligibility even with the same direct grants.
const policyState = `WITH facts(kind, k, v) AS (
  SELECT 'member',user_id,version FROM member_mark WHERE org_id=?1 AND user_id IN (SELECT value FROM json_each(?2))
  UNION ALL SELECT 'team',json_array(m.user_id,m.team_id),json_array(m.library_role,m.role_revision,t.deleted_at)
    FROM team_member m LEFT JOIN team t ON t.org_id=m.org_id AND t.team_id=m.team_id
    WHERE m.org_id=?1 AND m.user_id IN (SELECT value FROM json_each(?2))
  UNION ALL SELECT 'rule',r.id,json_array(r.label,r.value,r.mode,r.actions,r.created_at)
    FROM files_data_rule r WHERE r.org_id=?1 AND EXISTS(SELECT 1 FROM json_each(r.actions) WHERE value='share')
  UNION ALL SELECT 'assignment',label_id,json_array(value,updated_at)
    FROM file_assignment WHERE target_id=?3 AND org_id=?1
  UNION ALL SELECT 'allow',rule,expires_at FROM files_exception WHERE org_id=?1 AND target=?3 AND expires_at>?4
  )
  SELECT json_group_array(json_array(kind,k,v)) AS state FROM (SELECT * FROM facts ORDER BY kind,k,v LIMIT 513)`;
function guarded(d: Drive, condition: string, args: unknown[]) {
  // The existing assertion view aborts the entire transaction on false
  // or NULL, including every earlier notice, event and access change.
  return d.db.prepare(`INSERT INTO files_product_guard(valid) SELECT (${condition})`).bind(...args);
}
async function snapshot(d: Drive, sql: string, args: unknown[], file = false) {
  const state = (
    await d.db
      .prepare(sql)
      .bind(...args)
      .first<{ state: string }>()
  )?.state;
  if (!state || state.length > 48000) throw unavailable();
  const items = file ? JSON.parse(state)[8] : JSON.parse(state);
  if ((typeof items === "string" ? JSON.parse(items) : items).length > 512) throw unavailable();
  return state;
}

export async function handleSharePeople(
  d: Drive,
  p: Person,
  a: SharePeopleCommand,
  context: FilesContext,
): Promise<SharePeopleReplies["sharePeople"]> {
  if (p.personal || p.guest || !canWrite(p)) throw new DriveError("forbidden", "Choose people in this workspace");
  const { id, recipients, expiresAt, message, confirm } = a;
  const now = d.now();
  const end = expiresAt ? Date.parse(expiresAt) : null;
  if (end !== null && (!Number.isFinite(end) || end <= now)) throw new DriveError("invalid", "Choose a future expiration");
  if (confirm && (confirm.expires <= now || confirm.expires > now + 10 * 60000)) throw stale();
  const roster = new Map(context.members?.map((m) => [m.userId, m]));
  if (recipients.some((r) => !roster.has(r.userId) || r.userId === p.userId)) throw unavailable();
  const ids = JSON.stringify([p.userId, ...recipients.map((r) => r.userId)]);
  const org = p.orgId;
  const policy = await snapshot(d, policyState, [org, ids, id, now]);
  const state = id.startsWith("fil_") ? await snapshot(d, fileState, [now, ids, id, org], true) : null;
  const levels = new Map<string, number>();
  const found = (await visiblePage(d, p, [id], false, levels)).get(id);
  const item = found?.file ?? found?.folder;
  const level = levels.get(id) ?? 0;
  if (!item || !found?.writable || level < EDITOR || item.space.kind === "app") throw unavailable();
  const folderId = found.file ? found.file.folderId : id;
  const path = folderId ? await reviewMove(d, null, folderId, now) : undefined;
  if (folderId && !path) throw unavailable();
  await requireShare(d, p, id, level, "person");
  await enforce(d, p, org, id, ["share"]);

  const rows: SharePersonResult[] = [];
  const details = [];
  for (const requested of recipients) {
    const member = roster.get(requested.userId)!;
    const access = await accessReport(d, p, id, member);
    // This action only adds missing rights. Never lower, renew or
    // replace a direct grant. Existing grants use Change in the share sheet.
    const decision = access.sources.some((s) => s.via === "direct" && s.grant)
      ? "direct"
      : rank[access.role] >= rank[requested.role]
        ? "existing"
        : access.ceiling && rank[requested.role] > rank[access.ceiling]
          ? "ceiling"
          : "share";
    rows.push({ ...requested, current: access.role, decision, ...(access.ceiling ? { ceiling: access.ceiling } : {}) });
    details.push({ member, access });
  }
  const expires = Math.min(confirm?.expires ?? now + 10 * 60000, end ?? Infinity);
  const proof = await hmacSha256Hex(
    d.urlSecret,
    "files.share-people.v1\n" +
      canonicalJson({
        org,
        actor: p.userId,
        role: p.role,
        id,
        name: item.name,
        policy,
        state,
        path: path?.seal.value ?? null,
        rows,
        details,
        end,
        message: message ?? null,
        expires,
      }),
  );
  const result = { name: item.name, ...(found.file ? { version: found.file.version } : {}), recipients: rows, confirm: { expires, proof } };
  if (!confirm) return { ...result, status: "review" };
  const at = d.now();
  if (expires <= at || !constantTimeEqual(proof, confirm.proof)) throw stale();
  const changes = rows.filter((row) => row.decision === "share");
  if (!changes.length) return { ...result, status: "unchanged" };

  const write = [guarded(d, "(" + policyState + ")=?", [org, ids, id, at, policy])];
  if (state) write.push(guarded(d, "(" + fileState + ")=?", [at, ids, id, org, state]));
  if (path) {
    const guard = reviewedWhen(path.seal, at);
    write.push(guarded(d, guard.when, guard.args));
  }
  const target = found.file ? "file" : "folder";
  for (const { userId, role } of changes) {
    const shareId = newId("shr");
    write.push(
      d.db
        .prepare(
          `INSERT INTO share(id,org_id,target_kind,target_id,grantee_kind,grantee_id,role,expires_at,created_by_type,created_by,created_at)
      VALUES(?,?,?,?,'person',?,?,?,'user',?,?)`,
        )
        .bind(shareId, org, target, id, userId, role, end, p.userId, at),
      guarded(d, "changes()=1", []),
      auditStmt(d, org, actorOf(p), target + ".shared", id, { share: shareId, grantee: "person", role }),
    );
    if (found.file)
      write.push(
        eventStmt(d, org, DRIVE_EVENT_TYPES.fileShared, found.file.urn, {
          org,
          fileId: id,
          space: item.space.kind,
          by: { type: "user", id: p.userId },
          shareId,
          grantee: "person",
          role,
        }),
      );
    if (message !== undefined) {
      const notice = "ntc_" + crypto.randomUUID().replaceAll("-", "");
      write.push(
        d.db
          .prepare("INSERT INTO files_notice(id,org_id,user_id,target_id,share_id,sender_id,note,created_at) VALUES(?,?,?,?,?,?,?,?)")
          .bind(notice, org, userId, id, shareId, p.userId, message, at),
        guarded(d, "changes()=1", []),
      );
    }
  }
  try {
    await d.db.batch(write);
  } catch (error) {
    if (String(error).includes("files_product_changed")) throw stale();
    throw error;
  }
  return { ...result, status: "granted" };
}
