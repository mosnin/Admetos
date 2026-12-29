import type { Member } from "../../client/types";
import type { DriveRole } from "@admetos/contracts";

export type ChosenMember = { member: Member; role: DriveRole };
export function eligibleMembers(roster: Member[], me?: string) {
  return roster.filter((m) => !m.invited && m.id !== me && /^usr_[a-zA-Z0-9]{1,64}$/.test(m.id));
}
// A pasted list is all or nothing. Never turn missing workspace identities
// into invitations or select by name when an email address was requested.
export function resolveAddresses(raw: string, eligible: Member[], chosen: ChosenMember[]) {
  const values = [
    ...new Set(
      raw
        .split(/[\r\n;,]+/u)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  if (values.length > 8) return { error: "Choose up to eight workspace members." } as const;
  const found: Member[] = [];
  for (const email of values) {
    const matches = eligible.filter((m) => m.email && m.email.toLowerCase() === email);
    if (matches.length !== 1)
      return { error: "Check the addresses. Each one must match another active workspace member. No one was added." } as const;
    const member = matches[0]!;
    if (!chosen.some((c) => c.member.id === member.id)) found.push(member);
  }
  if (!found.length) return { error: "Choose another workspace member." } as const;
  if (found.length + chosen.length > 8) return { error: "Choose up to eight workspace members." } as const;
  return { found } as const;
}

export function samePeople(roster: Member[], chosen: ChosenMember[]) {
  return chosen.every(({ member: m }) => {
    const matches = roster.filter((c) => c.id === m.id);
    const live = matches[0];
    return matches.length === 1 && !!live && live.email === m.email && live.name === m.name && live.role === m.role;
  });
}
