import type { ApprovalObligation } from "./policy.js";

// Veto rights form a chain for voters without a team restriction.
// Anyone includes people even if the rule mentions only agents.
const admins = 1, people = 2, anyone = 3;
function eligible(o: ApprovalObligation) {
  if (o.role === "admin") return admins;
  return o.team || !o.approvers.includes("agent") ? people : anyone;
}

function group() {
  return { people: 0, admins: 0, veto: 0 };
}

/** For already validated obligations on one call and the same requester
 * exclusions, can every vote history satisfying offered also satisfy
 * required? An empty requirement imposes no additional conditions.
 *
 * Counts combine by maximum. A single person can serve all applicable
 * teams, and a denial from any eligible voter remains a veto. This
 * compares rules, never real votes, attainability or live membership. */
export function mcpApprovalImplies(offered: readonly ApprovalObligation[], required: readonly ApprovalObligation[]): boolean {
  if (offered.length > 10 || required.length > 10) return false;
  if (!required.length) return true;
  const hash = required[0]!.argumentsHash;
  const all = group();
  const teams = new Map<string, ReturnType<typeof group>>();
  let total = 0, distinct = 0;
  for (const o of offered) {
    if (o.argumentsHash !== hash || !o.excludeRequester) return false;
    const who = eligible(o);
    total = Math.max(total, o.count);
    if (who !== anyone || o.distinctRoles) distinct = Math.max(distinct, o.count);
    if (who !== anyone) all.people = Math.max(all.people, o.count);
    if (who === admins) all.admins = Math.max(all.admins, o.count);
    if (o.team) {
      const target = teams.get(o.team) ?? group();
      target.people = Math.max(target.people, o.count);
      if (who === admins) target.admins = Math.max(target.admins, o.count);
      target.veto = Math.max(target.veto, who);
      teams.set(o.team, target);
    } else {
      all.veto = Math.max(all.veto, who);
    }
  }
  // At least P people. If a larger raw count is required, one more
  // person or at least one agent role must appear. All other agents may
  // share that role unless a rule explicitly requires more.
  distinct = Math.max(distinct, all.people + Number(total > all.people));
  for (const o of required) {
    if (o.argumentsHash !== hash || !o.excludeRequester) return false;
    const who = eligible(o);
    const g = o.team ? teams.get(o.team) : all;
    if (!g || Math.max(all.veto, g.veto) < who) return false;
    const count = who === admins ? g.admins : who === people ? g.people : o.distinctRoles ? distinct : total;
    if (count < o.count) return false;
  }
  return true;
}
