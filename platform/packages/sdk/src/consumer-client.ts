import * as z from "zod";
import {
  AppId, CONSUMER_LIMITS as limits, ConsumerBatch, ConsumerBinding, ConsumerLag,
  ConsumerName, ConsumerRequest, EVENT_TYPE_PATTERN, LeaseHandle, matchesFilter, mayReceiveEvent,
} from "@admetos/contracts";
import { freezeJson, isObject } from "./json.js";
import {
  AdmetosError, boundedInteger, encodeJson, requestJson, serviceBase, type CallOptions, type ClientOptions,
} from "./transport.js";

export interface RegistryOptions extends ClientOptions {
  orgId: string;
  appId: string;
  baseUrl?: string;
}

export interface ConsumerConfig {
  filter: string;
  /** Applies only to a new position. An existing one never rewinds. */
  start: "now" | "beginning";
  maxAttempts?: number;
  leaseSeconds?: number;
}

export interface ConsumerStatus {
  binding: ConsumerBinding;
  lag: ConsumerLag;
}

export interface ConsumerRegistration extends ConsumerStatus {
  created: boolean;
}

/** Management calls by name. A successful lookup is an observation.
 * Explicitly review a replacement before handing its binding to a worker. */
export interface ConsumerRegistry {
  list(call?: CallOptions): Promise<ConsumerBinding[]>;
  inspect(name: string, call?: CallOptions): Promise<ConsumerStatus>;
  ensure(name: string, config: ConsumerConfig, call?: CallOptions): Promise<ConsumerRegistration>;
}

export interface ConsumerOptions extends ClientOptions {
  /** Exact persisted result from the registry. */
  binding: ConsumerBinding;
  baseUrl?: string;
}

export interface PullOptions extends CallOptions {
  max?: number;
  leaseSeconds?: number;
}

export interface LeaseChanges {
  /** Handles changed by this request. */
  accepted: string[];
  /** Already settled, superseded, or no longer renewable. */
  stale: string[];
}

export interface FailureQuery extends CallOptions {
  after?: string;
  limit?: number;
}

export interface DeliveryFailure {
  id: string;
  eventId: string;
  type: string | null;
  subject: string | null;
  attempts: number;
  failedAt: number;
  redeliveredAt: number | null;
  /** Untrusted diagnostic. Do not log or supply it to a model by default. */
  error: string | null;
}

export interface FailurePage {
  failures: DeliveryFailure[];
  next: string | null;
}

/** Every action uses the exact consumer instance path. A failed mutation
 * that reached fetch may have committed. No automatic write retries. */
export interface PullConsumer {
  readonly binding: ConsumerBinding;
  status(call?: CallOptions): Promise<ConsumerStatus>;
  pull(options?: PullOptions): Promise<ConsumerBatch>;
  ack(ids: readonly string[], call?: CallOptions): Promise<LeaseChanges>;
  nack(ids: readonly string[], call?: CallOptions & { delaySeconds?: number }): Promise<LeaseChanges>;
  extend(ids: readonly string[], call?: CallOptions & { leaseSeconds?: number }): Promise<LeaseChanges>;
  deadLetters(query?: FailureQuery): Promise<FailurePage>;
  /** Includes earlier dead letters for the same subject, up to the batch cap. */
  redeliver(id: string, call?: CallOptions): Promise<string[]>;
  /** Put back the oldest available failures across all subjects. */
  redeliverBatch(call?: CallOptions): Promise<string[]>;
  /** Removes this position and its pending and failed deliveries. */
  remove(call?: CallOptions): Promise<void>;
}

const status = z.strictObject({ binding: ConsumerBinding, lag: ConsumerLag });
const registration = status.extend({ created: z.boolean() });
const owner = z.strictObject({ orgId: z.string().min(1).max(128), appId: AppId });
const inventory = owner.extend({ consumerVersion: z.literal(1), bindings: z.array(ConsumerBinding).max(limits.positions) });
const failures = z.string().regex(/^dl_[1-9][0-9]{0,14}$/);
const timestamp = z.number().int().nonnegative();
const failure = z.strictObject({
  id: failures, eventId: z.string().min(8).max(128), type: z.string().max(200).regex(EVENT_TYPE_PATTERN).nullable(),
  subject: z.string().max(256).nullable(), attempts: z.number().int().min(1).max(limits.attempts), failedAt: timestamp,
  redeliveredAt: timestamp.nullable(), error: z.string().max(2048).nullable(),
});
const page = z.strictObject({ binding: ConsumerBinding, failures: z.array(failure).max(limits.batch), next: failures.nullable() });
const replayed = z.strictObject({ binding: ConsumerBinding, redelivered: z.array(failures).max(limits.batch) });
const removed = z.strictObject({ removed: ConsumerBinding });
const leases = z.array(LeaseHandle).max(limits.batch);
const leaseSeconds = z.number().int().min(limits.leaseMinSeconds).max(limits.leaseMaxSeconds);
const delaySeconds = z.number().int().min(0).max(limits.delayMaxSeconds);

function input<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new AdmetosError("invalid_argument");
  return result.data;
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new AdmetosError("invalid_response", true);
}

function output<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  check(result.success);
  return result.data;
}

function distinct<T>(values: readonly T[]): boolean {
  return new Set(values).size === values.length;
}

export function sameBinding(a: ConsumerBinding, b: ConsumerBinding): boolean {
  return a.consumerVersion === b.consumerVersion && a.id === b.id && a.createdAt === b.createdAt &&
    a.orgId === b.orgId && a.appId === b.appId && a.name === b.name && a.filter === b.filter &&
    a.leaseSeconds === b.leaseSeconds && a.maxAttempts === b.maxAttempts;
}

function endpoint(options: ClientOptions & { baseUrl?: string }) {
  const { token, fetch, onRequest, timeoutMs } = options;
  const opts = { token, fetch, onRequest, timeoutMs };
  const base = serviceBase(options.baseUrl ?? "https://events.admetos.org") + "/v1/consumers";
  return (path: string, call: CallOptions, request: {
    method?: "PUT" | "DELETE"; body?: unknown; statuses?: number[]; maxBytes?: number;
  } = {}) => requestJson(opts, {
    url: base + path, operation: "events", signal: call.signal, timeoutMs: call.timeoutMs, traceparent: call.traceparent,
    body: request.body === undefined ? undefined : encodeJson(request.body),
    method: request.method, statuses: request.statuses ?? [200], maxBytes: request.maxBytes ?? 64 * 1024,
  });
}

export function consumerRegistry(options: RegistryOptions): ConsumerRegistry {
  const request = endpoint(options);
  const { orgId, appId } = input(owner, { orgId: options.orgId, appId: options.appId });
  const own = (b: Pick<ConsumerBinding, "orgId" | "appId">) => b.orgId === orgId && b.appId === appId;
  return {
    async list(call = {}) {
      const result = output(inventory, await request("?view=bindings", call));
      check(own(result) && result.bindings.every(own) && distinct(result.bindings.map(b => b.name)) && distinct(result.bindings.map(b => b.id)));
      return freezeJson(result.bindings);
    },
    async inspect(name, call = {}) {
      const path = "/" + input(ConsumerName, name) + "/instance";
      const result = output(status, await request(path, call));
      check(own(result.binding) && result.binding.name === name);
      return freezeJson(result);
    },
    async ensure(name, config, call = {}) {
      const path = "/" + input(ConsumerName, name) + "/instance";
      const body = input(ConsumerRequest, {
        consumerVersion: 1, orgId, appId, filter: config?.filter, start: config?.start,
        maxAttempts: config?.maxAttempts ?? limits.defaultAttempts, leaseSeconds: config?.leaseSeconds ?? limits.defaultLeaseSeconds,
      });
      const result = output(registration, await request(path, call, { method: "PUT", body, statuses: [200, 201] }));
      const b = result.binding;
      check(own(b) && b.name === name && b.filter === body.filter && b.maxAttempts === body.maxAttempts && b.leaseSeconds === body.leaseSeconds);
      return freezeJson(result);
    },
  };
}

/** Separate the raw event for the shared inbox digest from its normalized
 * CloudEvents view. No raw transport or lease is exposed to the reducer. */
export function connectConsumer(options: ConsumerOptions) {
  const request = endpoint(options);
  const binding = freezeJson(input(ConsumerBinding, options.binding));
  const path = `/${binding.name}/instance/${binding.id}`;
  const verify = (b: ConsumerBinding) => check(sameBinding(binding, b));

  async function receive(query: PullOptions = {}) {
    const max = boundedInteger(query.max ?? limits.defaultBatch, limits.batch);
    const body = { max, ...(query.leaseSeconds === undefined ? {} : { leaseSeconds: input(leaseSeconds, query.leaseSeconds) }) };
    const maxBytes = Math.min(12 * 1024 * 1024, 32 * 1024 + max * 512 * 1024);
    const raw = await request(path + "/pull", query, { body, maxBytes });
    const batch = output(ConsumerBatch, raw);
    verify(batch.binding);
    check(batch.events.length <= max && isObject(raw) && Array.isArray(raw.events));
    const originals = raw.events.map((row: unknown) => {
      check(isObject(row));
      return row.event;
    });
    return { batch: freezeJson(batch), originals };
  }

  async function settle(
    kind: "ack" | "nack" | "extend", ids: readonly string[], call: CallOptions, extra: Record<string, number> = {},
  ): Promise<LeaseChanges> {
    const selected = input(leases, ids);
    if (!selected.length || !distinct(selected)) throw new AdmetosError("invalid_argument");
    const raw = await request(path + "/" + kind, call, { body: { ids: selected, ...extra } });
    const key = kind === "ack" ? "acked" : kind === "nack" ? "nacked" : "extended";
    check(isObject(raw) && Object.keys(raw).length === 3);
    verify(output(ConsumerBinding, raw.binding));
    const accepted = output(leases, raw[key]), stale = output(leases, raw.stale);
    const all = new Set([...accepted, ...stale]);
    check(accepted.length + stale.length === selected.length && all.size === selected.length && selected.every(id => all.has(id)));
    return { accepted, stale };
  }

  async function replay(suffix: string, call: CallOptions) {
    const result = output(replayed, await request(path + suffix, call, { body: {}, statuses: [202] }));
    verify(result.binding);
    check(distinct(result.redelivered));
    return result.redelivered;
  }

  const client: PullConsumer = {
    binding,
    async status(call = {}) {
      const result = output(status, await request(path, call));
      verify(result.binding);
      return freezeJson(result);
    },
    async pull(query) { return (await receive(query)).batch; },
    ack(ids, call = {}) { return settle("ack", ids, call); },
    async nack(ids, call = {}) {
      const delay = input(delaySeconds, call.delaySeconds ?? 0);
      return settle("nack", ids, call, { delaySeconds: delay });
    },
    async extend(ids, call = {}) {
      const seconds = input(leaseSeconds, call.leaseSeconds ?? binding.leaseSeconds);
      return settle("extend", ids, call, { leaseSeconds: seconds });
    },
    async deadLetters(query = {}) {
      const limit = boundedInteger(query.limit ?? limits.batch, limits.batch);
      const params = new URLSearchParams({ limit: String(limit) });
      const after = query.after === undefined ? undefined : input(failures, query.after);
      if (after !== undefined) params.set("after", after);
      const result = output(page, await request(path + "/dead-letters?" + params, query, { maxBytes: 512 * 1024 }));
      verify(result.binding);
      const rows = result.failures;
      check(rows.length <= limit && distinct(rows.map(r => r.eventId)));
      let seq = after ? Number(after.slice(3)) : 0;
      for (const item of rows) {
        const next = Number(item.id.slice(3));
        check(next > seq && item.attempts <= binding.maxAttempts);
        check(item.type === null || (matchesFilter(binding.filter, item.type) && mayReceiveEvent(binding.appId, item.type)));
        seq = next;
      }
      check(result.next === null || (rows.length === limit && result.next === rows.at(-1)?.id));
      return { failures: rows, next: result.next };
    },
    async redeliver(id, call = {}) {
      return replay("/dead-letters/" + input(failures, id) + "/redeliver", call);
    },
    redeliverBatch(call = {}) { return replay("/redeliver", call); },
    async remove(call = {}) {
      const result = output(removed, await request(path, call, { method: "DELETE" }));
      verify(result.removed);
    },
  };
  return { client: Object.freeze(client), receive };
}

export function pullConsumer(options: ConsumerOptions): PullConsumer {
  return connectConsumer(options).client;
}
