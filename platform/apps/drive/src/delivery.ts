import type { DeliveryAction, DeliveryCommand, DeliveryPrefs, DeliveryReplies, DeliveryRule } from "@admetos/contracts";
import { applicable, denied, summarize, unique } from "./access/delivery.js";
import * as delivery from "./access/delivery.js";
import { sharingControls } from "./access/review.js";
import { visibleItem, visiblePage } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canRead, canWrite, type Person, type Principal } from "./core/identity.js";
import { auditStmt, iso } from "./core/journal.js";
import { withGuest } from "./guest.js";
import { textOf } from "./storage/text.js";
import { newId } from "./util.js";

export { checkRelocation } from "./access/delivery.js";

// Keep the historical signatures for callers outside this module tree.
// Inside Files, access/delivery requires an explicit audience.
function audience(p: Principal | null, visitor: boolean) {
  return !p || visitor ? delivery.forRecipient(p) : p;
}

export function permissions(d: Drive, p: Principal, id: string, org = p.orgId, visitor = false) {
  return visitor ? delivery.recipientPermissions(d, org, id) : delivery.permissions(d, p, id, org);
}

export function restricted(d: Drive, p: Principal | null, org: string, ids: string[], actions: DeliveryAction[], visitor = false) {
  return delivery.restricted(d, audience(p, visitor), org, ids, actions);
}

export function enforce(d: Drive, p: Principal | null, org: string, id: string, actions: DeliveryAction[], visitor = false) {
  return delivery.enforce(d, audience(p, visitor), org, id, actions);
}

export function enforceTree(d: Drive, p: Principal, org: string, ids: string[], actions: DeliveryAction[], visitor = false) {
  return delivery.enforceTree(d, audience(p, visitor), org, ids, actions);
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
      const hits = await applicable(d, p, p.orgId, [...live.keys()], levels);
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
