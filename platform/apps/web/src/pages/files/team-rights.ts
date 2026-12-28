import type { FileLibraryRole } from "@admetos/contracts";
import type { DriveItem } from "../../client/types";

// Keep the presentation matrix small and independent of the server's
// runtime schema. A parity test compares every role against the authority.
export const libraryRoles = [
  "viewer",
  "commenter",
  "contributor",
  "organizer",
  "curator",
  "editor",
  "librarian",
] as const satisfies readonly FileLibraryRole[];
export function libraryCapabilities(role: FileLibraryRole) {
  const i = libraryRoles.indexOf(role);
  return { comment: i >= 1, add: i >= 2, arrange: i >= 3, remove: i >= 4, share: i >= 5, manage: i >= 6 };
}
export const mayPurge = (d: DriveItem) => allowed(d, "remove") || !!(d.trashedAt && d.space?.startsWith("team:") && !d.libraryRole);
type Ability = "arrange" | "remove" | "share";
export const allowed = (d: DriveItem, key: Ability) => !d.readOnly && (!d.libraryRole || libraryCapabilities(d.libraryRole)[key]);
