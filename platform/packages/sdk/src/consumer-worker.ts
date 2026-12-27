import {
  CONSUMER_LIMITS, GrantRevision, TypeFilter, argumentsHash, filterCovers, receiveFilters,
  type AppManifest, type ConsumerBinding, type ConsumerLag, type EventEnvelope,
} from "@admetos/contracts";
import { connectConsumer, sameBinding, type ConsumerOptions, type PullOptions } from "./consumer-client.js";
import { locateInbox, reduceEvent, synchronous, type InboxOwner, type InboxRouter, type Reduction } from "./inbox-reduction.js";
import { freezeJson } from "./json.js";
import type { StoreReader, Transaction } from "./storage.js";
import { AdmetosError, boundedInteger, deadline, type ErrorCode } from "./transport.js";

/** The owner's active installation, reviewed position and effective
 * receive filters. Read these locally in the same transaction as apply. */
export interface ConsumerAccess {
  binding: ConsumerBinding;
  /** Return null when the active installation lacks events:subscribe. */
  grant: GrantRevision | null;
  filters: readonly string[];
}

export type ConsumerWorkerOptions = ConsumerOptions & (InboxOwner | InboxRouter) & {
  manifest: AppManifest;
  /** The installation and policy revision this worker was provisioned for. */
  grant: GrantRevision;
  /** Logical reduction shared with webhookInbox. Defaults to "app". */
  consumer?: string;
  /** Delay after a failed transaction or conflicting event identity. */
  retryDelaySeconds?: number;
  current(tx: StoreReader, orgId: string, name: string): ConsumerAccess | null;
  /** Make only synchronous local changes. Queue external effects here. */
  apply(tx: Transaction, event: EventEnvelope): void;
};

export interface DeliveryResult {
  eventId: string;
  attempt: number;
  /** Failed includes a store or alarm that could not confirm a local result. */
  local: Reduction | "failed" | "not_attempted";
  action: "ack" | "nack" | "none";
  /** Unconfirmed can include a response lost after acceptance. */
  settlement: "accepted" | "stale" | "unconfirmed" | "not_sent";
  /** Safe transport category. Payloads, lease handles and raw errors stay private. */
  error?: ErrorCode;
  retryAfterMs?: number;
}

export interface ConsumerPass {
  full: boolean;
  contended: boolean;
  /** Observation at pull time, before local work or settlement. */
  lag: ConsumerLag;
  results: DeliveryResult[];
  /** A deadline or cancellation stopped the pass after receiving a batch. */
  stopped?: "aborted" | "deadline_exceeded";
}

export interface ConsumerWorker {
  /** One bounded pull and up to two settlement calls. No implicit polling. */
  run(options?: PullOptions): Promise<ConsumerPass>;
}

function covers(filters: readonly string[], filter: string): boolean {
  return Array.isArray(filters) && filters.length <= 50 &&
    filters.every(value => TypeFilter.safeParse(value).success) &&
    filters.some(value => filterCovers(value, filter));
}

/** Apply before acknowledging. A second delivery can find the commit even
 * when the first worker never heard back from Events. The service still
 * owns lease time, retries, subject order and dead letters. */
export function consumerWorker(options: ConsumerWorkerOptions): ConsumerWorker {
  const { client, receive } = connectConsumer(options);
  const { binding } = client;
  const locate = locateInbox(options);
  const { apply, current, manifest } = options;
  const grant = GrantRevision.safeParse(options.grant);
  const consumer = options.consumer ?? "app";
  const delaySeconds = options.retryDelaySeconds ?? 5;
  const timeout = boundedInteger(options.timeoutMs ?? 10_000, 120_000);
  if (!grant.success || manifest.id !== binding.appId || !manifest.auth.scopes.includes("events:subscribe") ||
      !covers(receiveFilters(manifest.events), binding.filter) ||
      typeof consumer !== "string" || !consumer || consumer.length > 128 ||
      !Number.isInteger(delaySeconds) || delaySeconds < 0 || delaySeconds > CONSUMER_LIMITS.delayMaxSeconds ||
      typeof apply !== "function" || typeof current !== "function") {
    throw new AdmetosError("invalid_argument");
  }
  const expected = grant.data;

  function active(tx: StoreReader): boolean {
    const local = synchronous(current(tx, binding.orgId, binding.name));
    return !!local?.grant && local.grant.installationId === expected.installationId &&
      local.grant.revision === expected.revision && sameBinding(local.binding, binding) && covers(local.filters, binding.filter);
  }

  async function run(query: PullOptions = {}): Promise<ConsumerPass> {
    const timeoutMs = boundedInteger(query.timeoutMs ?? timeout, 120_000);
    const until = Date.now() + timeoutMs;
    const { signal: outer, traceparent } = query;
    // The pull has its own deadline and reports whether fetch was reached.
    // Until it validates, there are no trusted delivery ids to return.
    const { batch, originals } = await receive({ ...query, timeoutMs });
    const { full, contended, lag, events } = batch;
    const results = events.map(({ event, attempt }): DeliveryResult => ({
      eventId: event.id, attempt, local: "not_attempted", action: "none", settlement: "not_sent",
    }));
    function snapshot(stopped?: ConsumerPass["stopped"]): ConsumerPass {
      return freezeJson({ full, contended, lag, results: results.map(r => ({ ...r })), ...(stopped && { stopped }) });
    }

    async function process(signal: AbortSignal) {
      function remaining() {
        signal.throwIfAborted();
        const ms = until - Date.now();
        if (ms <= 0) throw new AdmetosError("deadline_exceeded");
        return Math.min(ms, timeoutMs);
      }

      for (const [i, { event }] of events.entries()) {
        remaining();
        const row = results[i]!;
        try {
          const digest = await argumentsHash(originals[i]);
          remaining();
          const { store, alarms } = locate(event);
          row.local = "failed";
          const commit = () => store.transaction(tx => {
            remaining();
            if (!active(tx)) return "withdrawn" as const;
            const result = reduceEvent(tx, binding.appId, consumer, event, digest, () => true, apply, signal);
            remaining();
            return result;
          });
          row.local = alarms ? await alarms.protect(commit) : commit();
        } catch {
          remaining();
          row.local = "failed";
        }
        row.action = row.local === "withdrawn" ? "none" :
          row.local === "applied" || row.local === "duplicate" ? "ack" : "nack";
      }
      for (const action of ["ack", "nack"] as const) {
        const selected = results.flatMap((row, i) => row.action === action ? [{ row, id: events[i]!.id }] : []);
        if (!selected.length) continue;
        const call = { timeoutMs: remaining(), signal, traceparent };
        const ids = selected.map(item => item.id);
        for (const { row } of selected) row.settlement = "unconfirmed";
        try {
          const changes = action === "ack" ? await client.ack(ids, call) : await client.nack(ids, { ...call, delaySeconds });
          const accepted = new Set(changes.accepted);
          for (const { row, id } of selected) row.settlement = accepted.has(id) ? "accepted" : "stale";
        } catch (error) {
          if (error instanceof AdmetosError) {
            for (const { row } of selected) {
              row.error = error.code;
              if (error.retryAfterMs !== undefined) row.retryAfterMs = error.retryAfterMs;
              if (!error.sent) row.settlement = "not_sent";
            }
          }
          // A service refusal, lost reply or token failure stops further sends.
          // Let the remaining leases expire. Never race an ambiguous settlement.
          remaining();
          break;
        }
      }
      return snapshot();
    }

    try {
      const ms = Math.min(timeoutMs, until - Date.now());
      if (ms <= 0) return snapshot("deadline_exceeded");
      return await deadline(ms, outer, process);
    } catch (error) {
      if (error instanceof AdmetosError && (error.code === "aborted" || error.code === "deadline_exceeded")) {
        return snapshot(error.code);
      }
      throw error;
    }
  }

  return Object.freeze({ run });
}
