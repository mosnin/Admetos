import { describe, expect, it } from "vitest";
import { checkConnectionsProvider } from "@admetos/conformance";
import { ProviderConfigError, chargeMicros, composioProvider, composioStatus } from "../src/composio.js";

/**
 * An offline stand-in for Composio's v3.1 REST API, just the endpoints the
 * adapter uses, shaped like the documented answers. Accounts carry a `state`
 * with token material, as Composio's do, so the tests can see it never
 * leaves the adapter.
 */
function fakeComposio() {
  const KEY = "test-composio-key";
  const accounts = new Map<string, { id: string; user_id: string; toolkit: string; status: string }>();
  const requests: { method: string; path: string; body: unknown; key: string | null; redirect?: RequestRedirect }[] = [];
  let seq = 0;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const key = new Headers(init.headers).get("x-api-key");
    requests.push({ method, path: url.pathname + url.search, body, key, redirect: init.redirect });
    if (key !== KEY) return json({ error: { message: "invalid api key" } }, 401);
    const path = url.pathname.replace(/^\/api\/v3\.1/, "");
    let m: RegExpExecArray | null;
    if (method === "POST" && path === "/connected_accounts/link") {
      const id = `ca_${++seq}`;
      const toolkit = body.auth_config_id.replace(/^ac_/, "");
      accounts.set(id, { id, user_id: body.user_id, toolkit, status: "INITIATED" });
      return json({ link_token: "lt_x", redirect_url: `https://connect.composio.dev/link/lt_${id}`, expires_at: "2026-12-08T13:00:00Z", connected_account_id: id }, 201);
    }
    if ((m = /^\/connected_accounts\/([^/]+)$/.exec(path))) {
      const a = accounts.get(decodeURIComponent(m[1]!));
      if (!a) return json({ error: { message: "not found" } }, 404);
      if (method === "DELETE") {
        accounts.delete(a.id);
        return json({ success: true });
      }
      return json({ id: a.id, status: a.status, user_id: a.user_id, toolkit: { slug: a.toolkit }, state: { authScheme: "OAUTH2", val: { access_token: "ya29.secret-token", refresh_token: "1//secret-refresh" } } });
    }
    if (method === "POST" && (m = /^\/tools\/execute\/([^/]+)$/.exec(path))) {
      const a = accounts.get(body.connected_account_id);
      if (!a || a.status !== "ACTIVE" || a.user_id !== body.user_id) return json({ data: {}, error: "Connected account not found", successful: false });
      return json({ data: { tool: m[1], ok: true }, error: null, successful: true, log_id: "log_1" });
    }
    if (method === "POST" && path === "/tool_router/session") return json({ session_id: `trs_${++seq}`, mcp: { type: "http", url: "https://backend.composio.dev/tool_router/x/mcp" } }, 201);
    if (method === "POST" && (m = /^\/tool_router\/session\/([^/]+)\/execute$/.exec(path))) {
      if (body.account !== "instant_account") return json({ error: { message: "no account" } }, 400);
      return json({ data: { results: [] }, error: null, log_id: "log_2", instant_charge: { amount: "0.0075", currency: "USD", charged_by: "composio" } });
    }
    if (method === "GET" && path === "/tools") {
      const kit = url.searchParams.get("toolkit_slug")!.toUpperCase();
      return json({ items: [{ slug: `${kit}_FETCH_EMAILS`, name: "Fetch emails", description: "List messages.", input_parameters: { type: "object", properties: { query: { type: "string" } } } }] });
    }
    return json({ error: { message: "no route" } }, 404);
  };
  return { fetch: fetch as typeof globalThis.fetch, accounts, requests, KEY, complete: (id: string) => {
      accounts.get(id)!.status = "ACTIVE";
    } };
}

const provider = (f: ReturnType<typeof fakeComposio>) => composioProvider({ apiKey: f.KEY, authConfigs: { gmail: "ac_gmail" }, fetch: f.fetch });

describe("the Composio adapter", () => {
  it("passes the provider conformance checks against an offline Composio", async () => {
    const f = fakeComposio();
    const results = await checkConnectionsProvider({ provider: provider(f), complete: f.complete, toolkit: "gmail", tool: "GMAIL_FETCH_EMAILS", instant: { toolkit: "exa", tool: "EXA_SEARCH" } });
    expect(results.filter((r) => !r.passed)).toEqual([]);
  });

  it("sends the key only in its header, never follows a redirect, and never returns credential state", async () => {
    const f = fakeComposio();
    const p = provider(f);
    const link = await p.startLink({ userId: "adm:org_a:usr_1", toolkit: "gmail", callbackUrl: "https://accounts.admetos.org/cb" });
    expect(f.requests[0]!.body).toEqual({ auth_config_id: "ac_gmail", user_id: "adm:org_a:usr_1", callback_url: "https://accounts.admetos.org/cb" });
    f.complete(link.accountId);
    const a = await p.account(link.accountId);
    expect(a).toEqual({ id: link.accountId, toolkit: "gmail", status: "active" });
    expect(JSON.stringify(a)).not.toContain("secret");
    for (const r of f.requests) {
      expect(r.key).toBe(f.KEY);
      expect(r.redirect).toBe("error");
      expect(r.path).not.toContain(f.KEY);
    }
  });

  it("names the account on every connected call, and reports Instant's charge in micro-dollars", async () => {
    const f = fakeComposio();
    const p = provider(f);
    const r = await p.execute({ tool: "EXA_SEARCH", arguments: { query: "q" }, userId: "adm:org_a:org", account: { kind: "instant", toolkit: "exa" } });
    expect(r).toMatchObject({ ok: true, chargeMicros: 7_500 });
    expect(f.requests.find((x) => x.path.endsWith("/tool_router/session"))!.body).toEqual({ user_id: "adm:org_a:org", toolkits: { enable: ["exa"] }, instant: { return_instant_charge: true } });
    const bad = await p.execute({ tool: "GMAIL_SEND_EMAIL", arguments: {}, userId: "adm:org_a:org", account: { kind: "connected", id: "ca_missing" } });
    expect(bad).toEqual({ ok: false, error: "provider_error" });
    expect(f.requests.at(-1)!.body).toMatchObject({ connected_account_id: "ca_missing" });
  });

  it("refuses a toolkit it has no auth config for, and maps an unreachable provider to a code", async () => {
    const f = fakeComposio();
    await expect(provider(f).startLink({ userId: "u", toolkit: "slack", callbackUrl: "https://a.example/cb" })).rejects.toBeInstanceOf(ProviderConfigError);
    const down = composioProvider({ apiKey: "k", authConfigs: {}, fetch: (async () => {
      throw new Error("connect ECONNREFUSED 10.0.0.1");
    }) as typeof fetch });
    expect(await down.execute({ tool: "GMAIL_SEND_EMAIL", arguments: {}, userId: "u", account: { kind: "connected", id: "ca_1" } })).toEqual({ ok: false, error: "provider_unavailable" });
  });

  it("reads statuses and charges conservatively", () => {
    expect(composioStatus("ACTIVE")).toBe("active");
    expect(composioStatus("INITIATED")).toBe("pending");
    expect(composioStatus("EXPIRED")).toBe("failed");
    expect(composioStatus("SOMETHING_NEW")).toBe("failed");
    expect(chargeMicros({ amount: "0.0075", currency: "USD" })).toBe(7_500);
    expect(chargeMicros({ amount: "0.00000001", currency: "USD" })).toBe(1);
    expect(chargeMicros({ amount: "1.5" })).toBe(1_500_000);
    expect(chargeMicros({ amount: "-1", currency: "USD" })).toBeUndefined();
    expect(chargeMicros({ amount: "1", currency: "EUR" })).toBeUndefined();
    expect(chargeMicros(null)).toBeUndefined();
  });
});
