import { z } from "zod";
const ref = { id: z.string().regex(/^fil_[a-zA-Z0-9]{16,40}$/), version: z.string().regex(/^ver_[a-zA-Z0-9]{16,40}$/) };
const auth = { ...ref, ticket: z.string().uuid() };
const revision = z.number().int().min(0).max(1000000);
const selection = z.strictObject({ anchor: revision, head: revision });
export const LiveActions = [
  z.strictObject({ op: z.literal("liveJoin"), ...ref }),
  z.strictObject({
    op: z.literal("liveSync"),
    ...auth,
    at: revision,
    changes: z
      .array(
        z
          .string()
          .min(2)
          .max(512 * 1024),
      )
      .max(64),
    selection: selection.optional(),
  }),
  z.strictObject({ op: z.literal("liveLeave"), ...auth }),
  z.strictObject({ op: z.literal("livePublish"), ...auth, at: revision }),
] as const;
export type LiveCommand = z.infer<(typeof LiveActions)[number]>;
export type LiveSelection = z.infer<typeof selection>;
export type Peer = { tab: string; user: string; selection?: LiveSelection };
export type LiveUpdate = { tab: string; change: string };
export type LiveSync = { state: "open"; at: number; more: boolean; publishing: boolean; updates: LiveUpdate[]; peers: Peer[] };
export interface LiveReplies {
  liveJoin: { ticket: string; tab: string; at: number; text: string; peers: Peer[]; positions?: readonly number[] };
  liveSync: LiveSync | { state: "changed" } | { state: "closed" };
  livePublish: { version: string };
  liveLeave: { ok: true };
}
