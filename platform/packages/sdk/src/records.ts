import { Stored, Operation } from "./local-rows.js";
import * as z from "zod";
import {
  GrantRevision, OperationKey, PREPARED_OPERATION_PREFIX, PreparedOperationKey, RecordReceipt, RECORD_VIEW_SCHEMA,
  argumentsHash, parseUrn, preparedOperationKey,
} from "@admetos/contracts";
import { ToolRefusal, type ToolContext } from "./app.js";
import { freezeJson, validateShape, type Application } from "./definition.js";
import { noteCommit } from "./effects.js";
import { personReceipts } from "./erasure.js";
import { eventId } from "./events.js";
import { address, type RecordAddress } from "./geometry.js";
import { objectEvent } from "./objects.js";
import { project, advanceView, viewEvent, type PublishView } from "./record-views.js";
import { bindRequest } from "./receipts.js";
import { retirementKey, retirementQueue } from "./retirement.js";
import { enqueue } from "./queue.js";
import { StoreFull, storeKey, type AtomicStore, type StoreReader, type Transaction } from "./storage.js";

export { RecordReceipt, OperationKey, GrantRevision, PreparedOperationKey };
export type { PublishView };
export { RECORD_VIEW_SCHEMA, type RecordProjection } from "@admetos/contracts";
export { retireReceipts, type RetirementOptions } from "./retirement.js";
export type { HoldInspection, ContinuationReview, ContinueOptions, Continuation, ReceiptReader } from "./continuations.js";
export { commitLog, type Attempt, type Submission, type SubmitOptions, type CommitLogOptions } from "./attempts.js";
export { expectCommit, compareReceipt, type ExpectedCommit, type ReceiptComparison, type CommitScope } from "./receipts.js";

export interface Snapshot<T> {
  readonly version: number;
  readonly etag: string;
  /** Null at version zero means absent. At a later version it is a tombstone. */
  readonly value: T | null;
}

export interface RecordOptions<S extends z.ZodObject> {
  app: Application;
  kind: string;
  schema: S;
  /** Mismatching persisted schema versions stop access. Migrate at the owner before changing this. */
  schemaVersion: number;
  /** Select one local transaction owner. A network hop belongs before the transaction. */
  store: AtomicStore | ((address: RecordAddress) => AtomicStore);
  /** Read the effective local grant inside this transaction, including principal and target access. */
  current(tx: StoreReader, ctx: ToolContext): GrantRevision | null;
  /** Manifest save verb. Sends only a version unless publishView is set. */
  event?: string;
  /** Opt into complete views. Declare the save and deleted verbs with RECORD_VIEW_SCHEMA. */
  publishView?: PublishView<z.output<S>>;
  /** Only prepared operations may retire. Omit for permanent retention. Run retireReceipts explicitly. */
  retainPreparedForMs?: number;
  /** Commit and delivery schedule clock. Credential expiry always uses the system clock. */
  now?: () => number;
}

export interface RecordCollection<T> {
  read(ctx: ToolContext): Snapshot<T>;
  /** Read the current version and mint a unique operation key bound to this position and caller. */
  prepare(ctx: ToolContext): Promise<Snapshot<T> & { operationKey: PreparedOperationKey }>;
  /** Every change names an expected version, including create (0) and deletion (null). */
  change(ctx: ToolContext, expectedVersion: number, value: T | null): Promise<RecordReceipt>;
  /** Reconcile by operation key using a fresh, authorized read of this subject by this principal. */
  receipt(ctx: ToolContext, key: string): RecordReceipt | null;
}

export function recordEtag(version: number): string {
  if (!Number.isSafeInteger(version) || version < 0) throw new RangeError("Expected a record version");
  return '"admetos-v1-' + version + '"';
}

export function sameGrant(a: GrantRevision, b: GrantRevision | null): boolean {
  return !!b && a.installationId === b.installationId && a.revision === b.revision;
}

function checkActive(ctx: ToolContext) {
  ctx.signal.throwIfAborted();
  if (!Number.isSafeInteger(ctx.principal.expiresAt) || Date.now() >= ctx.principal.expiresAt * 1000) throw new ToolRefusal("forbidden");
}

function operationKeys(ctx: ToolContext, key: string | undefined) {
  const parsed = OperationKey.safeParse(key);
  if (!parsed.success) throw new ToolRefusal("idempotency_key_required");
  const operation = parsed.data;
  return { operation, opKey: storeKey("operation", ctx.route.orgId, ctx.route.subject,
    ctx.principal.kind, ctx.principal.id, operation) };
}

function positionKey(ctx: ToolContext, expectedVersion: number, nonce: string) {
  return preparedOperationKey({
    orgId: ctx.route.orgId, subject: ctx.route.subject, grant: ctx.grant, expectedVersion, nonce,
    principal: { kind: ctx.principal.kind, id: ctx.principal.id },
  });
}

/**
 * One record, one serializable commit. Keep versions and tombstones monotone.
 * Resolve uncertainty with receipt() before making another decision.
 */
export function records<S extends z.ZodObject>(options: RecordOptions<S>): RecordCollection<z.output<S>> {
  const { app, kind, schema, schemaVersion, current, store, event, publishView, now: clock = Date.now } = options;
  const manifest = app.manifest;
  const retention = options.retainPreparedForMs;
  if (retention !== undefined && (!Number.isSafeInteger(retention) || retention < 1)) {
    throw new RangeError("Expected a positive prepared receipt retention in milliseconds");
  }
  const declared = manifest.objects.find((o) => o.kind === kind);
  if (!declared) throw new TypeError("Expected a declared object kind");
  const universal = declared.is;
  if (!Number.isSafeInteger(schemaVersion) || schemaVersion < 1) throw new RangeError("Expected a positive schema version");
  if (typeof current !== "function") throw new TypeError("Expected a transactional access check");
  const declaration = (verb: string) => manifest.events.publishes.find(
    (p) => p.type === `com.admetos.${manifest.id}.${kind}.${verb}`);
  if (event !== undefined && !declaration(event)) throw new TypeError("Declare the record event in the manifest");
  if (publishView !== undefined) {
    if (typeof publishView !== "function" || !event || event === "deleted" ||
        declaration(event)?.schema !== RECORD_VIEW_SCHEMA || declaration("deleted")?.schema !== RECORD_VIEW_SCHEMA) {
      throw new TypeError("Declare the save and deleted record view schemas");
    }
  } else if (event && declaration(event)?.schema === RECORD_VIEW_SCHEMA) {
    throw new TypeError("A record view event requires publishView");
  }
  type Value = z.output<S>;

  function transaction<T>(ctx: ToolContext, work: (tx: Transaction, key: string, id: string) => T): T {
    checkActive(ctx);
    const { orgId, subject } = ctx.route;
    const target = parseUrn(subject);
    const tool = Object.hasOwn(app.tools, ctx.action.tool) ? app.tools[ctx.action.tool] : undefined;
    if (ctx.appId !== manifest.id || ctx.action.app !== manifest.id || ctx.principal.org.id !== orgId ||
        ctx.action.target !== subject || target?.app !== manifest.id || target.kind !== kind ||
        !tool || ctx.action.effect !== tool.policy.effect || !tool.policy.target ||
        (ctx.principal.kind === "agent" && !tool.agents) || !tool.scopes.every((s) => ctx.principal.scopes.includes(s))) {
      throw new ToolRefusal("forbidden");
    }
    const point = address(orgId, subject);
    if (point.home !== ctx.route.home) throw new ToolRefusal("forbidden");
    const owner = typeof store === "function" ? store(point) : store;
    try {
      return owner.transaction((tx) => {
        const live = GrantRevision.safeParse(current(tx, ctx));
        if (!live.success || !sameGrant(ctx.grant, live.data)) throw new ToolRefusal("forbidden");
        checkActive(ctx);
        const result = work(tx, storeKey("record", orgId, subject, ctx.grant.installationId), target.id);
        checkActive(ctx);
        return result;
      });
    } catch (err) {
      if (err instanceof StoreFull) throw new ToolRefusal("capacity_exhausted");
      throw err;
    }
  }

  function readStored(tx: StoreReader, key: string): { snapshot: Snapshot<Value>; viewRevision?: number } {
    const raw = tx.get(key);
    if (raw === undefined) return { snapshot: { version: 0, etag: recordEtag(0), value: null } };
    const state = Stored.parse(JSON.parse(raw));
    if (state.schemaVersion !== schemaVersion) throw new Error("Stored schema version requires migration");
    const value = state.value === null ? null : validateShape(schema, state.value);
    if (value === undefined) throw new Error("Stored value does not match the schema");
    return {
      snapshot: { version: state.version, etag: recordEtag(state.version), value: value as Value | null },
      viewRevision: state.viewRevision,
    };
  }

  function read(ctx: ToolContext) {
    if (ctx.action.effect !== "read") throw new ToolRefusal("forbidden");
    return transaction(ctx, (tx, key) => readStored(tx, key).snapshot);
  }

  return {
    read,
    async prepare(ctx) {
      const snapshot = read(ctx);
      const operationKey = await positionKey(ctx, snapshot.version, crypto.randomUUID().replaceAll("-", ""));
      checkActive(ctx);
      return { ...snapshot, operationKey };
    },
    receipt(ctx, key) {
      if (ctx.action.effect !== "read") throw new ToolRefusal("forbidden");
      return transaction(ctx, (tx) => {
        const raw = tx.get(operationKeys(ctx, key).opKey);
        if (raw === undefined) return null;
        const saved = Operation.parse(JSON.parse(raw));
        return sameGrant(ctx.grant, saved.grant) ? freezeJson(saved.receipt) : null;
      });
    },
    async change(ctx, expectedVersion, value) {
      if (ctx.action.effect === "read" || ctx.action.effect === "external" ||
          (value === null && ctx.action.effect !== "destructive")) throw new ToolRefusal("forbidden");
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0 ||
          expectedVersion === Number.MAX_SAFE_INTEGER) throw new ToolRefusal("invalid_argument");
      checkActive(ctx);
      const { operation, opKey } = operationKeys(ctx, ctx.idempotencyKey);
      const next = value === null ? null : validateShape(schema, value);
      if (next === undefined) throw new ToolRefusal("invalid_argument");
      const view = publishView && project(publishView, next as Value | null, universal, ctx.route.orgId, ctx.route.subject);
      const prepared = operation.startsWith(PREPARED_OPERATION_PREFIX);
      if (prepared) {
        if (!PreparedOperationKey.safeParse(operation).success) throw new ToolRefusal("invalid_argument");
        // This check is mandatory even on writers with cleanup disabled. It
        // precedes the lookup so a retired key cannot enter a new position.
        const nonce = operation.slice(PREPARED_OPERATION_PREFIX.length, PREPARED_OPERATION_PREFIX.length + 32);
        if (await positionKey(ctx, expectedVersion, nonce) !== operation) throw new ToolRefusal("conflict");
      }
      const version = expectedVersion + 1;
      const serialized = JSON.stringify({ schemaVersion, version, value: next });
      if (new TextEncoder().encode(serialized).length > 256 * 1024) throw new ToolRefusal("invalid_argument");
      // Compute the fingerprint before taking a writer lock. Nothing awaits inside the commit.
      const principal = { kind: ctx.principal.kind, id: ctx.principal.id };
      const binding = await bindRequest({
        orgId: ctx.route.orgId, subject: ctx.route.subject, tool: ctx.action.tool, principal,
        argumentsHash: ctx.action.argumentsHash, version,
      }, operation, ctx.ifMatch);
      const intent = await argumentsHash({
        requestHash: binding.requestHash, schemaVersion, event: event ?? null, value: next, ...(view ? { view } : {}),
      });
      const committed = transaction(ctx, (tx, key, id) => {
        const previous = tx.get(opKey);
        if (previous !== undefined) {
          const saved = Operation.parse(JSON.parse(previous));
          if (!sameGrant(ctx.grant, saved.grant) || saved.intent !== intent) throw new ToolRefusal("conflict");
          return freezeJson(saved.receipt);
        }
        const { snapshot: before, viewRevision: priorView } = readStored(tx, key);
        if (expectedVersion !== before.version || (ctx.ifMatch !== undefined && ctx.ifMatch !== before.etag)) {
          throw new ToolRefusal("precondition_failed");
        }
        if (value === null && before.value === null) throw new ToolRefusal("not_found");
        const now = clock();
        const committedAt = new Date(now).toISOString();
        const receipt = RecordReceipt.parse({
          receiptVersion: 1, id: "rec_" + eventId(now), ...binding, committedAt,
          ...(event ? { eventId: eventId(now) } : {}),
        });
        const viewRevision = advanceView(tx, ctx.route.orgId, ctx.route.subject, ctx.grant.installationId,
          version, priorView, !!view);
        if (viewRevision !== undefined) {
          const published = JSON.stringify({ schemaVersion, version, value: next, viewRevision });
          if (new TextEncoder().encode(published).length > 256 * 1024) throw new ToolRefusal("invalid_argument");
          tx.put(key, published);
        } else tx.put(key, serialized);
        let retireAt: number | undefined;
        let index = principal.kind === "person"
          ? { queue: personReceipts(ctx.appId, ctx.route.orgId, principal.id), at: 0 } : undefined;
        if (prepared && retention !== undefined) {
          retireAt = now + retention;
          if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(retireAt)) {
            throw new RangeError("Invalid receipt retirement time");
          }
          const schedule = { queue: retirementQueue(ctx.appId), at: retireAt };
          if (principal.kind === "agent") index = schedule;
          else tx.put(retirementKey(ctx.route.orgId, ctx.route.subject, principal.id, operation),
            JSON.stringify({ id: receipt.id, at: retireAt }), schedule);
        }
        tx.put(opKey, JSON.stringify({ grant: ctx.grant, intent, receipt, retireAt }), index);
        if (event && receipt.eventId) {
          // A later process announces the app's durable version, without impersonating
          // a user or retaining their bearer. Name an initiating agent explicitly.
          const envelope = view && viewRevision !== undefined ? viewEvent(
            manifest.id, kind, event, view, viewRevision, version,
            { orgid: ctx.route.orgId, subject: ctx.route.subject, time: committedAt, traceparent: ctx.traceparent, id: receipt.eventId },
            principal.kind === "agent" ? principal.id : undefined,
          ) : objectEvent({
            app: manifest.id, kind, id, verb: event, orgid: ctx.route.orgId,
            actor: { type: "system", id: manifest.id }, eventId: receipt.eventId,
            time: committedAt, traceparent: ctx.traceparent,
            data: { version, ...(principal.kind === "agent" ? { agentId: principal.id } : {}) },
          });
          enqueue(tx, manifest.id, envelope, ctx.grant, now);
        }
        return freezeJson(receipt);
      });
      noteCommit(ctx.signal);
      return committed;
    },
  };
}
