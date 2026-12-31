import { TeamId, type DriveCaller, type DriveShare, type DriveSpace } from "@admetos/contracts";
import type { PeopleNames } from "../shapes";

/** The space the page names. A personal workspace has only its own; a team space names an Accounts team, and Drive decides who reaches it. */
export function spaceOf(choice: unknown, c: DriveCaller): DriveSpace {
  if (c.personal || typeof choice !== "string") return { kind: "workspace" };
  if (choice === "private") return { kind: "private", userId: c.userId };
  const team = choice.startsWith("team:") ? TeamId.safeParse(choice.slice(5)) : null;
  return team?.success ? { kind: "team", teamId: team.data } : { kind: "workspace" };
}

/** Accounts' names for the people shares name, asked only when a share names someone other than the viewer. */
export async function namesFor(
  shares: readonly Pick<DriveShare, "grantee">[],
  viewerId: string,
  people: () => Promise<PeopleNames>,
): Promise<PeopleNames> {
  return shares.some((s) => s.grantee.kind === "person" && s.grantee.userId !== viewerId) ? people() : null;
}
