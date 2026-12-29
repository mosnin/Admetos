import { z } from "zod";
import { TeamId } from "./teams.js";
import type { FileLibraryRole } from "./files-library-roles.js";
import type { HandoffSummary } from "./files-handoff.js";

const location = {
  id: z.string().regex(/^(fil|fld)_[a-zA-Z0-9]{16,40}$/),
  team: TeamId,
};

export const TeamMoveActions = [
  z.strictObject({ op: z.literal("teamMoveReview"), ...location }),
  z.strictObject({
    op: z.literal("teamMove"),
    ...location,
    endsExistingShares: z.literal(true),
    expires: z.number().int().positive(),
    proof: z.string().regex(/^[0-9a-f]{64}$/),
  }),
] as const;
export type TeamMoveCommand = z.infer<(typeof TeamMoveActions)[number]>;

export interface TeamMoveReview extends HandoffSummary {
  id: string;
  name: string;
  folder: boolean;
  team: string;
  role: FileLibraryRole | "manager";
  /** Counts exclude administrators who are not on the team roster. */
  members: number;
  roles: Partial<Record<FileLibraryRole, number>>;
  /** All retained versions. Storage increase counts distinct new keys. */
  historyBytes: number;
  addedBytes: number;
  /** Members see headroom only when a limit is set. */
  available: number | null;
  ceiling: number | null;
  fits: boolean;
  syncs: number;
  desktops: number;
  offers: number;
  requests: number;
  inheritedLock: boolean;
  expires: number;
  proof: string;
}
export interface TeamMoveReplies {
  teamMoveReview: TeamMoveReview;
  teamMove: { id: string; team: string; files: number; folders: number; versions: number; addedBytes: number };
}
