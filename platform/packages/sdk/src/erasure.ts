import * as z from "zod";
import { OperationKey, PreparedOperationKey, parseUrn } from "@admetos/contracts";
import { retirementKey } from "./retirement.js";
import { storeKey, type Transaction } from "./storage.js";

/** A secondary index, not another copy of the operation. Agents have separate identities. */
export const personReceipts = (app: string, org: string, person: string) => storeKey("person-receipts", app, org, person);
export const erasures = (app: string) => storeKey("person-erasure", app);

const prefix = [z.literal("admetos"), z.literal(1)] as const;
const MemberKey = z.tuple([...prefix, z.literal("member"), z.string(), z.string(), z.string()]);
const ReceiptKey = z.tuple([...prefix, z.enum(["operation", "attempt"]), z.string(), z.string(), z.literal("person"), z.string(), OperationKey]);

/** The tombstone is the job. Its schedule disappears only after the last local receipt does. */
export function erasePage(tx: Transaction, app: string, limit: number, isErased: (org: string, person: string) => boolean) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new RangeError("Expected an erasure limit from 1 to 500");
  const queue = erasures(app);
  const task = tx.due(queue, 0, 1)[0];
  if (!task) return { deleted: 0, more: false };
  const [, , , owner, org, person] = MemberKey.parse(JSON.parse(task.key));
  if (owner !== app || !isErased(org, person)) throw new Error("Inconsistent erasure index");
  const index = personReceipts(app, org, person);
  const rows = tx.due(index, 0, limit);
  for (const row of rows) {
    const [, , kind, tenant, subject, , actor, operation] = ReceiptKey.parse(JSON.parse(row.key));
    if (tenant !== org || parseUrn(subject)?.app !== app || actor !== person) throw new Error("Inconsistent receipt index");
    if (kind === "operation" && PreparedOperationKey.safeParse(operation).success) {
      tx.delete(retirementKey(tenant, subject, actor, operation));
    }
    tx.delete(row.key);
  }
  if (!tx.due(index, 0, 1).length) tx.put(task.key, tx.get(task.key)!);
  return { deleted: rows.length, more: tx.due(queue, 0, 1).length !== 0 };
}
