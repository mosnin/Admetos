import { z } from "zod";

const file = z.string().regex(/^fil_[A-Za-z0-9]{16,40}$/);
const version = z.string().regex(/^ver_[A-Za-z0-9]{16,40}$/);
const files = z
  .array(z.strictObject({ id: file, version }))
  .min(1)
  .max(20);
const label = z.string().regex(/^lbl_[A-Za-z0-9]{16,40}$/);
const value = z.string().trim().min(1).max(120);
const watch = z.string().uuid();
export const AssistActions = [
  z.strictObject({ op: z.literal("startLabelChecks"), label, value }),
  z.strictObject({ op: z.literal("stopLabelChecks"), watch }),
  z.strictObject({ op: z.literal("checkLabels"), watch, process: z.boolean(), quiet: z.boolean().optional() }),
  z.strictObject({ op: z.literal("suggestMoves"), files, folderName: z.string().trim().min(1).max(255).optional() }),
  z.strictObject({ op: z.literal("suggestLabels"), files, label }),
  z.strictObject({
    op: z.literal("reviewLabel"),
    id: file,
    version,
    label,
    previous: value.nullable(),
    check: z.strictObject({ watch, feedback: z.enum(["correct", "incorrect", "unsure"]) }).optional(),
    choice: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("apply"), value }),
      z.strictObject({ kind: z.literal("dismiss") }),
      z.strictObject({ kind: z.literal("appeal") }),
      z.strictObject({ kind: z.literal("undo"), value: value.nullable(), at: z.number().int().positive() }),
    ]),
  }),
  z.strictObject({ op: z.literal("classificationReview"), offset: z.number().int().min(0).max(1000000).optional() }),
  z.strictObject({ op: z.literal("closeClassification"), id: file, version, label, by: z.string().regex(/^usr_[A-Za-z0-9]{1,64}$/) }),
] as const;
export type AssistCommand = z.infer<(typeof AssistActions)[number]>;
export type MoveAccess = {
  kind: "person" | "workspace" | "link" | "team" | "agent" | "memory" | "guest" | "shareLock";
  role: string;
  count: number;
};
export interface MoveIdea {
  id: string;
  version: string;
  reason: string;
  move?: {
    folder: string;
    from: string;
    to: string;
    confidence: "high" | "medium" | "exact";
    add: MoveAccess[];
    remove: MoveAccess[];
    plan: string;
    digest: string;
    count: number;
    expiresAt: string;
  };
}
export interface LabelIdea {
  id: string;
  version: string;
  reason: string;
  result?: { confidence: "high" | "medium"; previous: string | null; protected: boolean; partial: boolean; dismissed: boolean };
}
export interface AssistReplies {
  startLabelChecks: { watch: string | null };
  stopLabelChecks: { watch: string | null };
  checkLabels: {
    label: string;
    suggested: string;
    correct: number;
    incorrect: number;
    items: {
      id: string;
      name: string;
      version: string;
      reason: string;
      confidence: "medium" | "high";
      partial: boolean;
      protected: boolean;
    }[];
    more: boolean;
    pending: boolean;
  };
  suggestMoves: { items: MoveIdea[] };
  suggestLabels: { items: LabelIdea[] };
  reviewLabel: { at: number };
  classificationReview: {
    items: {
      id: string;
      name: string;
      version: string;
      label: string;
      labelName: string;
      by: string;
      at: number;
      current: boolean;
      value: string | null;
    }[];
    next?: number;
  };
  closeClassification: { closed: boolean };
}
