import type { DeliveryAction, DeliveryFlags } from "@admetos/contracts";
import { deliveryLevel } from "./authority.js";
import { blockedItems, forRecipient, matchRules, summarize, type Recipient, type Subject } from "./rules.js";
import { DriveError, type Drive } from "../core/context.js";
import type { Principal } from "../core/identity.js";

export { forRecipient, summarize, unique } from "./rules.js";

type Audience = Principal | Recipient;

export const denied = () => new DriveError("forbidden", "A file manager or workspace policy restricts this action. Contact the manager.");

/** A same-workspace member can use their own approved session and current
 * role. Every other audience is evaluated with recipient restrictions. */
function subjectFor(d: Drive, audience: Audience, org: string, levels = new Map<string, number>()): Subject {
  if (audience.kind === "recipient") return audience;
  if (audience.kind !== "person" || audience.guest || audience.orgId !== org) return forRecipient(audience);
  return {
    kind: "member",
    person: audience,
    async levelFor(item) {
      const known = levels.get(item);
      if (known !== undefined) return known;
      const live = await deliveryLevel(d, audience, item);
      levels.set(item, live);
      return live;
    },
  };
}

export function applicable(d: Drive, p: Principal, org: string, ids: string[], levels: Map<string, number>) {
  return matchRules(d, subjectFor(d, p, org, levels), org, ids);
}

export async function permissions(d: Drive, p: Principal, id: string, org = p.orgId): Promise<DeliveryFlags> {
  return summarize((await matchRules(d, subjectFor(d, p, org), org, [id])).get(id) ?? []);
}

export async function recipientPermissions(d: Drive, org: string, id: string): Promise<DeliveryFlags> {
  return summarize((await matchRules(d, forRecipient(null), org, [id])).get(id) ?? []);
}

/** Establish item access first. Use forRecipient(issuer) for apps, bearer
 * credentials, transfers of access and any new audience. */
export function restricted(d: Drive, audience: Audience, org: string, ids: string[], actions: DeliveryAction[]) {
  return blockedItems(d, subjectFor(d, audience, org), org, ids, actions);
}

export async function enforce(d: Drive, audience: Audience, org: string, id: string, actions: DeliveryAction[]) {
  if ((await restricted(d, audience, org, [id], actions)).size) throw denied();
}

export async function enforceTree(d: Drive, audience: Audience, org: string, ids: string[], actions: DeliveryAction[]) {
  for (let i = 0; i < ids.length; i += 100) {
    if ((await restricted(d, audience, org, ids.slice(i, i + 100), actions)).size) throw denied();
  }
}

/** A move, including an undo or a private handoff, must not strip an
 * inherited restriction by detaching the protected node from its parent. */
export async function checkRelocation(d: Drive, org: string, id: string, destination: string | null) {
  const rules = await matchRules(d, forRecipient(null), org, destination ? [id, destination] : [id]);
  const keep = destination ? (rules.get(destination) ?? []) : [];
  if (rules.get(id)?.some((h) => h.mode === "block" && h.target !== id && !keep.some((k) => k.target === h.target && k.rule === h.rule)))
    throw denied();
}
