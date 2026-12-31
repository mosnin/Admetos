import * as z from "zod";
import { CellPrefix } from "./geometry.js";
import { AppId } from "./ids.js";
import { PrincipalDecision, PrincipalQuery } from "./records.js";

export const MAX_PRINCIPAL_BATCH = 32;

/** Private transport only. Bind the expected application, layout and cell independently at the receiver. */
export const PrincipalBatch = z.strictObject({
  batchVersion: z.literal(1),
  appId: AppId,
  orgId: z.string().min(1).max(128),
  layoutRevision: z.number().int().positive(),
  cell: CellPrefix,
  questions: z.array(PrincipalQuery).min(1).max(MAX_PRINCIPAL_BATCH),
}).refine(({ appId, orgId, questions }) =>
  questions.every((q) => q.appId === appId && q.orgId === orgId) &&
  new Set(questions.map((q) => q.nonce)).size === questions.length,
  "Expected independent questions for one application and workspace");
export type PrincipalBatch = z.infer<typeof PrincipalBatch>;

/** Preserve order and cardinality. A null entry can never authorize an action. */
export const PrincipalBatchResult = z.strictObject({
  batchVersion: z.literal(1),
  answers: z.array(PrincipalDecision.nullable()).min(1).max(MAX_PRINCIPAL_BATCH),
}).refine(({ answers }) => {
  const hashes = answers.flatMap((item) => item ? [item.queryHash] : []);
  return new Set(hashes).size === hashes.length;
}, "Expected distinct question bindings");
export type PrincipalBatchResult = z.infer<typeof PrincipalBatchResult>;
