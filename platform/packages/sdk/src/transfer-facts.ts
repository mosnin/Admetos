/** Reconcile the two permanent source records using the same rules as remote readers. */
import { canonicalJson, WriterSplit } from "@admetos/contracts";
import { StoppedTransfer, transferChild } from "@admetos/contracts/writer-transfer";
import { freezeJson } from "./json.js";
import { count, OwnerUnavailable, readMetadata } from "./owner-db.js";
import type { DatabaseName } from "./sqlite-schema.js";
import { storeKey, type SQLiteConnection as DB } from "./storage.js";

export const proofKey = storeKey("writer-transfer");

export function equal(a: unknown, b: unknown) {
  return canonicalJson(a) === canonicalJson(b);
}

export function decision(stop: StoppedTransfer, recordedAt: string): WriterSplit {
  const { counts, plan } = stop;
  const { parent, review, cut } = plan;
  return freezeJson(WriterSplit.parse({
    ...(cut ? { splitVersion: 2, cut } : { splitVersion: 1 }),
    parent, left: transferChild(plan, "left"), right: transferChild(plan, "right"), counts, recordedAt, review,
  }));
}

/** Local splits leave one row. Independent splits also retain the exact, private stop. */
export function proof(db: DB, name: DatabaseName, change: WriterSplit): StoppedTransfer | undefined {
  const rows = count(db, name);
  if (rows === 1) return undefined;
  if (rows !== 2) throw new OwnerUnavailable();
  const raw = readMetadata(db, name, proofKey);
  const result = StoppedTransfer.safeParse(JSON.parse(raw));
  if (!result.success || raw !== canonicalJson(result.data) ||
      !equal(change, decision(result.data, change.recordedAt))) throw new OwnerUnavailable();
  return freezeJson(result.data);
}
