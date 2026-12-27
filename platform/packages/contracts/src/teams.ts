import * as z from "zod";

/**
 * Teams inside a workspace (ADR 0042). A team is a named set of the
 * workspace's members, kept by Accounts. It is part of a person's footing in
 * the workspace, like their role: a person's token names the teams they are
 * in (`org.teams`), the membership's version moves forward on every team
 * change, and the lifecycle event that reports one carries the person's whole
 * footing (role and teams), never a delta. A product therefore orders team
 * changes with the rule it already uses for roles (`membershipChangeApplies`)
 * and ends on the newest footing whatever order the bus delivers in.
 *
 * A personal workspace has no teams: a solo account sees none of this.
 */

/** `tem_` and 26 lowercase base-36 characters. */
export const TeamId = z.string().regex(/^tem_[0-9a-z]{26}$/);
export type TeamId = z.infer<typeof TeamId>;

/** The most teams one person may be in, in one workspace: what bounds the `org.teams` claim. */
export const MAX_TEAMS_PER_MEMBER = 32;
/** The most teams one workspace may hold. */
export const MAX_TEAMS_PER_ORG = 200;
/** A team's name: what an admin calls a group. Shown to every member and carried on `team.updated`. */
export const TeamName = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine((s) => !/[\u0000-\u001f\u007f<>]/.test(s), "no control characters or angle brackets")
  .refine((s) => !/@/.test(s), "a team's name is not an address");

/**
 * The teams a person is in, as a token or an event carries them: distinct,
 * sorted, at most `MAX_TEAMS_PER_MEMBER`. Sorted so two footings compare as
 * strings and a claim is the same bytes however Accounts read it.
 */
export const TeamIds = z
  .array(TeamId)
  .max(MAX_TEAMS_PER_MEMBER)
  .refine((ids) => ids.every((id, i) => i === 0 || ids[i - 1]! < id), "distinct and sorted");
export type TeamIds = z.infer<typeof TeamIds>;

/** `ids` as `TeamIds` wants them: distinct and sorted. */
export function sortedTeamIds(ids: Iterable<string>): string[] {
  return [...new Set(ids)].sort();
}

/** Whether a footing's teams include `team`. An absent list holds no team. */
export function inTeam(teams: readonly string[] | undefined, team: string): boolean {
  return Boolean(teams?.includes(team));
}
