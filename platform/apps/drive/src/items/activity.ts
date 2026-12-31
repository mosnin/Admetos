import { DRIVE_ACTIVITY_PAGE, type DriveActivity, type DriveActivityPage } from "@admetos/contracts";
import { fileFor, folderFor } from "../access/authority.js";
import { VIEWER } from "../access/roles.js";
import { DriveError, type Drive } from "../core/context.js";
import { canRead, type Principal } from "../core/identity.js";
import { iso } from "../core/journal.js";

/** Actions about a single record: the audit log's own, newest first. Ids, actions and times only; detail stays here. */
const ACTIVITY_COLUMNS = `a.id, a.at, a.action, a.actor_type, a.actor_id, a.target,
  COALESCE((SELECT name FROM file WHERE id = a.target), (SELECT name FROM folder WHERE id = a.target)) AS target_name`;

type ActivityRow = {
  id: string;
  at: number;
  action: string;
  actor_type: DriveActivity["actor"]["type"];
  actor_id: string;
  target: string;
  target_name: string | null;
};

/**
 * What happened, read from the append-only audit log (ADR 0053 decision 23). A file's own rows for whoever may
 * read the file; a folder's, and those of what sits directly in it, for whoever may read the folder; and, with
 * no target, the workspace's for an owner or admin, without another living member's private space (a private
 * record, or a deleted one the log says was private, stays its owner's) or an app's.
 */
export async function listActivity(
  d: Drive,
  p: Principal,
  at: {
    filter?: import("@admetos/contracts").AuditFilter;
    target?: { kind: "file" | "folder"; id: string } | undefined;
    cursor?: string | undefined;
    limit?: number | undefined;
  },
): Promise<DriveActivityPage> {
  const limit = Math.min(Math.max(at.limit ?? DRIVE_ACTIVITY_PAGE, 1), DRIVE_ACTIVITY_PAGE);
  let after = "";
  const afterArgs: unknown[] = [];
  if (at.cursor !== undefined) {
    const m = /^(\d{1,16})\.([a-z]{3}_[A-Za-z0-9]{8,40})$/.exec(at.cursor);
    if (!m) throw new DriveError("invalid", "Unknown cursor");
    after = "AND (a.at < ? OR (a.at = ? AND a.id < ?))";
    afterArgs.push(Number(m[1]), Number(m[1]), m[2]);
  }
  let where: string;
  // A record's rows are kept by the workspace that owns it, which for one shared from elsewhere is not the reader's.
  const args: unknown[] = [p.orgId];
  if (at.target?.kind === "file") {
    const { file } = await fileFor(d, p, at.target.id, VIEWER);
    where = "a.target = ?";
    args[0] = file.org_id;
    args.push(file.id);
  } else if (at.target?.kind === "folder") {
    const { folder } = await folderFor(d, p, at.target.id, VIEWER);
    args[0] = folder.org_id;
    const { results } = await d.db
      .prepare("SELECT id FROM file WHERE folder_id = ?1 UNION ALL SELECT id FROM folder WHERE parent_id = ?1 LIMIT 500")
      .bind(folder.id)
      .all<{ id: string }>();
    // One bound JSON array, never a placeholder per id: D1 binds at most 100 parameters.
    where = "a.target IN (SELECT value FROM json_each(?))";
    args.push(JSON.stringify([folder.id, ...results.map((r) => r.id)]));
  } else {
    if (p.kind !== "person" || (p.role !== "owner" && p.role !== "admin"))
      throw new DriveError("forbidden", "Only an owner or admin reads the workspace's activity");
    // The role says whose feed it is; the token still has to be allowed to read Drive at all, as every targeted read asks.
    if (!canRead(p)) throw new DriveError("forbidden", "This token may not read Drive");
    // Another living member's private space, or an app's, whether the record is there now or the log says it was.
    const hidden = (kind: string, ref: string) =>
      `((${kind}) = 'app' OR ((${kind}) = 'private' AND (${ref}) <> ?2 AND NOT EXISTS (SELECT 1 FROM departed WHERE org_id = ?1 AND user_id = (${ref}))))`;
    // A record that is gone is shown only by the space its deletion recorded; a file or folder deleted before
    // deletions recorded one is hidden, failing closed. Targets that are not files or folders (the workspace, a
    // member, an app, a team) are shown.
    where = `(EXISTS (SELECT 1 FROM file f WHERE f.id = a.target AND NOT ${hidden("f.space_kind", "f.space_ref")})
      OR EXISTS (SELECT 1 FROM folder g WHERE g.id = a.target AND NOT ${hidden("g.space_kind", "g.space_ref")})
      OR (NOT EXISTS (SELECT 1 FROM file f WHERE f.id = a.target) AND NOT EXISTS (SELECT 1 FROM folder g WHERE g.id = a.target)
        AND (substr(a.target, 1, 4) NOT IN ('fil_', 'fld_')
          OR EXISTS (SELECT 1 FROM audit_log x WHERE x.org_id = ?1 AND x.target = a.target AND x.action IN ('file.deleted', 'folder.deleted')
            AND json_extract(x.detail, '$.space') IN ('workspace', 'team', 'private') AND NOT ${hidden("json_extract(x.detail, '$.space')", "json_extract(x.detail, '$.ref')")}))))`;
    args.push(p.userId);
    // Admin filters only narrow the normal visibility predicate. Values are
    // bound, including a literal action substring (no LIKE wildcards).
    const filter = at.filter;
    if (filter) {
      const narrow = (sql: string, ...values: unknown[]) => {
        where += " AND " + sql;
        args.push(...values);
      };
      if (filter.kind) narrow("a.actor_type=?", filter.kind);
      if (filter.actor) narrow("a.actor_id=?", filter.actor);
      if (filter.target) narrow("a.target=?", filter.target);
      if (filter.action) narrow("instr(lower(a.action), lower(?))>0", filter.action);
      if (filter.from) narrow("a.at>=?", Date.parse(filter.from));
      if (filter.before) narrow("a.at<?", Date.parse(filter.before));
      if (filter.product)
        narrow("((a.actor_type='app' AND a.actor_id=?) OR json_extract(a.detail,'$.app')=?)", filter.product, filter.product);
    }
  }
  const bound = [...args, ...afterArgs, limit + 1];
  const rows = await runActivity(d, at.target === undefined, where, after, bound);
  const more = rows.length > limit;
  const items = rows
    .slice(0, limit)
    .map((r): DriveActivity => ({
      id: r.id,
      at: iso(r.at),
      action: r.action,
      actor: { type: r.actor_type, id: r.actor_id },
      target: r.target,
      targetName: r.target_name,
    }));
  const last = rows[limit - 1];
  return { items, cursor: more && last ? `${last.at}.${last.id}` : null };
}

/** Number every placeholder, so the workspace's filter can name the org (?1) and the reader (?2) more than once. */
async function runActivity(d: Drive, workspace: boolean, where: string, after: string, bound: unknown[]): Promise<ActivityRow[]> {
  let n = workspace ? 2 : 1;
  const body = `${where} ${after}`.replace(/\?(\d)?/g, (m, k: string | undefined) => (k ? m : `?${++n}`));
  const sql = `SELECT ${ACTIVITY_COLUMNS} FROM audit_log a WHERE a.org_id = ?1 AND ${body} ORDER BY a.at DESC, a.id DESC LIMIT ?${n + 1}`;
  return (
    await d.db
      .prepare(sql)
      .bind(...bound)
      .all<ActivityRow>()
  ).results;
}
