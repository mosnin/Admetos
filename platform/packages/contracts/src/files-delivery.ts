import { z } from "zod";
const target = z.string().regex(/^(fil|fld)_[a-zA-Z0-9]{16,40}$/);
const version = z.string().regex(/^ver_[a-zA-Z0-9]{16,40}$/);
const rule = z.string().regex(/^dpr_[a-zA-Z0-9]{16,40}$/);
const scope = z.enum(["readers", "nonManagers"]);
const mode = z.enum(["observe", "block"]);
const label = z.string().regex(/^lbl_[a-zA-Z0-9]{16,40}$/);
export const DELIVERY = ["download", "copy", "print", "offline", "external", "apps", "share"] as const;
const actions = z.array(z.enum(DELIVERY)).max(DELIVERY.length);
const id = z.string().trim().min(2).max(80);
export const DeliveryActions = [
  z.strictObject({
    op: z.literal("delivery"),
    id: target,
    set: z.strictObject({ scope, actions, revision: z.number().int().nonnegative() }).optional(),
  }),
  z.strictObject({ op: z.literal("deliveryFlags"), ids: z.array(target).min(1).max(100) }),
  z.strictObject({ op: z.literal("protectedView"), id: target, version }),
  z.strictObject({ op: z.literal("print"), id: target, version }),
  z.strictObject({ op: z.literal("dataRules") }),
  z.strictObject({
    op: z.literal("createRule"),
    name: id,
    actions: actions.min(1),
    mode,
    label: label.optional(),
    value: z.string().trim().min(1).max(100).optional(),
  }),
  z.strictObject({ op: z.literal("removeRule"), id: rule }),
  z.strictObject({
    op: z.literal("exception"),
    rule,
    target,
    reason: z.string().trim().min(5).max(240),
    hours: z.number().int().min(0).max(24),
  }),
] as const;
export type DeliveryCommand = z.infer<(typeof DeliveryActions)[number]>;
export type DeliveryAction = (typeof DELIVERY)[number];
export interface DeliveryRule {
  id: string;
  name: string;
  label?: string;
  value?: string;
  actions: DeliveryAction[];
  mode: "observe" | "block";
  created: string;
  by: string;
}
export interface DeliveryFlags {
  session?:boolean;
  approvedUntil?:string;
  denied: DeliveryAction[];
  workspace: DeliveryAction[];
  inherited: DeliveryAction[];
}
export interface DeliveryPrefs extends DeliveryFlags {
  manager: boolean;
  own: { scope: "readers" | "nonManagers"; actions: DeliveryAction[]; revision: number };
}
export interface DeliveryReplies {
  delivery: DeliveryPrefs;
  deliveryFlags: Record<string, DeliveryFlags>;
  protectedView: { text?: string; truncated: boolean; thumbnail: boolean };
  print: { ok: true };
  dataRules: {
    items: DeliveryRule[];
    exceptions: { rule: string; target: string; name: string; reason: string; by: string; expires: string }[];
  };
  createRule: { id: string };
  removeRule: { ok: true };
  exception: { ok: true };
}
