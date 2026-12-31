import * as z from "zod";
import { AppId, PreparedOperationKey, parseUrn } from "@admetos/contracts";
import { Operation, Retirement, Stored } from "./local-rows.js";
import { storeKey, type AtomicStore, type StoreReader } from "./storage.js";

export const retirementQueue = (app: string) => storeKey("receipt-retirements", app);
export const retirementKey = (org: string, subject: string, person: string, key: string) =>
  storeKey("receipt-retirement", org, subject, "person", person, key);

const ScheduledKey = z.tuple([
  z.literal("admetos"), z.literal(1), z.enum(["operation", "receipt-retirement"]),
  z.string(), z.string(), z.enum(["person", "agent"]), z.string(), PreparedOperationKey,
]);

export interface RetirementOptions {
  /** One private owner, including a live guard on any changeable physical binding. */
  store: AtomicStore;
  appId: string;
  /** Maximum receipts per transaction, 1 to 500. Defaults to 100. */
  limit?: number;
  /** Trusted service clock in epoch milliseconds. Keep consistent with the commit clock. */
  now?: () => number;
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Inconsistent receipt retirement");
}

function read(tx: StoreReader, key: string): unknown {
  const raw = tx.get(key);
  check(raw !== undefined);
  return JSON.parse(raw);
}

/**
 * Private, explicit maintenance. Only position-bound operations scheduled at
 * commit may be removed. A missing receipt after retirement remains unknown.
 * No caller attempts, events, records, grants or tombstones are deleted here.
 */
export function retireReceipts({ store, appId, limit = 100, now = Date.now }: RetirementOptions): {
  deleted: number; more: boolean;
} {
  const queue = retirementQueue(AppId.parse(appId));
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new RangeError("Expected 1 to 500 receipts");
  const through = now();
  if (!Number.isSafeInteger(through) || through < 0) throw new RangeError("Invalid retirement clock");
  return store.transaction((tx) => {
    const rows = tx.due(queue, through, limit);
    for (const { key, at } of rows) {
      const parts = ScheduledKey.parse(JSON.parse(key));
      const [, , kind, org, subject, actor, id, operation] = parts;
      check(JSON.stringify(parts) === key && at <= through && parseUrn(subject)?.app === appId);
      check((actor === "agent") === (kind === "operation"));
      const op = storeKey("operation", org, subject, actor, id, operation);
      const { receipt, grant, retireAt } = Operation.parse(read(tx, op));
      check(retireAt === at && receipt.orgId === org && receipt.subject === subject &&
        receipt.principal.kind === actor && receipt.principal.id === id);
      // Keep an explicit monotone successor, including after deletion. A
      // missing or rolled-back record is an incident, never permission to GC.
      const record = Stored.parse(read(tx, storeKey("record", org, subject, grant.installationId)));
      check(record.version >= receipt.version);
      if (actor === "person") {
        // One schedule per row. A person's main row already carries their
        // erasure index, so only people need this second, minimal pointer.
        const pointer = Retirement.parse(read(tx, key));
        check(pointer.at === at && pointer.id === receipt.id);
        tx.delete(key);
      }
      tx.delete(op);
    }
    return { deleted: rows.length, more: tx.due(queue, through, 1).length > 0 };
  });
}
