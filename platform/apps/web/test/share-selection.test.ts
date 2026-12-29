import { describe, it, expect } from "vitest";
import type { Member } from "../src/client/types";
import { eligibleMembers, resolveAddresses, samePeople } from "../src/pages/files/share-selection";
const member = (name: string) =>
  ({ id: "usr_" + name, name, email: name + "@example.test", role: "member", teams: [], online: false }) as Member;
const me = member("a"),
  second = member("b"),
  third = member("c"),
  pending = { ...member("d"), invited: true };
const users = eligibleMembers([me, second, third, pending], me.id);
const selected = [{ member: second, role: "viewer" as const }];
describe("Selecting members to share", () => {
  it("excludes yourself and invitations and collapses duplicate addresses", () => {
    expect(users).toEqual([second, third]);
    expect(resolveAddresses("C@example.test, b@example.test\r\n c@example.test;", users, selected)).toEqual({ found: [third] });
  });
  it("does not partially select pasted names or silently resolve a shared address", () => {
    for (const email of [me.email, pending.email, "b", "unknown@example.test"])
      expect(resolveAddresses(second.email + "," + email, users, [])).toHaveProperty("error");
    const extra = { ...member("z"), email: second.email };
    expect(resolveAddresses(third.email + "," + second.email, [...users, extra], [])).toHaveProperty("error");
  });
  it("counts existing picks and detects changes to the directory before submitting", () => {
    const list = Array.from({ length: 9 }, (_, i) => member("entry" + i));
    expect(
      resolveAddresses(
        list
          .slice(0, 8)
          .map((m) => m.email)
          .join(","),
        list,
        [],
      ).found,
    ).toHaveLength(8);
    expect(
      resolveAddresses(
        list
          .slice(0, 8)
          .map((m) => m.email)
          .join(","),
        list,
        selected,
      ),
    ).toHaveProperty("error");
    expect(samePeople(users, selected)).toBe(true);
    for (const rows of [
      [],
      [second, second],
      [{ ...second, name: "Somebody" }],
      [{ ...second, email: third.email }],
      [{ ...second, id: "usr_new" }],
    ])
      expect(samePeople(rows, selected)).toBe(false);
  });
});
