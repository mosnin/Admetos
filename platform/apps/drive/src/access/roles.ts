import type { DriveRole, FileLibraryRole } from "@admetos/contracts";

// These thresholds are internal. Public roles and capabilities live in the
// shared contracts. Compare them in test/access-boundaries.test.ts.
export const NONE = 0;
export const VIEWER = 1;
export const COMMENTER = 1.5;

/** A deleted team's archive is readable by workspace owners and admins.
 * Their only permitted mutations are trash and purge (ADR 0053, decision 19).
 * KEEPER is outside the active library hierarchy. Always use permits for it. */
export const KEEPER = 2;

export const CONTRIBUTE = 2.25;
export const ARRANGE = 2.5;
export const REMOVE = 2.75;
export const EDITOR = 3;
export const LIBRARIAN = 3.5;
export const MANAGER = 4;

export const TEAM_LEVEL: Record<FileLibraryRole, number> = {
  viewer: VIEWER,
  commenter: COMMENTER,
  contributor: CONTRIBUTE,
  organizer: ARRANGE,
  curator: REMOVE,
  editor: EDITOR,
  librarian: LIBRARIAN,
};

export function libraryRoleOf(level: number) {
  return (Object.keys(TEAM_LEVEL) as FileLibraryRole[]).find((role) => TEAM_LEVEL[role] === level);
}

export function libraryHint(kind: string, level: number) {
  const role = kind === "team" ? libraryRoleOf(level) : undefined;
  return role ? { libraryRole: role } : {};
}

export function permits(level: number, need: number) {
  // New active-library rights must never expand an archive keeper's powers.
  if (level === KEEPER) return need === VIEWER || need === KEEPER;
  return need === KEEPER ? level >= REMOVE : level >= need;
}

export const ROLE_LEVEL: Record<DriveRole, number> = { viewer: VIEWER, commenter: COMMENTER, editor: EDITOR };

/** Lossy projection for API clients. Always authorize against the live level. */
export function roleFor(level: number): DriveRole | "none" {
  if (level >= CONTRIBUTE) return "editor";
  if (level === COMMENTER) return "commenter";
  return level >= VIEWER ? "viewer" : "none";
}
