import { z } from "zod";
const ref = { id: z.string().regex(/^fil_[a-zA-Z0-9]{16,40}$/), version: z.string().regex(/^ver_[a-zA-Z0-9]{16,40}$/) };
const note = z
  .string()
  .trim()
  .max(400)
  .regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/);
const pos = z.number().int().nonnegative().max(524288);
const proposal = z.string().regex(/^sug_[a-z0-9]{32}$/);
export const ChangeActions = [
  z.strictObject({ op: z.literal("versionNote"), ...ref, revision: z.number().int().nonnegative().max(1000000), note }),
  z.strictObject({ op: z.literal("suggestions"), ...ref }),
  z.strictObject({
    op: z.literal("suggest"),
    ...ref,
    start: pos,
    end: pos,
    replacement: z
      .string()
      .max(3000)
      .regex(/^[^\u0000]*$/),
    comment: note,
  }),
  z.strictObject({ op: z.literal("resolveSuggestion"), ...ref, proposal, decision: z.enum(["accept", "reject", "withdraw"]) }),
] as const;
export type ChangeCommand = z.infer<(typeof ChangeActions)[number]>;
export interface FileSuggestion {
  id: string;
  start: number;
  end: number;
  replacement: string;
  comment: string;
  author: string;
  created: string;
  state: "pending" | "accepted" | "rejected" | "withdrawn" | "superseded";
  mine: boolean;
  decided?: string;
  decidedBy?: string;
  result?: string;
}
export interface ChangeReplies {
  versionNote: null;
  suggestions: { version: string; canSuggest: boolean; canDecide: boolean; items: FileSuggestion[] };
  suggest: { id: string };
  resolveSuggestion: { version?: string };
}
