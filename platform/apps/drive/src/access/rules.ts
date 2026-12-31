import type { DeliveryAction, DeliveryFlags } from "@admetos/contracts";
import { CONTRIBUTE, MANAGER } from "./roles.js";
import type { Drive } from "../core/context.js";
import { actorOf, type Actor, type Person, type Principal } from "../core/identity.js";
import { auditStmt, iso } from "../core/journal.js";

/** An issuer supplies audit attribution only. A recipient has no session,
 * membership or role resolver, even when the issuer owns the file. */
export type Recipient = { kind: "recipient"; actor: Actor };

export function forRecipient(issuer: Principal | null): Recipient {
  return { kind: "recipient", actor: issuer ? actorOf(issuer) : { type: "link", id: "anonymous" } };
}

// The member resolver is supplied only by access/delivery. This module
// never imports authority. A recipient check can run before role discovery.
export type Subject = Recipient | { kind: "member"; person: Person; levelFor: (item: string) => Promise<number> };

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

export async function matchRules(d: Drive, subject: Subject, org: string, ids: string[]) {
  const result = new Map<string, RuleHit[]>();
  if (!ids.length) return result;
  const member = subject.kind === "member" && !subject.person.guest && subject.person.orgId === org ? subject : null;
  const session = member?.person;
  const rows = await d.db
    .prepare(matchSql)
    .bind(org, JSON.stringify(ids), d.now(), session?.filesSession ?? "", session?.userId ?? "")
    .all<Hit>();
  for (const row of rows.results) {
    if (member && row.scope !== "all") {
      const level = await member.levelFor(row.item);
      if (level >= (row.scope === "readers" ? CONTRIBUTE : MANAGER)) continue;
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

/** Check the actual delivery action and emit policy audit records. A UI
 * query for flags uses matchRules alone and cannot create a denial event. */
export async function blockedItems(d: Drive, subject: Subject, org: string, ids: string[], actions: DeliveryAction[]) {
  const actor = subject.kind === "recipient" ? subject.actor : actorOf(subject.person);
  const denied = new Set<string>();
  const events: D1PreparedStatement[] = [];
  const hits = await matchRules(d, subject, org, ids);
  for (const [id, rules] of hits) {
    for (const hit of rules) {
      const action = actions.find((a) => hit.mask.includes(a));
      if (!action) continue;
      if (hit.mode === "block") denied.add(id);
      if (hit.rule)
        events.push(
          auditStmt(d, org, actor, hit.mode === "block" ? "policy.denied" : "policy.observed", id, {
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
