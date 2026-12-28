import { z } from "zod";
import { TeamId } from "./teams.js";
/** A role is scoped to an active Accounts team library. Owners and admins
 * keep workspace authority. Outside invitations, public links, billing and
 * changing these roles stay with the workspace. */
export const FileLibraryRole = z.enum(["viewer", "commenter", "contributor", "organizer", "curator", "editor", "librarian"]);
export type FileLibraryRole = z.infer<typeof FileLibraryRole>;
export const libraryCapabilities = (role: FileLibraryRole) => {
  const index = FileLibraryRole.options.indexOf(role);
  return { comment: index >= 1, add: index >= 2, arrange: index >= 3, remove: index >= 4, share: index >= 5, manage: index >= 6 };
};
export const LibraryRoleActions = [
  z.strictObject({ op: z.literal("libraryRoles"), team: TeamId, offset: z.number().int().min(0).max(1000000).optional() }),
  z.strictObject({
    op: z.literal("setLibraryRole"),
    team: TeamId,
    user: z.string().regex(/^usr_[A-Za-z0-9]{1,64}$/),
    role: FileLibraryRole,
    revision: z.number().int().min(0),
    membership: z.number().int().min(0),
  }),
] as const;
export type LibraryRoleCommand = z.infer<(typeof LibraryRoleActions)[number]>;
export interface LibraryMemberRole {
  user: string;
  role: FileLibraryRole;
  revision: number;
  membership: number;
}
export interface LibraryRoleReplies {
  libraryRoles: { manager: boolean; mine: FileLibraryRole | "admin" | "none"; items: LibraryMemberRole[]; next?: number };
  setLibraryRole: LibraryMemberRole;
}
