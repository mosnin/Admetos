// Optional example for destinations that read and acknowledge separately.
// No background loop, outbound messages, shared credentials or MCP calls.
import { AgentId, AppId, GrantRevision, InboxMessage, OrgId, argumentsHash, formatUrn } from "@admetos/contracts";
import { address, type RecordAddress } from "@admetos/sdk/geometry";
import type { MessagingClient } from "@admetos/sdk/messaging";
import type { AtomicStore, StoreReader, Transaction } from "@admetos/sdk/storage";

export type Destination = { kind: "app" | "agent"; id: string; orgId: string };
export interface Mailbox {
  /** Trusted host binding. Pin this source to one workspace and recipient.
   * Only a hosted agent layer may supply the agent variant. */
  destination: Destination;
  source: Pick<MessagingClient, "inbox" | "acknowledge">;
  grant: GrantRevision;
  ownerFor(point: RecordAddress): AtomicStore;
  /** Include sender membership, erasure marks and freshness in this check. */
  current(tx: StoreReader, to: Readonly<Destination>, person: string): GrantRevision | null;
  /** One synchronous local reduction. Text is untrusted, never authority. */
  apply(tx: Transaction, message: Readonly<InboxMessage>): void;
}

export type Observation =
  | { local: "empty" | "withdrawn" | "conflict"; ack: "none" }
  | { local: "applied" | "duplicate"; ack: "changed" | "unconfirmed" | "none" };

function localOnly<T>(result: T): T {
  if (result && typeof (result as { then?: unknown }).then === "function") {
    void Promise.resolve(result).catch(() => {});
    throw new TypeError("Finish inbox work in the same transaction");
  }
  return result;
}

/** Read at most one message. A failed transaction propagates. A lost
 * acknowledgement does not undo or repeat the committed reduction. */
export async function receiveOne(host: Mailbox, signal?: AbortSignal): Promise<Observation> {
  const { destination, source, current, apply, ownerFor } = host;
  const { orgId, id, kind } = destination;
  OrgId.parse(orgId);
  if (kind !== "app" && kind !== "agent") throw new TypeError("Expected a product or hosted agent");
  (kind === "app" ? AppId : AgentId).parse(id);
  const to = Object.freeze({ orgId, kind, id });
  const { installationId, revision } = GrantRevision.parse(host.grant);
  const read = source.inbox.bind(source);
  const mark = source.acknowledge.bind(source);

  signal?.throwIfAborted();
  const page = await read({ limit: 1 });
  signal?.throwIfAborted();
  if (!Array.isArray(page) || page.length > 1) throw new TypeError("Expected at most one message");
  const [item] = InboxMessage.strict().array().parse(page);
  if (!item) return { local: "empty", ack: "none" };
  const message = Object.freeze(item);
  const digest = await argumentsHash({ to, installationId, message });
  const point = address(orgId, formatUrn("messaging", "message", message.id));
  // Keep one marker across grant refreshes and restarts. A changed payload
  // or an id crossing an installation boundary needs operator review.
  const key = "app/inbox/" + JSON.stringify([orgId, kind, id, message.id]);
  signal?.throwIfAborted();
  const local = ownerFor(point).transaction(tx => {
    const active = localOnly(current(tx, to, message.person));
    if (!active || active.installationId !== installationId || active.revision !== revision) return "withdrawn";
    const seen = tx.get(key);
    if (seen !== undefined) return seen === digest ? "duplicate" : "conflict";
    localOnly(apply(tx, message));
    signal?.throwIfAborted();
    tx.put(key, digest);
    return "applied";
  });
  if (local === "conflict" || local === "withdrawn") return { local, ack: "none" };
  if (signal?.aborted) return { local, ack: "none" };
  try {
    const changed = await mark([message.id]);
    return { local, ack: changed === 1 ? "changed" : "unconfirmed" };
  } catch {
    return { local, ack: "unconfirmed" };
  }
}
