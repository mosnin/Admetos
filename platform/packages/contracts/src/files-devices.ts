import { z } from "zod";
const mode = z.enum(["all", "approved", "none"]);
const actor = z.strictObject({ workspace: z.string().min(1).max(128), person: z.string().min(1).max(128) });
const revision = z
  .number()
  .int()
  .nonnegative()
  .max(2 ** 31 - 1);
const id = z.string().regex(/^dev_[a-zA-Z0-9]{16,40}$/);
const guard = { actor, revision };
export const DeviceActions = [
  z.strictObject({ op: z.literal("deviceStatus") }),
  z.strictObject({
    op: z.literal("encryptionCheck"),
    actor,
    source: z
      .strictObject({ file: z.string().regex(/^fil_[a-zA-Z0-9]{16,40}$/), version: z.string().regex(/^ver_[a-zA-Z0-9]{16,40}$/) })
      .optional(),
  }),
  z.strictObject({
    op: z.literal("devicePolicy"),
    ...guard,
    exports: mode,
    offline: mode,
    transfers: z.boolean(),
    encrypted: z.boolean().optional(),
  }),
  z.strictObject({
    op: z.literal("requestDevice"),
    ...guard,
    label: z
      .string()
      .trim()
      .min(2)
      .max(56)
      .regex(/^[^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+$/),
  }),
  z.strictObject({
    op: z.literal("approveDevice"),
    ...guard,
    id,
    code: z.string().regex(/^[0-9A-F]{8}$/),
    hours: z.union([z.literal(1), z.literal(8), z.literal(24)]),
  }),
  z.strictObject({ op: z.literal("forgetDevice"), ...guard, id, approved: z.boolean() }),
] as const;
export type DeviceCommand = z.infer<(typeof DeviceActions)[number]>;
export type DeviceScope = z.infer<typeof mode>;
export type FileDevicePolicy = { exports: DeviceScope; offline: DeviceScope; transfers: boolean; encrypted: boolean; revision: number };
export interface FileDevice {
  id: string;
  user: string;
  label: string;
  current: boolean;
  approved: boolean;
  since: string;
  expires: string;
  /** Confirmation code is only visible in the requesting session. */
  code?: string;
}
export type FileDevices = {
  policy: FileDevicePolicy;
  manager: boolean;
  exports: boolean;
  offline: boolean;
  current?: FileDevice;
  rows: FileDevice[];
};
export interface DeviceReplies {
  encryptionCheck: { enabled: boolean; personal: boolean };
  deviceStatus: FileDevices;
  devicePolicy: FileDevices;
  requestDevice: FileDevices;
  approveDevice: FileDevices;
  forgetDevice: FileDevices;
}
