import {
  MAX_DIRECTORY_AGE_MS, PrincipalDecision, PrincipalQuery, argumentsHash, formatUrn,
  stableHash, type GrantRevision,
} from "@admetos/contracts";
import type { AccessRequest, Principal } from "./app.js";
import { freezeJson } from "./definition.js";
import { homeName, homeOf } from "./geometry.js";
import type { AtomicStore, StoreReader } from "./storage.js";
import { boundedInteger } from "./transport.js";

type Actor = Pick<Principal, "kind" | "id">;
export function principalSubject(appId: string, actor: Actor) {
  return formatUrn(appId, "principal", stableHash(JSON.stringify([actor.kind, actor.id])));
}

/** Use a separate private directory namespace. At the owner always look up the exact org, kind and id. */
export function principalHome(appId: string, orgId: string, actor: Actor) {
  return homeName(homeOf(orgId, principalSubject(appId, actor)));
}

export type Footing = Omit<PrincipalQuery, "nonce" | "queryVersion" | "appId">;
export function footing(principal: Principal): Footing {
  const { id, org, issuedAt, expiresAt, keyId, membershipVersion, teams } = principal;
  return {
    orgId: org.id, issuedAt, expiresAt, keyId,
    actor: principal.kind === "agent" ? { kind: "agent", id }
      : { kind: "person", id, membershipVersion, teams: teams ?? [], role: principal.role },
  };
}

export interface DirectoryOptions {
  /** Installation and record policy at this owner. */
  store: AtomicStore;
  /** The maximum tolerable gap including the round trip, 1–5000 ms. No cross-request caching. */
  maxAgeMs: number;
  /** Authenticated private transport to the expected principal owner. A missing answer closes access. */
  check(home: string, query: PrincipalQuery, signal: AbortSignal): Promise<PrincipalDecision | null>;
  /** Evaluate the local product and record rules again in the write transaction. */
  permit(tx: StoreReader, request: AccessRequest): boolean;
}

type DirectoryEntry = { grant: GrantRevision; copy?: { expiresAt: number } };

/** Called only by an authenticated private binding on the independently resolved directory owner. */
export function principalReader(appId: string, enrolled: (tx: StoreReader, q: Footing) => DirectoryEntry | null) {
  return async function checkPrincipal(
    store: AtomicStore, boundName: string, input: PrincipalQuery, signal: AbortSignal,
  ): Promise<PrincipalDecision | null> {
    const parsed = PrincipalQuery.safeParse(input);
    if (!parsed.success || signal.aborted) return null;
    const q = parsed.data;
    if (q.appId !== appId || principalHome(appId, q.orgId, q.actor) !== boundName) return null;
    const queryHash = await argumentsHash(q);
    return store.transaction((tx) => {
      const live = enrolled(tx, q);
      if (!live || signal.aborted) return null;
      const checkedAt = Date.now();
      const validUntil = Math.min(checkedAt + MAX_DIRECTORY_AGE_MS, q.expiresAt * 1000,
        live.copy?.expiresAt ?? Number.MAX_SAFE_INTEGER);
      if (validUntil <= checkedAt) return null;
      return freezeJson(PrincipalDecision.parse({
        decisionVersion: 1, queryHash, checkedAt, validUntil, grant: live.grant,
      }));
    });
  };
}

type Local = (tx: StoreReader, request: AccessRequest) => GrantRevision | null;
interface Observation {
  request: AccessRequest;
  start: number;
  decision?: PrincipalDecision;
}

function matches(live: GrantRevision | null, grant: GrantRevision): live is GrantRevision {
  return !!live && live.installationId === grant.installationId && live.revision === grant.revision;
}

/** A transient observation belongs to one verified request, including its exact action and cancellation lifetime. */
export function requestDirectory(appId: string, local: Local, options: DirectoryOptions) {
  const { store, check, permit } = options;
  const maxAge = boundedInteger(options.maxAgeMs, MAX_DIRECTORY_AGE_MS);
  if (typeof permit !== "function" || typeof check !== "function") throw new TypeError("Expected a private directory and local permit");
  const active = new WeakMap<AbortSignal, Observation>();

  function current(tx: StoreReader, request: AccessRequest): GrantRevision | null {
    const { signal } = request;
    const found = active.get(signal);
    if (!found?.decision || found.request.principal !== request.principal ||
        found.request.action !== request.action || signal.aborted) return null;
    const live = local(tx, request);
    if (!matches(live, found.decision.grant) || permit(tx, request) !== true) return null;
    const now = Date.now();
    if (signal.aborted || active.get(signal) !== found || now < found.start || now < found.decision.checkedAt ||
        now >= found.start + maxAge || now >= found.decision.validUntil) return null;
    return live;
  }

  async function authorize(request: AccessRequest): Promise<GrantRevision | null> {
    const { signal, principal } = request;
    const seen: Observation = { request, start: Date.now() };
    if (signal.aborted) return null;
    // A fresh check replaces earlier evidence even if the new lookup fails.
    if (!active.has(signal)) signal.addEventListener("abort", () => active.delete(signal), { once: true });
    active.set(signal, seen);
    const grant = store.transaction((tx) => local(tx, request));
    if (!grant) return null;
    const query = freezeJson(PrincipalQuery.parse({ queryVersion: 1, nonce: crypto.randomUUID(), appId, ...footing(principal) }));
    const hash = await argumentsHash(query);
    if (signal.aborted || active.get(signal) !== seen) return null;
    const home = principalHome(appId, query.orgId, query.actor);
    const answer = PrincipalDecision.safeParse(await check(home, query, signal));
    if (signal.aborted || active.get(signal) !== seen || !answer.success || answer.data.queryHash !== hash ||
        !matches(grant, answer.data.grant)) return null;
    seen.decision = answer.data;
    let allowed: GrantRevision | null = null;
    try {
      allowed = store.transaction((tx) => current(tx, request));
      return allowed;
    } finally {
      if (!allowed) seen.decision = undefined;
    }
  }

  return { authorize, current };
}
