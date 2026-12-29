import { z } from "zod";

const id = z.string().regex(/^cpr_[a-zA-Z0-9]{24}$/);
const size = z.number().int().nonnegative();
export const StorageNeed = z.enum(["migration", "project", "media", "backup", "other"]);
export type StorageNeed = z.infer<typeof StorageNeed>;
export const CapacityActions = [
  z.strictObject({ op: z.literal("capacityRequests") }),
  z.strictObject({ op: z.literal("askCapacity"), wanted: size, prior: size, reason: StorageNeed }),
  z.strictObject({ op: z.literal("withdrawCapacity"), id }),
  z.strictObject({ op: z.literal("decideCapacity"), id, prior: size, wanted: size, accept: z.boolean() }),
  z.strictObject({ op: z.literal("readCapacity"), id }),
] as const;
export type CapacityCommand = z.infer<(typeof CapacityActions)[number]>;
export type StorageRequest = {
  id: string;
  by: string;
  wanted: number;
  prior: number;
  reason: StorageNeed;
  state: "pending" | "approved" | "declined" | "withdrawn" | "expired" | "changed";
  created: string;
  expires: string;
  seen: boolean;
  decided?: string;
};
export interface CapacityReplies {
  capacityRequests: {
    manager: boolean;
    current: number;
    occupied: number;
    ceiling: number;
    own?: StorageRequest;
    requests: StorageRequest[];
    more: boolean;
  };
  askCapacity: { id: string };
  withdrawCapacity: { id: string };
  decideCapacity: { id: string };
  readCapacity: { id: string };
}
