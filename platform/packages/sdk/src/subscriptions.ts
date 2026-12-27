import * as z from "zod";
import {
  AppManifest, GrantRevision, InstallationLifetime, WebhookBinding, WebhookId, WebhookPreparation, WebhookRequest,
  WebhookStatus, WebhookTarget, canonicalJson, filtersForEventType, manifestProblems, matchesFilter,
} from "@admetos/contracts";
import { freezeJson } from "./json.js";
import type { InboxOptions } from "./inbox.js";
import { synchronous } from "./inbox-reduction.js";
import { checkWebhookEndpoint } from "./ssrf.js";
import type { AtomicStore, StoreReader } from "./storage.js";
import {
  AdmetosError, deadline, encodeJson, requestJson, serviceBase, type CallOptions, type ClientOptions,
} from "./transport.js";

export type { WebhookBinding, WebhookStatus, WebhookTarget } from "@admetos/contracts";
export { AdmetosError, type CallOptions } from "./transport.js";

export interface WebhookAuthority {
  /** The app's own grant, including its local revision and lifetime. */
  grant: GrantRevision;
  /** The Accounts installation id and generation from a trusted observation. */
  installation: InstallationLifetime;
}

export interface WebhookReference {
  orgId: string;
  appId: string;
  id: string;
}

/** Private host data. Never send to a model, a log or an ordinary product store. */
export interface WebhookKey {
  readonly binding: WebhookBinding;
  readonly grant: GrantRevision;
  readonly secret: string;
}

export interface WebhookVault {
  /** Atomically retain the entire entry without replacing another key.
   * Resolve only after all intended receivers can read it. */
  save(entry: WebhookKey, signal: AbortSignal): void | Promise<void>;
  /** Read exactly this workspace, app and subscription. Treat the selector as untrusted. */
  read(ref: WebhookReference, signal: AbortSignal): WebhookKey | null | Promise<WebhookKey | null>;
}

export interface WebhookOptions extends ClientOptions {
  orgId: string;
  manifest: AppManifest;
  store: AtomicStore;
  /** Usually lifecycle(app).webhookAuthority. Called synchronously in this store's transaction. */
  current(tx: StoreReader, orgId: string): WebhookAuthority | null;
  vault: WebhookVault;
  baseUrl?: string;
}

export type PreparedWebhook = Extract<WebhookStatus, {state: "prepared"}>;
export type ActivatedWebhook = Extract<WebhookStatus, {state: "active" | "paused"}>;

export interface WebhookRegistry {
  /** A new, inactive registration. Its key is retained privately before this returns. */
  prepare(target: WebhookTarget, call?: CallOptions): Promise<PreparedWebhook>;
  /** Observe the exact same binding, including after a lost activation reply. */
  inspect(binding: WebhookBinding, call?: CallOptions): Promise<WebhookStatus>;
  /** Repeating for the same id cannot create another subscription or enable a disabled one. */
  activate(binding: WebhookBinding, call?: CallOptions): Promise<ActivatedWebhook>;
  /** Cancel a preparation or retire a live registration. The host controls key erasure. */
  retire(binding: WebhookBinding, call?: CallOptions): Promise<void>;
}

const authority = z.strictObject({ grant: GrantRevision, installation: InstallationLifetime });
const key = z.strictObject({ binding: WebhookBinding, grant: GrantRevision, secret: WebhookPreparation.shape.secret });
const retired = z.strictObject({ retired: WebhookBinding });

function exact(a: unknown, b: unknown) { return canonicalJson(a) === canonicalJson(b); }

function input<T>(schema: z.ZodType<T>, value: unknown): T {
  // Refuse accessors and non-JSON fields before an outgoing object reaches the transport.
  encodeJson(value, 16 * 1024);
  const result = schema.safeParse(value);
  if (!result.success) throw new AdmetosError("invalid_argument");
  return freezeJson(result.data);
}

function output<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new AdmetosError("invalid_response", true);
  return result.data;
}

function declarations(manifest: AppManifest) {
  const parsed = AppManifest.safeParse(manifest);
  if (!parsed.success || manifestProblems(parsed.data).length || !parsed.data.auth.scopes.includes("events:subscribe")) {
    throw new AdmetosError("invalid_argument");
  }
  const { id, events } = parsed.data;
  const declared = new Set(events.subscribes.filter(t => checkWebhookEndpoint(t.endpoint).ok).map(canonicalJson));
  const permits = ({ filter, endpoint, quiet }: WebhookTarget) =>
    declared.has(canonicalJson({ filter, endpoint, ...(quiet && { quiet }) }));
  return { appId: id, permits, targets: events.subscribes };
}

async function readKey(vault: Pick<WebhookVault, "read">, { orgId, appId, id }: WebhookReference, signal: AbortSignal) {
  const raw = await vault.read(Object.freeze({ orgId, appId, id }), signal);
  signal.throwIfAborted();
  if (raw === null) return null;
  const row = key.safeParse(raw);
  if (!row.success || row.data.binding.appId !== appId || row.data.binding.orgId !== orgId || row.data.binding.id !== id) {
    throw new AdmetosError("unavailable");
  }
  return row.data;
}

/** At most one private key read. The inbox authenticates the raw body and
 * checks the local lifetime again in its reduction transaction. */
export function webhookLookup(options: {
  manifest: AppManifest;
  endpoint: string;
  vault: Pick<WebhookVault, "read">;
}): InboxOptions["lookup"] {
  const { appId, targets, permits } = declarations(options.manifest);
  const { endpoint, vault } = options;
  const allowed = targets.filter(t => t.endpoint === endpoint && permits(t));
  if (!allowed.length) throw new AdmetosError("invalid_argument");
  const filters = new Set(allowed.map(t => t.filter));
  return async ({ orgId, type, subscriptionId: id, signal }) => {
    if (!id || !WebhookId.safeParse(id).success || !orgId || orgId.length > 128 || type.length > 200) return null;
    const names = filtersForEventType(type);
    if (names ? !names.some(name => filters.has(name)) : !allowed.some(t => matchesFilter(t.filter, type))) return null;
    const entry = await readKey(vault, { orgId, appId, id }, signal);
    if (!entry || entry.binding.endpoint !== endpoint || !permits(entry.binding) || !matchesFilter(entry.binding.filter, type)) return null;
    return { subscriptionId: id, appId, endpoint, installationId: entry.grant.installationId, orgId, filter: entry.binding.filter, secret: entry.secret };
  };
}

type Request = (path: string, status: number, body?: unknown, beforeSend?: WebhookAuthority) => Promise<unknown>;

/** Provision only from a trusted backend with direct app credentials. Public
 * results never contain the signing key. No write is automatically retried. */
export function webhookRegistry(options: WebhookOptions): WebhookRegistry {
  const { orgId, vault, store, current, token, onRequest, fetch: transport = fetch, timeoutMs = 10_000 } = options;
  const { appId, permits } = declarations(options.manifest);
  const base = serviceBase(options.baseUrl ?? "https://events.admetos.org") + "/v1/webhooks/";
  if (!orgId || typeof orgId !== "string" || orgId.length > 128) throw new AdmetosError("invalid_argument");

  function bind(value: unknown) {
    const binding = input(WebhookBinding, value);
    if (binding.appId !== appId || binding.orgId !== orgId) throw new AdmetosError("invalid_argument");
    return binding;
  }

  function observe(expected?: WebhookAuthority) {
    const result = store.transaction(tx => authority.safeParse(synchronous(current(tx, orgId))));
    if (!result.success || expected && !exact(result.data, expected)) throw new AdmetosError("forbidden");
    return freezeJson(result.data);
  }

  async function run<T>(call: CallOptions, work: (request: Request, signal: AbortSignal) => Promise<T>) {
    const ms = call.timeoutMs ?? timeoutMs, traceparent = call.traceparent;
    let sent = false;
    try {
      return await deadline(ms, call.signal, async signal => {
        const request: Request = (path, status, body, expected) => requestJson({
          token, onRequest,
          fetch(url, init) {
            signal.throwIfAborted();
            if (expected) observe(expected);
            sent = true;
            return transport(url, init);
          },
        }, {
          url: base + path, operation: "events", signal, traceparent, timeoutMs: ms,
          statuses: [status], body: body === undefined ? undefined : encodeJson(body, 16 * 1024), maxBytes: 32 * 1024,
        });
        return work(request, signal);
      });
    } catch (error) {
      if (error instanceof AdmetosError) throw new AdmetosError(error.code, sent, error.status, error.retryAfterMs, error.traceId);
      throw new AdmetosError("unavailable", sent);
    }
  }

  async function retained(binding: WebhookBinding, signal: AbortSignal) {
    const stored = await readKey(vault, binding, signal);
    if (!stored || !exact(stored.binding, binding)) throw new AdmetosError("precondition_failed");
    return stored;
  }

  function status(value: unknown, binding: WebhookBinding) {
    const result = output(WebhookStatus, value);
    if (!exact(result.binding, binding)) throw new AdmetosError("invalid_response", true);
    return freezeJson(result);
  }

  return {
    prepare(target, call = {}) {
      return run(call, async (request, signal) => {
        const declared = input(WebhookTarget, target);
        if (!permits(declared)) throw new AdmetosError("invalid_argument");
        const intended = input(WebhookRequest, { ...declared, webhookVersion: 1, orgId, appId });
        const expected = observe();
        const reply = output(WebhookPreparation, await request("prepare", 201, intended, expected));
        const { secret, ...publicPart } = reply;
        const { id, createdAt, installation, ...received } = reply.binding;
        if (!exact(received, intended) || !exact(installation, expected.installation)) {
          throw new AdmetosError("invalid_response", true);
        }
        signal.throwIfAborted();
        observe(expected);
        const entry = freezeJson({ binding: reply.binding, grant: expected.grant, secret });
        await vault.save(entry, signal);
        signal.throwIfAborted();
        const saved = await retained(reply.binding, signal);
        if (!exact(saved.grant, expected.grant) || saved.secret !== secret) throw new AdmetosError("precondition_failed");
        observe(expected);
        return freezeJson(publicPart);
      });
    },
    inspect(value, call = {}) {
      return run(call, async request => {
        const binding = bind(value);
        return status(await request(binding.id, 200), binding);
      });
    },
    activate(value, call = {}) {
      return run(call, async (request, signal) => {
        const binding = bind(value);
        if (!permits(binding)) throw new AdmetosError("invalid_argument");
        const expected = observe();
        if (!exact(expected.installation, binding.installation)) throw new AdmetosError("forbidden");
        const saved = await retained(binding, signal);
        if (!exact(expected.grant, saved.grant)) throw new AdmetosError("forbidden");
        observe(expected);
        const result = status(await request(binding.id + "/activate", 200, binding, expected), binding);
        if (result.state !== "active" && result.state !== "paused") throw new AdmetosError("invalid_response", true);
        observe(expected);
        return result;
      });
    },
    retire(value, call = {}) {
      return run(call, async request => {
        const binding = bind(value);
        const response = output(retired, await request(binding.id + "/retire", 200, binding));
        if (!exact(response.retired, binding)) throw new AdmetosError("invalid_response", true);
      });
    },
  };
}
