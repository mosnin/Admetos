import type { DriveRole, FileLibraryRole } from "@admetos/contracts";

export const NONE = 0;

export const VIEWER = 1;

/**
 * A deleted team's space is a read-only archive (ADR 0053 decision 19): its owners and admins read it and
 * clear it out (trash, purge) and nothing else. Above a viewer so it may trash; below an editor so every other
 * change, which asks for an editor, is refused by the same check that grants it.
 */
export const COMMENTER = 1.5;

export const KEEPER = 2;

// Separate content editing from rearrangement, removal, internal sharing
// and file management. Public links and external access still require MANAGER.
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
  // KEEPER is also used as the special archive cleanup operation. Active
  // libraries need a curator or higher to perform the same operation.
  return need === KEEPER ? level === KEEPER || level >= REMOVE : level >= need;
}

export const ROLE_LEVEL: Record<DriveRole, number> = { viewer: VIEWER, commenter: COMMENTER, editor: EDITOR };

/** What `p` may do with `node`: nothing, view, edit, or manage (share outside, empty the trash). */
export function roleFor(level: number): DriveRole | "none" {
  if (level >= CONTRIBUTE) return "editor";
  if (level === COMMENTER) return "commenter";
  return level >= VIEWER ? "viewer" : "none";
}
