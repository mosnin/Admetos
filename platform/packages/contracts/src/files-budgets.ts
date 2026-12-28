import { z } from "zod";
const area = z.string().regex(/^(?:workspace|team:tem_[0-9a-z]{26}|app:[a-z][a-z0-9-]{1,39})$/);
export const BudgetActions = [
  z.strictObject({ op: z.literal("storageBudgets"), alerts: z.boolean().optional(), offset: z.number().int().min(0).max(1000000).optional() }),
  z.strictObject({
    op: z.literal("allowance"),
    area,
    item: z
      .string()
      .regex(/^(?:fld|fil)_[A-Za-z0-9]{16,40}$/)
      .optional(),
  }),
  z.strictObject({
    op: z.literal("setBudget"),
    area,
    ceiling: z.number().int().min(0).nullable(),
    warning: z.number().int().min(50).max(100),
    revision: z.number().int().min(0),
  }),
] as const;
export type BudgetCommand = z.infer<(typeof BudgetActions)[number]>;
export interface StorageBudget {
  area: string;
  used: number;
  attributed: number;
  reserved: number;
  ceiling: number | null;
  warning: number;
  revision: number;
  status: "normal" | "warning" | "full";
  archived: boolean;
}
export interface BudgetReplies {
  storageBudgets: {
    items: StorageBudget[];
    next?: number;
    totals: {
      charged: number;
      represented: number;
      reserved: number;
      drafts: number;
      alerts: number;
      accountBytes: number;
      accountReserved: number;
      quota: number;
    };
  };
  allowance: { ceiling: number; available: number; warning: number; status: StorageBudget["status"] } | null;
  setBudget: { revision: number };
}
