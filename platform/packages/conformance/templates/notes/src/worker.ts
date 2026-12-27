// Optional registration variant. Keep the app's lifecycle webhooks.
// Add an exact pull filter without assigning it a webhook endpoint.
import { ConsumerBinding, GrantRevision, parseUrn } from "@admetos/contracts";
import { defineApp, z } from "@admetos/sdk/app";
import { consumerRegistry, consumerWorker, type ConsumerAccess, type RegistryOptions } from "@admetos/sdk/consumers";
import { lifecycle } from "@admetos/sdk/lifecycle";
import type { AtomicStore, StoreReader, Transaction } from "@admetos/sdk/storage";
import { notes } from "./contract.js";

export const completed = "com.admetos.operate.task.completed";
const base = notes.manifest;
export const followingNotes = defineApp({
  manifest: { ...base, mcp: { url: base.mcp.url }, events: { ...base.events, consumes: [completed] } },
  tools: notes.tools,
});

const position = "task-counts";
const policy = { filter: completed, start: "now", maxAttempts: 3, leaseSeconds: 60 } as const;
const saved = z.strictObject({ binding: ConsumerBinding, grant: GrantRevision });
const key = (org: string) => "app/tasks/position/" + JSON.stringify(org);
const countKey = (org: string, urn: string) => "app/tasks/count/" + JSON.stringify([org, urn]);
export const taskAccess = lifecycle(followingNotes);
export type TaskConnection = Omit<RegistryOptions, "appId">;

/** Management only. Review the returned identity before installing it locally. */
export function requestPosition(connection: TaskConnection) {
  return consumerRegistry({ ...connection, appId: base.id }).ensure(position, policy);
}

/** Privileged setup after checking the current installation and effective filters.
 * Call inside a transaction on the same dedicated owner as the projection. */
export function approvePosition(
  tx: Transaction, org: string, binding: ConsumerBinding, grant: GrantRevision, filters: readonly string[],
) {
  const live = taskAccess.grant(tx, org, "events:subscribe");
  const entry = saved.parse({ binding, grant });
  if (!live || live.installationId !== grant.installationId || live.revision !== grant.revision ||
      !filters.includes(completed) || binding.name !== position || binding.filter !== completed ||
      binding.orgId !== org || binding.appId !== base.id || binding.maxAttempts !== policy.maxAttempts ||
      binding.leaseSeconds !== policy.leaseSeconds || tx.get(key(org)) !== undefined) {
    throw new Error("Check the installation, task filter and previous position");
  }
  tx.put(key(org), JSON.stringify(entry));
}

/** Also withdraw on a change to the effective type grant. Keep any existing
 * counts under the product's own access, retention and erasure policy. */
export function withdrawPosition(tx: Transaction, org: string, expectedId: string) {
  const raw = tx.get(key(org));
  if (!raw || saved.parse(JSON.parse(raw)).binding.id !== expectedId) throw new Error("Position changed");
  tx.delete(key(org));
}

function current(tx: StoreReader, org: string, name: string) {
  const raw = tx.get(key(org));
  if (!raw || name !== position) return null;
  const { grant, binding } = saved.parse(JSON.parse(raw));
  const live = taskAccess.grant(tx, org, "events:subscribe");
  if (binding.orgId !== org || !live || live.installationId !== grant.installationId || live.revision !== grant.revision) return null;
  return { binding, grant, filters: [completed] } satisfies ConsumerAccess;
}

/** No remote calls in the reducer. No event bodies, people or agent ids in this view. */
export function openTaskWorker(connection: TaskConnection, store: AtomicStore) {
  const local = store.transaction(tx => current(tx, connection.orgId, position));
  if (!local) throw new Error("No active task position");
  return consumerWorker({
    ...connection, manifest: followingNotes.manifest, store, current,
    grant: local.grant, binding: local.binding, consumer: position,
    apply(tx, event) {
      const task = event.subject && parseUrn(event.subject);
      if (!task || task.app !== "operate" || task.kind !== "task") throw new Error("Expected an Operate task URN");
      const n = completionCount(tx, event.orgid, event.subject!) + 1;
      if (!Number.isSafeInteger(n)) throw new Error("Invalid count");
      tx.put(countKey(event.orgid, event.subject!), String(n));
    },
  });
}

/** Private projection. Apply product access checks before serving it to anyone. */
export function completionCount(tx: StoreReader, org: string, urn: string): number {
  const n = Number(tx.get(countKey(org, urn)) ?? 0);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("Corrupt count");
  return n;
}
