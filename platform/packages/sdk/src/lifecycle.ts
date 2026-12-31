import { Installation, Membership, installationActive } from "./local-rows.js";
import * as z from "zod";
import {
  ACCOUNTS_EVENT_TYPES as types, AgentId, AgentRevokedData, GrantRevision, InstallationRemovedData, InstallationSnapshot,
  MemberRemovedData, MemberRole, MemberRoleChangedData, MemberTeamsChangedData, MembershipVersion,
  OrganizationDeletedData, PersonErasedData, Scope, SigningKeyRetiredData, TeamIds, accountsUrn, canonicalJson,
  membershipChangeApplies, type EventEnvelope,
} from "@admetos/contracts";
import { footing, principalReader, requestDirectory, type DirectoryOptions, type Footing } from "./directory.js";
import { erasePage, erasures } from "./erasure.js";
import type { AccessRequest } from "./app.js";
import type { Application } from "./definition.js";
import { storeKey, type StoreReader, type Transaction } from "./storage.js";

const Id = z.string().min(1).max(128);
export { InstallationSnapshot };
export { MAX_DIRECTORY_AGE_MS, PrincipalDecision, PrincipalQuery } from "@admetos/contracts";
export { principalHome, type DirectoryOptions } from "./directory.js";
export { PrincipalBatch, PrincipalBatchResult, MAX_PRINCIPAL_BATCH } from "@admetos/contracts";
export { bindPrincipalBatch, batchPrincipalChecks, type PrincipalBatchOptions, type PrincipalBatcher } from "./directory-batches.js";
export type InstallationState = z.infer<typeof Installation>;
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
  /** From current trusted Accounts state. Once supplied, keep it on every subsequent refresh. */
  accountsGeneration?: number;
  /** Effective scopes already granted at installation, never a caller's request. */
  scopes: readonly Scope[];
  /** Zero only for the first local installation. */
  expectedRevision: number;
}

export const ACCESS_EVENTS = [
  types.organizationDeleted, types.installationRemoved, types.agentRevoked,
  types.personErased, types.memberRemoved, types.memberRoleChanged, types.memberTeamsChanged, types.signingKeyRetired,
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
    return installationActive(state(tx, orgId));
  }

  function grant(tx: StoreReader, orgId: string, scope?: Scope): GrantRevision | null {
    const bound = active(tx, orgId);
    return bound && (!scope || bound.scopes.includes(scope)) ? bound.grant : null;
  }

  /** A current generation-aware Events grant from the trusted local directory. */
  function webhookAuthority(tx: StoreReader, orgId: string) {
    const row = active(tx, orgId);
    if (!row?.accountsGeneration || !row.scopes.includes("events:subscribe")) return null;
    return { grant: row.grant, installation: { id: row.accountsId, generation: row.accountsGeneration } };
  }

  function install(tx: Transaction, input: InstallationInput): GrantRevision {
    const { orgId, accountsId, scopes, expectedRevision } = input;
    const previous = state(tx, orgId);
    if (previous?.copy) throw new Error("An owner copy cannot issue installation grants");
    if (previous?.status === "deleted" || (previous?.grant.revision ?? 0) !== expectedRevision) {
      throw new Error("Installation closed or revision changed");
    }
    if (!scopes.length || scopes.some((s) => !app.manifest.auth.scopes.includes(s))) {
      throw new TypeError("Expected granted scopes from this manifest");
    }
    // A refresh can narrow or broaden a live grant. A re-install always gets a new lifetime.
    const accountsGeneration = input.accountsGeneration;
    const sameRow = previous?.accountsId === accountsId;
    if (previous?.accountsGeneration !== undefined && (accountsGeneration === undefined ||
        sameRow && (accountsGeneration < previous.accountsGeneration ||
          previous.status === "removed" && accountsGeneration === previous.accountsGeneration))) {
      throw new Error("Installation generation missing or retired");
    }
    const renew = previous?.status === "active" && sameRow && previous.accountsGeneration === accountsGeneration;
    const entry = Installation.parse({
      accountsId, ...(accountsGeneration !== undefined && { accountsGeneration }), status: "active", scopes: [...new Set(scopes)], validFrom: previous ? newTokenRequired() : 0,
      grant: { installationId: renew ? previous.grant.installationId : crypto.randomUUID(), revision: expectedRevision + 1 },
    });
    tx.put(installationKey(orgId), JSON.stringify(entry));
    return entry.grant;
  }

  /** Only the authoritative local directory can issue an observation. Copies cannot extend their lease. */
  function snapshot(tx: StoreReader, orgId: string, ttlMs: number): InstallationSnapshot | null {
    const entry = state(tx, orgId);
    if (!entry || entry.copy) return null;
    const observedAt = Date.now();
    return InstallationSnapshot.parse({
      snapshotVersion: 1, appId: id, orgId, observedAt, expiresAt: observedAt + ttlMs, installation: entry,
    });
  }

  /**
   * Accept only from an authenticated private directory after its own freshness check.
   * An installation observation is not signed, grants no membership, and must never
   * come from a caller or become a bearer credential. Keep enrollment separate.
   */
  function applySnapshot(tx: Transaction, orgId: string, observation: InstallationSnapshot): boolean {
    const parsed = InstallationSnapshot.safeParse(observation);
    if (!parsed.success || parsed.data.appId !== id || parsed.data.orgId !== orgId) return false;
    const { observedAt, expiresAt, installation: incoming } = parsed.data;
    const now = Date.now();
    if (observedAt > now || now >= expiresAt || incoming.scopes.some((s) => !app.manifest.auth.scopes.includes(s))) return false;
    const current = state(tx, orgId);
    if (current) {
      const { copy, ...old } = current;
      if (!copy || observedAt < copy.observedAt || incoming.grant.revision < old.grant.revision) return false;
      if (old.status === "deleted" && incoming.status !== "deleted") return false;
      const sameRow = old.accountsId === incoming.accountsId;
      if (old.accountsGeneration !== undefined && (incoming.accountsGeneration === undefined ||
          sameRow && (incoming.accountsGeneration < old.accountsGeneration ||
            old.status === "removed" && incoming.status === "active" && incoming.accountsGeneration === old.accountsGeneration))) return false;
      if (incoming.status === "active" && (!sameRow || old.accountsGeneration !== incoming.accountsGeneration) &&
          old.grant.installationId === incoming.grant.installationId) return false;
      if (old.status !== "active" && incoming.status === "active" && old.grant.installationId === incoming.grant.installationId) return false;
      if (incoming.grant.revision === old.grant.revision &&
          (canonicalJson(incoming) !== canonicalJson(old) || expiresAt < copy.expiresAt)) return false;
    }
    tx.put(installationKey(orgId), JSON.stringify(Installation.parse({ ...incoming, copy: { observedAt, expiresAt } })));
    return true;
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

  // Owners using the directory can lack a local enrollment. Any local denial
  // still wins. Directory owners and the default local path require enrollment.
  function eligible(tx: StoreReader, facts: Footing, requireEnrollment: boolean): InstallationState | null {
    const { actor, orgId: org, keyId, issuedAt, expiresAt } = facts;
    const entry = active(tx, org);
    const now = Date.now();
    if (!entry || issuedAt < entry.validFrom || issuedAt > Math.floor(now / 1000) + 30 || issuedAt >= expiresAt ||
        expiresAt * 1000 <= now || (keyId && tx.get(retired(keyId)))) return null;
    if (actor.kind === "agent") {
      const mark = tx.get(agentKey(org, actor.id));
      return app.manifest.auth.agents && (mark === entry.grant.installationId || (!requireEnrollment && mark === undefined)) ? entry : null;
    }
    const held = stored(tx, org, actor.id);
    if (!held) return requireEnrollment ? null : entry;
    if (held.installationId !== entry.grant.installationId || held.erased || held.role !== actor.role ||
        held.membershipVersion !== actor.membershipVersion || !sameTeams(held.teams, actor.teams) || issuedAt < held.validFrom) return null;
    return entry;
  }

  function access(tx: StoreReader, request: AccessRequest, requireEnrollment: boolean): GrantRevision | null {
    const { principal, action } = request;
    if (request.appId !== id || request.signal.aborted) return null;
    const entry = eligible(tx, footing(principal), requireEnrollment);
    if (!entry) return null;
    if (action) {
      const tool = Object.hasOwn(app.tools, action.tool) ? app.tools[action.tool] : undefined;
      if (!tool || action.app !== id || tool.policy.effect !== action.effect ||
          (principal.kind === "agent" && !tool.agents) ||
          !tool.scopes.every((s) => entry.scopes.includes(s) && principal.scopes.includes(s))) return null;
    }
    return entry.grant;
  }

  function authorize(tx: StoreReader, request: AccessRequest): GrantRevision | null {
    return access(tx, request, true);
  }

  const checkPrincipal = principalReader(id, (tx, query) => eligible(tx, query, true));

  /** Opt in only where a bounded gap between the roster check and the record commit is acceptable. */
  function directory(options: DirectoryOptions) {
    return requestDirectory(id, (tx, request) => access(tx, request, false), options);
  }

  /** Apply only after authenticating the publisher. Reconcile omitted events separately. */
  function apply(tx: Transaction, e: EventEnvelope): { kind: "person_erased"; orgId: string; userId: string } | undefined {
    if (e.source !== "adm://accounts" || e.actortype !== "system" || e.actorid !== "accounts") return;
    const org = e.orgid;
    const entry = state(tx, org);
    if (entry?.status !== "active") return;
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
        // Older stamped removals cannot end a later lifetime. An unstamped
        // notice remains conservative during a mixed deployment.
        if (entry.accountsGeneration !== undefined && d.generation !== undefined) {
          if (d.generation < entry.accountsGeneration) return;
          entry.accountsGeneration = d.generation;
        }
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
    tx.put(memberKey(org, d.userId), JSON.stringify(row), erased ? { queue: erasures(id), at: 0 } : undefined);
    if (erased) return { kind: "person_erased", orgId: org, userId: d.userId };
  }

  /**
   * Run on a durable schedule at each owner, including after restart. One
   * erased account per transaction, bounded by limit. Keep the deny marker.
   * The product must handle its own data and backups separately.
   */
  function eraseReceipts(tx: Transaction, limit = 100) {
    return erasePage(tx, id, limit, (org, person) => stored(tx, org, person)?.erased === true);
  }

  return { state, grant, webhookAuthority, install, snapshot, applySnapshot, enroll, member, admitAgent, authorize, apply, eraseReceipts, checkPrincipal, directory };
}
