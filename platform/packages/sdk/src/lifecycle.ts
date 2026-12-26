import { z } from "zod";
import {
  ACCOUNTS_EVENT_TYPES as types, AgentId, AgentRevokedData, GrantRevision, InstallationRemovedData,
  MemberRemovedData, MemberRole, MemberRoleChangedData, MemberTeamsChangedData, MembershipVersion,
  OrganizationDeletedData, PersonErasedData, Scope, SigningKeyRetiredData, TeamIds, accountsUrn,
  membershipChangeApplies, type EventEnvelope,
} from "@admetos/contracts";
import type { AccessRequest } from "./app.js";
import type { Application } from "./definition.js";
import { storeKey, type StoreReader, type Transaction } from "./storage.js";

const Id = z.string().min(1).max(128);
const Installation = z.strictObject({
  accountsId: Id, grant: GrantRevision, scopes: z.array(Scope), status: z.enum(["active", "removed", "deleted"]),
  validFrom: z.number().int().nonnegative(),
});
export type InstallationState = z.infer<typeof Installation>;
const Membership = z.strictObject({
  installationId: z.string(), role: MemberRole.nullable(), teams: TeamIds,
  membershipVersion: MembershipVersion.optional(), erased: z.boolean(), validFrom: z.number().int().nonnegative(),
});
type Membership = z.infer<typeof Membership>;

export interface Enrollment {
  orgId: string;
  userId: string;
  role: MemberRole;
  teams?: string[];
  membershipVersion?: number;
}

export interface InstallationInput {
  orgId: string;
  /** Authoritative Accounts row id. Accounts can reuse it on reinstall. */
  accountsId: string;
  /** Effective scopes already granted at installation, never a caller's request. */
  scopes: readonly Scope[];
  /** Zero only for the first local installation. */
  expectedRevision: number;
}

export const ACCESS_EVENTS = [
  types.organizationDeleted, types.installationRemoved, types.agentRevoked,
  types.memberRemoved, types.memberRoleChanged, types.memberTeamsChanged, types.signingKeyRetired,
] as const;

const sameTeams = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const newTokenRequired = () => Math.floor(Date.now() / 1000) + 1;

/**
 * An owner-local projection of an app's grants. Installation, enrollment and agent admission
 * are privileged commands after checking an authoritative source. A notification can change
 * or end existing access, never create it. Apply verified events on every affected owner.
 */
export function lifecycle(app: Application) {
  const id = app.manifest.id;
  const installationKey = (org: string) => storeKey("installation", id, Id.parse(org));
  const memberKey = (org: string, user: string) => storeKey("member", id, Id.parse(org), Id.parse(user));
  const agentKey = (org: string, agent: string) => storeKey("agent", id, Id.parse(org), Id.parse(agent));
  const retired = (kid: string) => storeKey("retired", id, kid);

  function state(tx: StoreReader, orgId: string): InstallationState | null {
    const raw = tx.get(installationKey(orgId));
    return raw === undefined ? null : Installation.parse(JSON.parse(raw));
  }

  function active(tx: StoreReader, orgId: string): InstallationState | null {
    const value = state(tx, orgId);
    return value?.status === "active" ? value : null;
  }

  function grant(tx: StoreReader, orgId: string, scope?: Scope): GrantRevision | null {
    const bound = active(tx, orgId);
    return bound && (!scope || bound.scopes.includes(scope)) ? bound.grant : null;
  }

  function install(tx: Transaction, input: InstallationInput): GrantRevision {
    const { orgId, accountsId, scopes, expectedRevision } = input;
    const previous = state(tx, orgId);
    if (previous?.status === "deleted" || (previous?.grant.revision ?? 0) !== expectedRevision) {
      throw new Error("Installation closed or revision changed");
    }
    if (!scopes.length || scopes.some((s) => !app.manifest.auth.scopes.includes(s))) {
      throw new TypeError("Expected granted scopes from this manifest");
    }
    // A refresh can narrow or broaden a live grant. A re-install always gets a new lifetime.
    const renew = previous?.status === "active" && previous.accountsId === accountsId;
    const entry = Installation.parse({
      accountsId, status: "active", scopes: [...new Set(scopes)], validFrom: previous ? newTokenRequired() : 0,
      grant: { installationId: renew ? previous.grant.installationId : crypto.randomUUID(), revision: expectedRevision + 1 },
    });
    tx.put(installationKey(orgId), JSON.stringify(entry));
    return entry.grant;
  }

  function stored(tx: StoreReader, orgId: string, userId: string): Membership | null {
    const raw = tx.get(memberKey(orgId, userId));
    return raw === undefined ? null : Membership.parse(JSON.parse(raw));
  }

  function member(tx: StoreReader, orgId: string, userId: string) {
    const held = stored(tx, orgId, userId);
    if (!held?.role || held.installationId !== active(tx, orgId)?.grant.installationId) return null;
    return { role: held.role, teams: held.teams, membershipVersion: held.membershipVersion };
  }

  function enroll(tx: Transaction, input: Enrollment): boolean {
    const { orgId, userId, role, teams = [], membershipVersion } = input;
    const installed = grant(tx, orgId);
    const previous = stored(tx, orgId, userId);
    if (!installed || previous?.erased || !membershipChangeApplies(previous?.membershipVersion, membershipVersion)) return false;
    const same = previous?.installationId === installed.installationId;
    if (same && previous && membershipVersion === previous.membershipVersion) {
      // Conflicting evidence is never a fresh sign-in. Re-joining needs a newer version.
      return previous.role === role && sameTeams(previous.teams, teams);
    }
    const row = Membership.parse({ installationId: installed.installationId, role, teams, membershipVersion,
      erased: false, validFrom: previous && !membershipVersion ? newTokenRequired() : 0 });
    tx.put(memberKey(orgId, userId), JSON.stringify(row));
    return true;
  }

  function admitAgent(tx: Transaction, orgId: string, agentId: string): boolean {
    const installed = grant(tx, orgId);
    const key = agentKey(orgId, AgentId.parse(agentId));
    if (!installed || !app.manifest.auth.agents || tx.get(key) === "revoked") return false;
    tx.put(key, installed.installationId);
    return true;
  }

  function authorize(tx: StoreReader, request: AccessRequest): GrantRevision | null {
    const { principal, action } = request;
    const org = principal.org.id;
    const entry = active(tx, org);
    if (!entry || request.appId !== id || request.signal.aborted || principal.issuedAt < entry.validFrom ||
        principal.expiresAt * 1000 <= Date.now() || (principal.keyId && tx.get(retired(principal.keyId)))) return null;
    if (action) {
      const tool = Object.hasOwn(app.tools, action.tool) ? app.tools[action.tool] : undefined;
      if (!tool || action.app !== id || tool.policy.effect !== action.effect ||
          (principal.kind === "agent" && !tool.agents) ||
          !tool.scopes.every((s) => entry.scopes.includes(s) && principal.scopes.includes(s))) return null;
    }
    if (principal.kind === "agent") {
      return tx.get(agentKey(org, principal.id)) === entry.grant.installationId ? entry.grant : null;
    }
    const held = stored(tx, org, principal.id);
    if (!held || held.installationId !== entry.grant.installationId || held.erased || held.role !== principal.role ||
        held.membershipVersion !== principal.membershipVersion || !sameTeams(held.teams, principal.teams ?? []) ||
        principal.issuedAt < held.validFrom) return null;
    return entry.grant;
  }

  /** Apply only after authenticating the publisher. Reconcile omitted events separately. */
  function apply(tx: Transaction, e: EventEnvelope): void {
    if (e.source !== "adm://accounts" || e.actortype !== "system" || e.actorid !== "accounts") return;
    const org = e.orgid;
    const entry = active(tx, org);
    if (!entry) return;
    const lifetime = entry.grant.installationId;
    if (e.type === types.signingKeyRetired) {
      const d = SigningKeyRetiredData.parse(e.data);
      if (e.subject === accountsUrn("signing_key", d.kid)) tx.put(retired(d.kid), "retired");
      return;
    }
    if (e.type === types.organizationDeleted || e.type === types.installationRemoved) {
      if (e.type === types.organizationDeleted) {
        const d = OrganizationDeletedData.parse(e.data);
        if (d.org !== org || e.subject !== accountsUrn("organization", org)) return;
        entry.status = "deleted";
      } else {
        const d = InstallationRemovedData.parse(e.data);
        if (d.org !== org || d.appId !== id || d.installationId !== entry.accountsId ||
            e.subject !== accountsUrn("installation", d.installationId)) return;
        entry.status = "removed";
      }
      entry.grant.revision++;
      tx.put(installationKey(org), JSON.stringify(Installation.parse(entry)));
      return;
    }
    if (e.type === types.agentRevoked) {
      const d = AgentRevokedData.parse(e.data);
      if (d.org === org && e.subject === accountsUrn("agent", d.agentId)) tx.put(agentKey(org, d.agentId), "revoked");
      return;
    }
    const removed = e.type === types.memberRemoved, erased = e.type === types.personErased;
    const d = removed ? MemberRemovedData.parse(e.data) : erased ? PersonErasedData.parse(e.data)
      : e.type === types.memberRoleChanged ? MemberRoleChangedData.parse(e.data)
      : e.type === types.memberTeamsChanged ? MemberTeamsChangedData.parse(e.data) : null;
    if (!d || d.org !== org || e.subject !== accountsUrn("person", d.userId)) return;
    const old = stored(tx, org, d.userId);
    if (old?.erased || (!erased && !membershipChangeApplies(old?.membershipVersion, d.membershipVersion))) return;
    const present = old?.installationId === lifetime && old.role !== null;
    if (!present && !removed && !erased) return;
    const role = removed || erased || !("role" in d) ? null : d.role;
    const teams = role && "teams" in d ? TeamIds.parse(d.teams ?? []) : [];
    const conflict = old && old.membershipVersion !== undefined && old.membershipVersion === d.membershipVersion &&
      (old.role !== role || !sameTeams(old.teams, teams));
    const row = Membership.parse({
      installationId: lifetime, role: conflict ? null : role, teams: conflict ? [] : teams,
      membershipVersion: d.membershipVersion ?? old?.membershipVersion, erased,
      validFrom: d.membershipVersion ? 0 : newTokenRequired(),
    });
    tx.put(memberKey(org, d.userId), JSON.stringify(row));
  }

  return { state, grant, install, enroll, member, admitAgent, authorize, apply };
}
