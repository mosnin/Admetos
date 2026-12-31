import type { BudgetCommand, BudgetReplies, StorageBudget } from "@admetos/contracts";
import { visibleItem } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canRead, canWrite, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { ensureOrg } from "./storage/capacity.js";

type Input<T extends BudgetCommand["op"]> = Extract<BudgetCommand, { op: T }>;
const limit = 40;
const denied = () => new DriveError("forbidden", "A workspace manager sets storage budgets");
const restricted = () => new DriveError("not_found", "Library unavailable");
type Row = Omit<StorageBudget, "archived" | "status"> & { archived: number };
const status = (r: Pick<StorageBudget, "ceiling" | "used" | "reserved" | "warning">): StorageBudget["status"] =>
  r.ceiling === null
    ? "normal"
    : r.used + r.reserved >= r.ceiling
      ? "full"
      : (r.used + r.reserved) * 100 >= r.ceiling * r.warning
        ? "warning"
        : "normal";
const conditions = `s.ceiling IS NOT NULL AND (s.used+s.reserved)*100>=s.ceiling*s.warning
 AND (s.area NOT LIKE 'team:%' OR EXISTS(SELECT 1 FROM team t WHERE t.org_id=s.org_id AND t.team_id=substr(s.area,6) AND t.deleted_at IS NULL))`;
export const budgetAlerts = `SELECT count(*) FROM files_space_usage s WHERE s.org_id=?1 AND ${conditions}`;

export async function budgetWarnings(d: Drive, p: Person) {
  if (p.role === "member" || p.guest) return [];
  const { results } = await d.db
    .prepare(
      `SELECT s.area,s.revision,s.used,s.reserved,s.warning,s.ceiling
 FROM files_space_usage s WHERE s.org_id=?1 AND ${conditions} ORDER BY (s.used+s.reserved>=s.ceiling) DESC,s.area LIMIT 20`,
    )
    .bind(p.orgId)
    .all<Pick<StorageBudget, "area" | "revision" | "used" | "reserved" | "warning" | "ceiling">>();
  return results.map((row) => ({ area: row.area, revision: row.revision, status: status(row) }));
}

async function report(d: Drive, p: Person, a: Input<"storageBudgets">): Promise<BudgetReplies["storageBudgets"]> {
  const offset = a.offset ?? 0;
  // One D1 snapshot for both the page and totals. Files in other users'
  // private libraries contribute only to one combined private line.
  const [rows, totals] = await d.db.batch([
    d.db
      .prepare(
        `WITH areas(area) AS (
    SELECT 'workspace' UNION SELECT 'private' UNION SELECT area FROM files_space_usage WHERE org_id=?1
    UNION SELECT 'team:'||team_id FROM team WHERE org_id=?1 AND deleted_at IS NULL
   ) SELECT a.area,COALESCE(s.used,0) used,COALESCE(s.attributed,0) attributed,COALESCE(s.reserved,0) reserved,
    s.ceiling,COALESCE(s.warning,80) warning,COALESCE(s.revision,0) revision,
    (a.area LIKE 'team:%' AND NOT EXISTS(SELECT 1 FROM team t WHERE t.org_id=?1 AND t.team_id=substr(a.area,6) AND t.deleted_at IS NULL)) archived
    FROM areas a LEFT JOIN files_space_usage s ON s.org_id=?1 AND s.area=a.area
    WHERE ?4=0 OR (${conditions})
    ORDER BY CASE WHEN a.area='workspace' THEN 0 WHEN a.area='private' THEN 1 WHEN a.area LIKE 'team:%' THEN 2 ELSE 3 END,a.area
    LIMIT ?2 OFFSET ?3`,
      )
      .bind(p.orgId, limit + 1, offset, a.alerts ? 1 : 0),
    d.db
      .prepare(
        `WITH summary AS (SELECT COALESCE(sum(attributed),0) charged,COALESCE(sum(used),0) represented,COALESCE(sum(reserved),0) reserved
     FROM files_space_usage WHERE org_id=?1)
    SELECT charged,represented,reserved,used_bytes accountBytes,reserved_bytes accountReserved,quota_bytes quota,
     (SELECT COALESCE(sum(bytes),0) FROM files_draft WHERE org_id=?1) drafts,
     (${budgetAlerts}) alerts
    FROM summary,org_usage WHERE org_id=?1`,
      )
      .bind(p.orgId),
  ]);
  const aggregate = totals?.results[0] as BudgetReplies["storageBudgets"]["totals"] | undefined;
  if (!aggregate) throw restricted();
  const all = (rows?.results ?? []) as unknown as Row[];
  const items = all
    .slice(0, limit)
    .map((row) => ({ ...row, status: row.archived ? ("normal" as const) : status(row), archived: !!row.archived }));
  return { items, totals: aggregate, ...(all.length > limit ? { next: offset + limit } : {}) };
}
async function set(d: Drive, p: Person, a: Input<"setBudget">) {
  if (!canWrite(p)) throw denied();
  if (p.personal && !a.area.startsWith("app:")) throw denied();
  const revision = a.revision + 1;
  // A new setting must fit the current account cap and every byte already
  // promised, including transfers that began after the manager opened the UI.
  const [write] = await d.db.batch([
    d.db
      .prepare(
        `INSERT INTO files_space_usage(org_id,area,ceiling,warning,revision)
   SELECT ?1,?2,?3,?4,?5 FROM org_usage u WHERE u.org_id=?1 AND u.deleting=0 AND (?3 IS NULL OR ?3<=u.quota_bytes)
    AND (?2 NOT LIKE 'team:%' OR EXISTS(SELECT 1 FROM team WHERE org_id=?1 AND team_id=substr(?2,6) AND deleted_at IS NULL))
    AND (?6=0 OR EXISTS(SELECT 1 FROM files_space_usage WHERE org_id=?1 AND area=?2 AND revision=?6))
   ON CONFLICT(org_id,area) DO UPDATE SET ceiling=excluded.ceiling,warning=excluded.warning,revision=excluded.revision
    WHERE revision=?6 AND (excluded.ceiling IS NULL OR used+reserved<=excluded.ceiling)`,
      )
      .bind(p.orgId, a.area, a.ceiling, a.warning, revision, a.revision),
    auditStmt(
      d,
      p.orgId,
      actorOf(p),
      "budget.set",
      a.area,
      { ceiling: a.ceiling, warning: a.warning, revision },
      { when: "changes()=1", args: [] },
    ),
  ]);
  if (!write?.meta.changes) throw new DriveError("conflict", "Check the current budget, reservations and account limit");
  return { revision };
}
async function allowance(d: Drive, p: Person, area: string): Promise<BudgetReplies["allowance"]> {
  if (area.startsWith("app:") && p.role === "member") throw restricted();
  if (
    area.startsWith("team:") &&
    !(await d.db
      .prepare(
        `SELECT 1 FROM team t WHERE t.org_id=?1 AND t.team_id=?2 AND deleted_at IS NULL
   AND (?3=1 OR EXISTS(SELECT 1 FROM team_member WHERE org_id=?1 AND team_id=?2 AND user_id=?4))`,
      )
      .bind(p.orgId, area.slice(5), p.role === "member" ? 0 : 1, p.userId)
      .first())
  )
    throw restricted();
  const row = await d.db
    .prepare("SELECT used,reserved,warning,ceiling FROM files_space_usage WHERE org_id=? AND area=?")
    .bind(p.orgId, area)
    .first<Pick<StorageBudget, "used" | "reserved" | "warning" | "ceiling">>();
  if (row?.ceiling == null) return null;
  return { ceiling: row.ceiling, warning: row.warning, available: Math.max(0, row.ceiling - row.used - row.reserved), status: status(row) };
}
export async function handleBudgets(d: Drive, p: Person, a: BudgetCommand): Promise<BudgetReplies[keyof BudgetReplies]> {
  if (p.guest || !canRead(p)) throw denied();
  if (a.op === "allowance") {
    if (!a.item) return allowance(d, p, a.area);
    const visible = await visibleItem(d, p, a.item);
    const space = visible?.folder?.space ?? visible?.file?.space;
    if (!space || !visible?.writable || space.kind === "private") return null;
    const actual = space.kind === "workspace" ? "workspace" : space.kind === "team" ? "team:" + space.teamId : "app:" + space.appId;
    return allowance(d, p, actual);
  }
  if (p.role === "member") throw denied();
  await ensureOrg(d, p.orgId, p.personal);
  if (a.op === "storageBudgets") return report(d, p, a);
  return set(d, p, a);
}
