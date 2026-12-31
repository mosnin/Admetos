import { GrantRevision, OperationKey, parseUrn } from "@admetos/contracts";
import { ToolRefusal, type ToolContext } from "./app.js";
import { freezeJson, validateShape, type Application, type OutputOf, type ToolDefinitions } from "./definition.js";
import { address, type RecordAddress } from "./geometry.js";
import { StoreFull, type AtomicStore, type StoreReader } from "./storage.js";
import { boundedInteger } from "./transport.js";

/** Return these exact fields from the source, even when the public view is smaller. */
export interface ReadKey {
  readonly orgId: string;
  readonly installationId: string;
  readonly urn: string;
}

export interface GroupReadOptions<T extends ToolDefinitions, K extends keyof T & string, Row extends ReadKey> {
  app: Application<T>;
  /** One read tool, taking just its required target and returning a common view including urn. */
  tool: K;
  kind: string;
  /** Resolve at capture, using the exact address. Only the local owner may serve. */
  store: AtomicStore | ((point: RecordAddress) => AtomicStore);
  /** Decide for this one caller and action. Null refuses. Synchronous and read-only. */
  current(tx: StoreReader, ctx: ToolContext): GrantRevision | null;
  /** A common observation for all permitted readers. Null means no record. No caller-specific fields. */
  load(tx: StoreReader, key: ReadKey): Row | null;
  /** Pure synchronous projection. Include the exact urn. Never issue keys, capabilities or receipts. */
  project(row: Readonly<Row>): OutputOf<T[K]>;
  /** Total callers waiting and inside transactions, 1–4096. Separate from upstream admission. */
  capacity: number;
  /** Callers per capture, 1–32, up to capacity. Defaults to the smaller of 16 and capacity. */
  size?: number;
  /** Microtask (0) or timer (1–10 ms). A full group always schedules the next microtask. */
  waitMs: number;
}

export interface ReadGroup<Answer> {
  /** Install directly as the handler in serveApp. Never accept a context from the wire. */
  read(ctx: ToolContext): Promise<Answer>;
  stats(): Readonly<{ waiting: number; groups: number; inFlight: number; closed: boolean }>;
  /** Refuse new calls, stop waiting and suppress results still in progress. */
  close(): void;
}

function sync<T>(value: T): T {
  if (value && typeof (value as { then?: unknown }).then === "function") {
    void Promise.resolve(value).catch(() => {});
    throw new TypeError("A grouped read requires synchronous callbacks");
  }
  return value;
}

function requiredString(schema: Record<string, unknown>, name: string) {
  const fields = schema.properties as Record<string, { type?: string }>;
  return Array.isArray(schema.required) && schema.required.includes(name) && fields[name]?.type === "string";
}

function busy() { return new ToolRefusal("capacity_exhausted"); }
function forbidden() { return new ToolRefusal("forbidden"); }
function aborted() { return new DOMException("Read aborted", "AbortError"); }

/**
 * One optional, bounded queue per tool at one owner. Every call still goes
 * through authentication, admission, authorization and an independent check
 * in the transaction. Nothing observed here is available to a later group.
 */
export function groupReads<T extends ToolDefinitions, K extends keyof T & string, Row extends ReadKey>(
  options: GroupReadOptions<T, K, Row>,
): ReadGroup<OutputOf<T[K]>> {
  const { app, tool, kind, store, current, load, project, waitMs } = options;
  const capacity = boundedInteger(options.capacity, 4096);
  const limit = Math.min(capacity, 32);
  const size = options.size === undefined ? Math.min(capacity, 16) : boundedInteger(options.size, limit);
  if (waitMs !== 0) boundedInteger(waitMs, 10);

  const id = app.manifest.id;
  const spec = Object.hasOwn(app.tools, tool) ? app.tools[tool] : undefined;
  const entry = app.catalog.find((item) => item.name === tool);
  const arg = spec?.policy.target?.argument;
  if (!app.manifest.objects.some((o) => o.kind === kind) || !entry || !arg || !spec ||
      spec.policy.effect !== "read" || spec.policy.credential || spec.policy.irreversible ||
      spec.acceptsIfMatch || Object.keys(spec.input.shape).length !== 1 ||
      !requiredString(entry.inputSchema, arg) || !requiredString(entry.outputSchema, "urn")) {
    throw new TypeError("Expected a single-target read tool with an exact urn in its answer");
  }
  if ((typeof store !== "function" && typeof store?.transaction !== "function") ||
      [current, load, project].some((fn) => typeof fn !== "function")) {
    throw new TypeError("Expected one owner, an access check, a load and a projection");
  }

  const { agents, scopes, output } = spec;
  type Answer = OutputOf<T[K]>;
  type Caller = { ctx: ToolContext; resolve(answer: Answer): void; reject(reason: Error): void; cancel(): void };
  type Group = {
    name: string; point: RecordAddress; key: ReadKey; callers: Set<Caller>;
    timer?: ReturnType<typeof setTimeout>;
  };
  const open = new Map<string, Group>();
  const pending = new Set<Group>();
  const ready = new Set<Group>();
  let scheduled = false, waiting = 0, inFlight = 0, closed = false;

  function detach(g: Group) {
    if (open.get(g.name) === g) open.delete(g.name);
    if (g.timer !== undefined) clearTimeout(g.timer);
    pending.delete(g);
    ready.delete(g);
    waiting -= g.callers.size;
    for (const caller of g.callers) caller.ctx.signal.removeEventListener("abort", caller.cancel);
  }

  function stopped(ctx: ToolContext) {
    if (ctx.signal.aborted) return aborted();
    if (closed) return busy();
    if (!Number.isSafeInteger(ctx.principal.expiresAt) || Date.now() >= ctx.principal.expiresAt * 1000) {
      return forbidden();
    }
  }

  function observe(g: Group, tx: StoreReader, denied: Set<Caller>) {
    const view: StoreReader = Object.freeze({ get: tx.get.bind(tx), due: tx.due.bind(tx) });
    const allowed = new Set<Caller>();
    for (const caller of g.callers) {
      const { ctx } = caller;
      if (stopped(ctx)) continue;
      const live = GrantRevision.safeParse(sync(current(view, ctx)));
      if (live.success && live.data.installationId === ctx.grant.installationId &&
          live.data.revision === ctx.grant.revision) allowed.add(caller);
      else denied.add(caller);
    }
    // One check can outlive another caller's permission window. No load if everybody left.
    for (const caller of allowed) if (stopped(caller.ctx)) allowed.delete(caller);
    if (!allowed.size) return { allowed, answer: null };
    const row = sync(load(view, g.key));
    if (row === null) return { allowed, answer: null };
    if (row.orgId !== g.key.orgId || row.installationId !== g.key.installationId || row.urn !== g.key.urn) {
      throw new Error("Inconsistent source identity");
    }
    const value = validateShape(output, sync(project(row)));
    if (!value || value.urn !== g.key.urn) throw new Error("Inconsistent product view");
    return { allowed, answer: freezeJson(structuredClone(value)) as Answer };
  }

  function capture(g: Group) {
    if (!pending.has(g)) return;
    detach(g);
    inFlight += g.callers.size;
    let result: ReturnType<typeof observe> | undefined;
    let full = false, active = true, attempts = 0;
    const denied = new Set<Caller>();
    try {
      if ([...g.callers].some(({ ctx }) => !stopped(ctx))) {
        const owner = typeof store === "function" ? sync(store(g.point)) : store;
        const observation = sync(owner.transaction((tx) => {
          if (!active || ++attempts !== 1) throw new Error("Expected a single active transaction");
          return observe(g, tx, denied);
        }));
        if (attempts === 1) result = observation;
      }
    } catch (err) {
      // A shared failure is not another caller's refusal, exception, or data.
      full = err instanceof StoreFull;
    } finally {
      active = false;
      inFlight -= g.callers.size;
    }
    // Only a successful return from the owner can deliver a value.
    for (const caller of g.callers) {
      const error = stopped(caller.ctx);
      if (error) caller.reject(error);
      else if (denied.has(caller)) caller.reject(forbidden());
      else if (!result) caller.reject(full ? busy() : new Error("Grouped read failed"));
      else if (!result.allowed.has(caller)) caller.reject(forbidden());
      else if (result.answer === null) caller.reject(new ToolRefusal("not_found"));
      else caller.resolve(result.answer);
    }
  }

  function schedule(g: Group) {
    if (g.callers.size < size && waitMs > 0) {
      g.timer ??= setTimeout(() => capture(g), waitMs);
      return;
    }
    if (g.callers.size === size) open.delete(g.name);
    if (g.timer !== undefined) clearTimeout(g.timer);
    ready.add(g);
    // One outstanding task even if a stream of queued callers cancels before it runs.
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      const groups = [...ready];
      ready.clear();
      for (const group of groups) capture(group);
    });
  }

  async function read(request: ToolContext) {
    if (closed || waiting + inFlight >= capacity) throw busy();
    // The service supplies frozen contexts. Detach data even when a host wraps a handler.
    const { action, grant, route, principal } = freezeJson(structuredClone({
      action: request.action, grant: request.grant, route: request.route, principal: request.principal,
    }));
    const ctx = Object.freeze({ ...request, action, grant, route, principal });
    const error = stopped(ctx);
    if (error) throw error;
    const { orgId, subject } = route;
    const target = parseUrn(subject);
    if (ctx.appId !== id || action.app !== id || action.tool !== tool || action.effect !== "read" ||
        action.declared !== true || action.irreversible !== false || ctx.ifMatch !== undefined ||
        (ctx.idempotencyKey !== undefined && !OperationKey.safeParse(ctx.idempotencyKey).success) ||
        ctx.reportAsAgent !== undefined || principal.org.id !== orgId ||
        action.target !== subject || target?.app !== id || target.kind !== kind ||
        !(principal.kind === "person" || (principal.kind === "agent" && agents === true)) ||
        !scopes.every((scope) => principal.scopes.includes(scope)) || !GrantRevision.safeParse(grant).success) {
      throw forbidden();
    }
    const point = address(orgId, subject);
    if (point.home !== route.home) throw forbidden();
    const key = Object.freeze({ orgId, installationId: grant.installationId, urn: subject });
    // An agent's attempt key stays on its own context for current(). The product
    // must be a pure observation that never creates or looks up a receipt.
    const name = JSON.stringify([orgId, subject, grant.installationId, grant.revision]);
    if (closed || waiting + inFlight >= capacity) throw busy();
    const group: Group = open.get(name) ?? { name, point, key, callers: new Set() };
    return new Promise<Answer>((resolve, reject) => {
      const caller = { ctx, resolve, reject, cancel() {
        if (!pending.has(group) || !group.callers.delete(caller)) return;
        ctx.signal.removeEventListener("abort", caller.cancel);
        waiting--;
        if (!group.callers.size) detach(group);
        reject(aborted());
      } };
      ctx.signal.addEventListener("abort", caller.cancel, { once: true });
      open.set(name, group);
      pending.add(group);
      group.callers.add(caller);
      waiting++;
      if (ctx.signal.aborted) caller.cancel();
      else schedule(group);
    });
  }

  return Object.freeze({
    read,
    stats: () => Object.freeze({ waiting, groups: pending.size, inFlight, closed }),
    close() {
      closed = true;
      for (const group of pending) {
        detach(group);
        for (const caller of group.callers) caller.reject(busy());
      }
    },
  });
}
