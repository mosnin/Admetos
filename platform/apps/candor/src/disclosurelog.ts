import type { MemberRole, Principal } from "./auth.js";
import { fail, ok, type Outcome } from "./errors.js";
import { exportLog, MAX_EXPORT, verifyLog, type LogExport, type VerifyReport } from "./log.js";
import { actorOf } from "./trustpage.js";

/**
 * The disclosure log as the workspace reads it (ADR 0078 decision 6): verify a
 * range of the chain against its anchors, and export the whole chain a page at
 * a time. The same functions answer `/v1/log/*`, the member pages at
 * `/app/log` and the `disclosure_log_verify` tool, so their rules cannot drift.
 *
 * Verifying reads hashes and signatures and discloses nothing: any member, or
 * an agent under the workspace's policy, may. Exporting hands over every
 * entry (ids and pseudonyms, never an address), so it is an owner's or
 * admin's, as a person, and each page is itself logged before it is returned.
 */
const ADMINS: readonly MemberRole[] = ["owner", "admin"];
/** Entry numbers as the routes and the tool take them: absent, or a whole number. NaN marks one that was not. */
type Bound = number | undefined;

const bad = (v: Bound) => v !== undefined && (!Number.isSafeInteger(v) || v < 0);

export function createDisclosureLog(deps: { db: D1Database; anchorKeys: ReadonlyMap<string, CryptoKey>; now: () => number }) {
  const { db } = deps;
  return {
    async verify(caller: Principal, range: { from?: Bound; to?: Bound }): Promise<Outcome<VerifyReport>> {
      if (caller.kind === "app") return fail("person_required", "the log is verified by the workspace's people and agents");
      if (bad(range.from) || bad(range.to)) return fail("invalid_request", "from and to are entry numbers");
      return ok(await verifyLog(db, caller.org, { ...(range.from !== undefined ? { from: range.from } : {}), ...(range.to !== undefined ? { to: range.to } : {}) }, deps.anchorKeys));
    },

    async export(caller: Principal, range: { from?: Bound; limit?: Bound }, receiptId?: string): Promise<Outcome<LogExport>> {
      if (caller.kind !== "person") return fail("person_required", "a person exports the disclosure log");
      if (!caller.role || !ADMINS.includes(caller.role)) return fail("forbidden", "an owner or admin exports the disclosure log");
      if (bad(range.from)) return fail("invalid_request", "from: an entry number");
      if (bad(range.limit) || (range.limit !== undefined && (range.limit < 1 || range.limit > MAX_EXPORT))) return fail("invalid_request", `limit: 1 to ${MAX_EXPORT}`);
      return ok(await exportLog(db, caller.org, actorOf(caller), { ...(range.from !== undefined ? { from: range.from } : {}), ...(range.limit !== undefined ? { limit: range.limit } : {}) }, deps.now(), receiptId));
    },
  };
}

export type DisclosureLog = ReturnType<typeof createDisclosureLog>;
