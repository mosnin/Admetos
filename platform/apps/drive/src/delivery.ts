import type { DeliveryAction, DeliveryCommand, DeliveryFlags, DeliveryPrefs, DeliveryReplies, DeliveryRule } from "@admetos/contracts";
import {
  actorOf,
  auditStmt,
  canRead,
  canWrite,
  deliveryLevel,
  CONTRIBUTE,
  DriveError,
  sharingControls,
  textOf,
  visibleItem,
  visiblePage,
  type Drive,
  type Principal,
} from "./drive.js";
import { withGuest, type Person } from "./guest.js";
import { newId } from "./util.js";

const iso = (n: number) => new Date(n).toISOString();
const denied = () => new DriveError("forbidden", "A file manager or workspace policy restricts this action. Contact the manager.");
type Hit = {
  item: string;
  target: string;
  rule: string | null;
  actions: string;
  approval_until: number | null;
  mode: "observe" | "block";
  scope: "readers" | "nonManagers" | "all";
};
const unique = <T>(values: T[]) => [...new Set(values)];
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
async function applicable(d: Drive, p: Principal | null, org: string, ids: string[], visitor = false, levels = new Map<string, number>()) {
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
function summarize(hits: RuleHit[]): DeliveryFlags {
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
          auditStmt(d, org, p ? actorOf(p) : { type: "link", id: "anonymous" }, hit.mode === "block" ? "policy.denied" : "policy.observed", id, {
            action,
            rule: hit.rule,
          }),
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
function manager(p: Person) {
  if (p.guest || p.role === "member" || !canRead(p)) throw denied();
}
async function preferences(d: Drive, p: Person, a: Extract<DeliveryCommand, { op: "delivery" }>): Promise<DeliveryPrefs> {
  const who = await sharingControls(d, p, a.id);
  if (a.set) {
    if (!who.manager || !canWrite(p) || a.set.actions.some((v) => !["download", "copy", "print", "offline"].includes(v))) throw denied();
    const settings = JSON.stringify(unique(a.set.actions));
    const [r] = await d.db.batch([
      d.db
        .prepare(
          `INSERT INTO files_delivery(org_id,target,scope,actions,revision,updated_at,updated_by)
     SELECT ?1,?2,?3,?4,1,?5,?6 WHERE ?7=0 OR EXISTS(SELECT 1 FROM files_delivery WHERE target=?2 AND org_id=?1 AND revision=?7)
     ON CONFLICT(target) DO UPDATE SET scope=excluded.scope,actions=excluded.actions,revision=revision+1,updated_at=excluded.updated_at,updated_by=excluded.updated_by
     WHERE org_id=?1 AND revision=?7`,
        )
        .bind(p.orgId, a.id, a.set.scope, settings, d.now(), p.userId, a.set.revision),
      auditStmt(d, p.orgId, actorOf(p), "delivery.changed", a.id, { scope: a.set.scope, actions: settings }, { when: "changes()=1", args: [] }),
    ]);
    if (!r?.meta.changes) throw new DriveError("conflict", "These permissions changed. Reopen the file to review them.");
  }
  const row = await d.db
    .prepare("SELECT actions,scope,revision FROM files_delivery WHERE org_id=? AND target=?")
    .bind(p.orgId, a.id)
    .first<{ scope: DeliveryPrefs["own"]["scope"]; revision: number; actions: string }>();
  return {
    manager: who.manager,
    ...(await permissions(d, p, a.id)),
    own: { scope: row?.scope ?? "readers", revision: row?.revision ?? 0, actions: row ? (JSON.parse(row.actions) as DeliveryAction[]) : [] },
  };
}
async function rules(d: Drive, p: Person): Promise<DeliveryReplies["dataRules"]> {
  const { results } = await d.db.prepare("SELECT * FROM files_data_rule WHERE org_id=? ORDER BY created_at DESC,id").bind(p.orgId).all<{
    id: string;
    name: string;
    label: string | null;
    value: string | null;
    mode: DeliveryRule["mode"];
    created_at: number;
    created_by: string;
    actions: string;
  }>();
  const overrides = await d.db
    .prepare("SELECT * FROM files_exception WHERE org_id=? AND expires_at>? ORDER BY expires_at LIMIT 100")
    .bind(p.orgId, d.now())
    .all<{ target: string; rule: string; by_user: string; expires_at: number; reason: string }>();
  const visible = await visiblePage(
    d,
    p,
    overrides.results.map((o) => o.target),
  );
  return {
    items: results.map((r) => ({
      id: r.id,
      name: r.name,
      mode: r.mode,
      created: iso(r.created_at),
      by: r.created_by,
      actions: JSON.parse(r.actions) as DeliveryAction[],
      ...(r.label ? { label: r.label } : {}),
      ...(r.value ? { value: r.value } : {}),
    })),
    exceptions: overrides.results.flatMap((r) => {
      const item = visible.get(r.target),
        target = item?.file ?? item?.folder;
      return target ? [{ rule: r.rule, target: r.target, name: target.name, by: r.by_user, expires: iso(r.expires_at), reason: r.reason }] : [];
    }),
  };
}

export async function handleDelivery(d: Drive, p: Person, a: DeliveryCommand): Promise<DeliveryReplies[keyof DeliveryReplies]> {
  if (!canRead(p) || p.guest) throw denied();
  switch (a.op) {
    case "delivery":
      return preferences(d, p, a);
    case "deliveryFlags": {
      if (
        !(await d.db
          .prepare(
            "SELECT 1 FROM files_delivery WHERE org_id=?1 AND actions<>'[]' UNION ALL SELECT 1 FROM files_data_rule WHERE org_id=?1 AND mode='block' UNION ALL SELECT 1 FROM files_device_policy WHERE org_id=?1 AND (exports<>'all' OR offline<>'all') LIMIT 1",
          )
          .bind(p.orgId)
          .first())
      )
        return {};
      const levels = new Map<string, number>();
      const live = await visiblePage(d, p, a.ids, false, levels);
      const hits = await applicable(d, p, p.orgId, [...live.keys()], false, levels);
      return Object.fromEntries([...hits].map(([id, list]) => [id, summarize(list)]));
    }
    case "protectedView":
    case "print":
      return withGuest(d, p, a.id, async (who) => {
        const file = (await visibleItem(d, who, a.id))?.file;
        if (!file || file.versionId !== a.version) throw denied();
        if (a.op === "print") {
          await enforce(d, who, file.orgId, a.id, ["print"]);
          return { ok: true as const };
        }
        // Never forward the original stream for a restricted preview. Display
        // only extracted text or an existing, re-encoded thumbnail.
        const [v, policy] = await Promise.all([
          d.db
            .prepare("SELECT object_key FROM file_version WHERE org_id=? AND file_id=? AND id=? AND scan='clean'")
            .bind(file.orgId, file.id, a.version)
            .first<{ object_key: string }>(),
          permissions(d, who, file.id, file.orgId),
        ]);
        if (!v || !policy.denied.includes("download")) throw denied();
        const data = await textOf(d, v.object_key, file.mediaType, file.bytes, 32768);
        if ((await visibleItem(d, who, a.id))?.file?.versionId !== a.version) throw denied();
        return { ...(data?.text ? { text: data.text } : {}), truncated: data?.truncated ?? false, thumbnail: !!file.thumbnail };
      });
  }
  manager(p);
  if (a.op === "dataRules") return rules(d, p);
  if (!canWrite(p)) throw denied();
  switch (a.op) {
    case "createRule": {
      if (a.value && !a.label) throw new DriveError("invalid", "Choose a label");
      const id = newId("dpr");
      const [r] = await d.db.batch([
        d.db
          .prepare(
            `INSERT INTO files_data_rule(id,org_id,name,label,value,actions,mode,created_at,created_by)
    SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9 WHERE (SELECT count(*) FROM files_data_rule WHERE org_id=?2)<25
    AND (?4 IS NULL OR EXISTS(SELECT 1 FROM files_label WHERE org_id=?2 AND id=?4 AND (?5 IS NULL OR ?5 IN (SELECT value FROM json_each(choices)))))`,
          )
          .bind(id, p.orgId, a.name, a.label ?? null, a.value ?? null, JSON.stringify(unique(a.actions)), a.mode, d.now(), p.userId),
        auditStmt(d, p.orgId, actorOf(p), "policy.created", p.orgId, { rule: id, mode: a.mode }, { when: "changes()=1", args: [] }),
      ]);
      if (!r?.meta.changes) throw new DriveError("invalid", "Check the label and keep up to 25 rules");
      return { id };
    }
    case "removeRule": {
      const [r] = await d.db.batch([
        d.db.prepare("DELETE FROM files_data_rule WHERE org_id=? AND id=?").bind(p.orgId, a.id),
        auditStmt(d, p.orgId, actorOf(p), "policy.removed", p.orgId, { rule: a.id }, { when: "changes()=1", args: [] }),
      ]);
      if (!r?.meta.changes) throw denied();
      return { ok: true };
    }
    case "exception": {
      if (!(await visibleItem(d, p, a.target))) throw denied();
      const expires = d.now() + a.hours * 3600000;
      const [r] = await d.db.batch([
        a.hours === 0
          ? d.db.prepare("DELETE FROM files_exception WHERE org_id=? AND target=? AND rule=?").bind(p.orgId, a.target, a.rule)
          : d.db
              .prepare(
                `INSERT INTO files_exception(org_id,target,rule,by_user,created_at,expires_at,reason)
     SELECT ?1,?2,?3,?4,?5,?6,?7 WHERE EXISTS(SELECT 1 FROM files_data_rule WHERE org_id=?1 AND id=?3 AND mode='block')
     AND (SELECT count(*) FROM files_exception WHERE org_id=?1 AND expires_at>?5)<100
     ON CONFLICT(rule,target) DO UPDATE SET reason=excluded.reason,by_user=excluded.by_user,created_at=excluded.created_at,expires_at=excluded.expires_at`,
              )
              .bind(p.orgId, a.target, a.rule, p.userId, d.now(), expires, a.reason),
        auditStmt(
          d,
          p.orgId,
          actorOf(p),
          a.hours === 0 ? "exception.closed" : "exception.opened",
          a.target,
          { rule: a.rule, hours: a.hours },
          { when: "changes()=1", args: [] },
        ),
      ]);
      if (!r?.meta.changes) throw new DriveError("conflict", "Check the rule, the item and active exceptions");
      return { ok: true };
    }
  }
}

/** A move, including an undo or a private handoff, must not strip an
 * inherited restriction by detaching the protected node from its parent. */
export async function checkRelocation(d: Drive, org: string, id: string, destination: string | null) {
  const rules = await applicable(d, null, org, destination ? [id, destination] : [id], true);
  const keep = destination ? (rules.get(destination) ?? []) : [];
  if (rules.get(id)?.some((h) => h.mode === "block" && h.target !== id && !keep.some((k) => k.target === h.target && k.rule === h.rule)))
    throw denied();
}
