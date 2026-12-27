import { readJson, record } from "@admetos/sdk/mcp-wire";
import type { ConnectionStatus, ConnectionsProvider, ProviderExecution, ToolSchema } from "@admetos/contracts";

/**
 * The Composio adapter: the only file that knows Composio's API. REST over
 * the v3.1 API with `x-api-key`, no SDK. Every call has a deadline. Composio
 * keeps the OAuth tokens; nothing here reads, stores or returns them: an
 * account is reduced to its id, toolkit and status, and the `state` field
 * Composio returns (which can hold credential material) is never read.
 */
export const COMPOSIO_DEFAULT_BASE_URL = "https://backend.composio.dev/api/v3.1";
const DEADLINE_MS = 20_000;
const MAX_TOOLS = 200;

export interface ComposioOptions {
  apiKey: string;
  baseUrl?: string;
  /** Toolkit slug to Composio auth config id (`COMPOSIO_AUTH_CONFIGS`). A toolkit without one cannot be connected. */
  authConfigs: Record<string, string>;
  fetch?: typeof fetch;
}

export class ProviderConfigError extends Error {}
export class ProviderUnavailableError extends Error {}

/** Composio's account status, mapped to ours. Anything unknown is `failed`, never `active`. */
export function composioStatus(status: unknown): ConnectionStatus {
  switch (status) {
    case "ACTIVE":
      return "active";
    case "INITIALIZING":
    case "INITIATED":
      return "pending";
    default:
      return "failed";
  }
}

/**
 * A charge as Composio reports it: an exact USD decimal string. Rounded up to
 * the micro-dollar, so the wallet never takes less than was spent. Undefined
 * when absent or unreadable.
 */
export function chargeMicros(charge: unknown): number | undefined {
  if (!charge || typeof charge !== "object") return undefined;
  const { amount, currency } = charge as { amount?: unknown; currency?: unknown };
  if (currency !== undefined && currency !== "USD") return undefined;
  const text = typeof amount === "number" ? String(amount) : amount;
  if (typeof text !== "string") return undefined;
  const m = /^(0|[1-9][0-9]{0,11})(?:\.([0-9]+))?$/.exec(text.trim());
  if (!m) return undefined;
  const frac = m[2] ?? "";
  const micros = Number(m[1]) * 1_000_000 + Number(frac.slice(0, 6).padEnd(6, "0"));
  return /[1-9]/.test(frac.slice(6)) ? micros + 1 : micros;
}

export function composioProvider(opts: ComposioOptions): ConnectionsProvider {
  const base = (opts.baseUrl || COMPOSIO_DEFAULT_BASE_URL).replace(/\/$/, "");
  const doFetch = opts.fetch ?? fetch;

  async function call(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
    const deadline = AbortSignal.timeout(DEADLINE_MS);
    try {
      return await doFetch(`${base}${path}`, {
        method,
        headers: { "x-api-key": opts.apiKey, accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      });
    } catch {
      // The provider's own message stays here: it can name hosts and accounts.
      throw new ProviderUnavailableError(`${method} ${path.split("?")[0]} did not answer`);
    }
  }

  async function json(res: Response): Promise<Record<string, unknown>> {
    const v = (await res.json().catch(() => ({}))) as unknown;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  }

  function failure(status: number): ProviderExecution["error"] {
    if (status === 400 || status === 422) return "invalid_arguments";
    if (status === 401 || status === 403 || status === 404 || status === 410) return "not_connected";
    if (status === 402) return "payment_required";
    if (status === 429 || status >= 500) return "provider_unavailable";
    return "provider_error";
  }

  function outcome(res: Response, body: Record<string, unknown>): ProviderExecution {
    if (!res.ok) return { ok: false, error: failure(res.status) };
    const charge = chargeMicros(body.instant_charge);
    const extra = charge !== undefined ? { chargeMicros: charge } : {};
    if (body.successful === false || (body.error !== undefined && body.error !== null && body.error !== "")) return { ok: false, error: "provider_error", ...extra };
    return { ok: true, data: body.data ?? null, ...extra };
  }

  return {
    name: "composio",

    async startLink({ userId, toolkit, callbackUrl }, signal) {
      const authConfig = opts.authConfigs[toolkit];
      if (!authConfig) throw new ProviderConfigError(`no auth config for ${toolkit}`);
      const res = await call("POST", "/connected_accounts/link", { auth_config_id: authConfig, user_id: userId, callback_url: callbackUrl }, signal);
      const body = await json(res);
      if (!res.ok || typeof body.redirect_url !== "string" || typeof body.connected_account_id !== "string") {
        throw new ProviderUnavailableError(`link answered ${res.status}`);
      }
      if (new URL(body.redirect_url).protocol !== "https:") throw new ProviderUnavailableError("link is not https");
      return { redirectUrl: body.redirect_url, accountId: body.connected_account_id };
    },

    async account(accountId, signal) {
      const res = await call("GET", `/connected_accounts/${encodeURIComponent(accountId)}`, undefined, signal);
      if (res.status === 404) return undefined;
      if (!res.ok) throw new ProviderUnavailableError(`account answered ${res.status}`);
      const body = await json(res);
      const toolkit = body.toolkit && typeof body.toolkit === "object" ? (body.toolkit as { slug?: unknown }).slug : undefined;
      return { id: accountId, toolkit: typeof toolkit === "string" ? toolkit.toLowerCase() : "", status: composioStatus(body.status) };
    },

    async remove(accountId, signal) {
      const res = await call("DELETE", `/connected_accounts/${encodeURIComponent(accountId)}`, undefined, signal);
      if (!res.ok && res.status !== 404) throw new ProviderUnavailableError(`remove answered ${res.status}`);
      await res.body?.cancel();
    },

    async execute(input, signal) {
      try {
        if (input.account.kind === "connected") {
          const res = await call("POST", `/tools/execute/${encodeURIComponent(input.tool)}`, { connected_account_id: input.account.id, user_id: input.userId, arguments: input.arguments }, signal);
          return outcome(res, await json(res));
        }
        // Instant runs in a session scoped to the one toolkit, reporting its charge (ADR 0035 decision 12).
        const session = await call("POST", "/tool_router/session", { user_id: input.userId, toolkits: { enable: [input.account.toolkit] }, instant: { return_instant_charge: true } }, signal);
        const s = await json(session);
        const id = typeof s.session_id === "string" ? s.session_id : typeof s.id === "string" ? s.id : undefined;
        if (!session.ok || !id) return { ok: false, error: session.status === 402 ? "payment_required" : "provider_unavailable" };
        const res = await call("POST", `/tool_router/session/${encodeURIComponent(id)}/execute`, { tool_slug: input.tool, arguments: input.arguments, account: "instant_account" }, signal);
        return outcome(res, await json(res));
      } catch (err) {
        if (err instanceof ProviderUnavailableError) return { ok: false, error: "provider_unavailable" };
        throw err;
      }
    },

    async listTools(toolkit, signal) {
      const res = await call("GET", `/tools?toolkit_slug=${encodeURIComponent(toolkit)}&limit=${MAX_TOOLS}`, undefined, signal);
      if (!res.ok) throw new ProviderUnavailableError(`tools answered ${res.status}`);
      const body = await readJson(res, 4 * 1024 * 1024, signal);
      const items = record(body) && Array.isArray(body.items) ? body.items : [];
      const out: ToolSchema[] = [];
      for (const raw of items.slice(0, MAX_TOOLS)) {
        if (!raw || typeof raw !== "object") continue;
        const t = raw as { slug?: unknown; name?: unknown; description?: unknown; input_parameters?: unknown };
        if (typeof t.slug !== "string") continue;
        const schema = t.input_parameters && typeof t.input_parameters === "object" ? (t.input_parameters as Record<string, unknown>) : { type: "object" };
        out.push({ slug: t.slug, name: typeof t.name === "string" ? t.name : t.slug, description: typeof t.description === "string" ? t.description.slice(0, 1000) : "", inputSchema: schema });
      }
      return out;
    },
  };
}
