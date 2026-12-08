import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { MemberRemovedData, MemberRoleChangedData, OrgClaim, PersonErasedData, membershipChangeApplies } from "../src/index.js";

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const opts = { seed: Number(env.FC_SEED ?? 20261208), numRuns: Number(env.FC_RUNS ?? 300) };

describe("membership versions", () => {
  it("are optional on the lifecycle events and the org claim, and a whole number from 1", () => {
    const base = { org: "org_1", memberId: "mem_1", userId: "usr_1", role: "member", by: "usr_2" };
    expect(MemberRoleChangedData.parse({ ...base, previousRole: "admin", membershipVersion: 3 }).membershipVersion).toBe(3);
    expect(MemberRoleChangedData.safeParse({ ...base, previousRole: "admin" }).success).toBe(true);
    expect(MemberRemovedData.safeParse({ ...base, reason: "left", membershipVersion: 0 }).success).toBe(false);
    expect(PersonErasedData.safeParse({ org: "org_1", userId: "usr_1", by: "usr_1", membershipVersion: 1.5 }).success).toBe(false);
    expect(OrgClaim.parse({ id: "org_1", slug: "acme", name: "Acme", role: "admin", membershipVersion: 7 }).membershipVersion).toBe(7);
  });

  it("apply when not older than what was applied; unstamped only while nothing stamped was", () => {
    expect(membershipChangeApplies(undefined, undefined)).toBe(true);
    expect(membershipChangeApplies(undefined, 2)).toBe(true);
    expect(membershipChangeApplies(2, 2)).toBe(true);
    expect(membershipChangeApplies(2, 3)).toBe(true);
    expect(membershipChangeApplies(3, 2)).toBe(false);
    expect(membershipChangeApplies(1, undefined)).toBe(false);
  });

  it("a product that applies with the guard ends on the newest change, in any order and with redeliveries", () => {
    type Change = { v: number; role: "owner" | "admin" | "member" | null };
    const history = fc.array(fc.constantFrom<Change["role"]>("owner", "admin", "member", null), { minLength: 1, maxLength: 12 }).map((roles) => roles.map((role, i): Change => ({ v: i + 1, role })));
    fc.assert(
      fc.property(
        history.chain((h) => fc.tuple(fc.constant(h), fc.shuffledSubarray([...h, ...h], { minLength: h.length * 2, maxLength: h.length * 2 }))),
        ([h, arrivals]) => {
          let mark: number | undefined;
          let role: Change["role"] = "admin";
          for (const c of arrivals) {
            if (!membershipChangeApplies(mark, c.v)) continue;
            role = c.role;
            mark = Math.max(mark ?? 0, c.v);
          }
          expect(role).toBe(h.at(-1)!.role);
          expect(mark).toBe(h.length);
        },
      ),
      opts,
    );
  });
});
