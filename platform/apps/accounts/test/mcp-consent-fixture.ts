import { pkcePair } from "@admetos/sdk";
import { ISSUER, cheapPasswordHasher, follow, manifest, org, queryOf, register, setup } from "./helpers.js";
import { installFirstPartyApp } from "../src/clients.js";
import { expect } from "vitest";
import { MCP_CLIENT_SCOPES, MCP_ORIGIN, MCP_STATELESS_VERSION } from "@admetos/contracts";

export const callback = "http://127.0.0.1:9632/complete";
const resource = MCP_ORIGIN + "/acme";
const type = "application/x-www-form-urlencoded";

export async function world(firstReads = false, ticketed = false, extra: readonly string[] = []) {
  const env = await setup(firstReads ? { passwordHasher: cheapPasswordHasher } : {});
  const acme = await org(env, "acme");
  const { browser } = acme.owner;
  await register(env, {
    ...(manifest({ id: "agenda", firstParty: true, scopes: ["openid", "org:read", "context:read", "context:write"] }) as object),
    mcp: { url: "https://agenda.example.org/mcp", ...(firstReads ? { protocolVersion: MCP_STATELESS_VERSION } : {}), tools: [
      ...extra.map(name => ({ name, effect: "read", readTicket: "fixed-single-use",
        access: { scopes: ["context:read"], principals: ["person"] } })),
      { name: "read_note", effect: "read", access: { scopes: ["context:read"], principals: ["person"] } },
      ...(ticketed ? ["single-use", "fixed-single-use"].map((readTicket, n) => ({
        name: "ticketed_" + n, effect: "read", readTicket, access: { scopes: ["context:read"], principals: ["person"] },
      })) : []),
      ...(firstReads ? [{ name: "private_note", effect: "read", access: { scopes: ["context:read"], principals: ["person"] } }] : []),
      { name: "write_note", effect: "write", access: { scopes: ["context:write"], principals: ["person"] } },
    ] },
  });
  await installFirstPartyApp(env.auth, env.config, { org: "acme", appId: "agenda" }, { headers: env.operator });
  const registered = await env.app.request(ISSUER + "/oauth2/register", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Scope fixture", redirect_uris: [callback] }),
  });
  expect(registered.ok).toBe(true);
  const { client_id } = await registered.json() as { client_id: string };
  const token = async (params: Record<string, string>) => {
    const res = await env.app.request(ISSUER + "/oauth2/token", {
      method: "POST", headers: { "content-type": type },
      body: new URLSearchParams({ resource, client_id, ...params }).toString(),
    });
    const body = await res.json() as { access_token?: string; refresh_token?: string; error?: string };
    return { status: res.status, access: body.access_token, refresh: body.refresh_token, error: body.error };
  };
  const refresh = (refresh_token: string, scope?: string) =>
    token({ grant_type: "refresh_token", refresh_token, ...(scope ? { scope } : {}) });

  async function authorize(scope: string | null, prompt: "consent" | "none") {
    const { verifier, challenge } = await pkcePair();
    const start = new URL("/oauth2/authorize", ISSUER);
    start.search = new URLSearchParams({
      response_type: "code", client_id, redirect_uri: callback, resource, ...(scope === null ? {} : { scope }),
      state: "review", prompt, code_challenge: challenge, code_challenge_method: "S256",
    }).toString();
    const screen = await follow(browser, start.href);
    return { screen, verifier };
  }
  async function silent(scope: string) {
    const { screen, verifier } = await authorize(scope, "none");
    const url = new URL(screen.url);
    expect(url.origin + url.pathname).toBe(callback);
    const code = url.searchParams.get("code");
    expect(code).toBeTruthy();
    return () => token({ grant_type: "authorization_code", code: code!, code_verifier: verifier, redirect_uri: callback });
  }
  async function open(scope: string | null = MCP_CLIENT_SCOPES.join(" ")) {
    const { screen, verifier } = await authorize(scope, "consent");
    expect(new URL(screen.url).pathname).toBe("/consent");
    expect(screen.res.headers.get("cache-control")).toContain("no-store");
    const html = await screen.res.text();
    const stamp = /name="mcp_review" value="([^"]+)"/.exec(html)?.[1];
    expect(stamp).toBeTruthy();
    const fields = (permissions: string[], accept = "true") => {
      const form = new URLSearchParams({ accept, oauth_query: queryOf(screen.url), mcp_review: stamp! });
      for (const p of permissions) form.append("permission", p);
      return form;
    };
    const submit = (body: URLSearchParams, origin = ISSUER) => browser.fetch("/consent", {
      method: "POST", headers: { origin, "content-type": type }, body: body.toString(),
    });
    async function accept(params: URLSearchParams) {
      const response = await submit(params);
      expect(response.status).toBe(303);
      const url = new URL(response.headers.get("location")!);
      expect(url.origin + url.pathname).toBe(callback);
      expect(url.searchParams.get("iss")).toBe(ISSUER);
      expect(url.searchParams.get("state")).toBe("review");
      const code = url.searchParams.get("code");
      expect(code).toBeTruthy();
      return () => token({ grant_type: "authorization_code", code: code!, code_verifier: verifier, redirect_uri: callback });
    }
    const approve = (...permissions: string[]) => accept(fields(permissions));
    return { fields, submit, approve, accept, html, url: screen.url, verifier };
  }
  const catalog = (access: string) => env.app.request(ISSUER + "/mcp/apps?access=1", { headers: { authorization: "Bearer " + access } });
  async function tools(access: string) {
    const res = await catalog(access);
    expect(res.status).toBe(200);
    const rows = await res.json() as { apps: { tools: { name: string }[] }[] };
    return rows.apps.flatMap(app => app.tools.map(t => t.name)).sort();
  }
  const stored = () => env.sqlite.prepare('select scopes from "oauthConsent" where "clientId"=?').all(client_id);
  return { acme, env, client_id, browser, open, silent, refresh, catalog, tools, stored, token };
}

export const readsPath = "/consent/reads";
export const exactReads = "admetos.read-list/v1 person\nagenda_read_note context:read\n";

export async function freshReads(ticketed = false, extra: readonly string[] = []) {
  const w = await world(true, ticketed, extra);
  const { env, acme, browser, client_id } = w;
  const send = (params: URLSearchParams, origin = ISSUER, endpoint = readsPath, contentType = type) =>
    browser.fetch(endpoint, { method: "POST", headers: { origin, "content-type": contentType }, body: params.toString() });
  const stored = () => env.sqlite.prepare("select boundary,revision,receipt from mcpBoundary where kind='client' and selector=?")
    .all(JSON.stringify(["client", acme.owner.id, client_id])) as { boundary: string; revision: number; receipt: string }[];
  const events = () => env.sqlite.prepare("select action,detail from auditLog where target='client' and action in ('mcp_consent.granted','mcp_permissions.changed') order by seq")
    .all() as { action: string; detail: string }[];
  const begin = async (scopes = "openid offline_access context:read context:write events:read") => {
    const pending = await w.open(scopes);
    const base = pending.fields([]);
    base.delete("accept");
    const form = (step = "choose", extra: Record<string, string> = {}) => new URLSearchParams({ ...Object.fromEntries(base), step, ...extra });
    const preview = async (extra: Record<string, string> = {}) => {
      const response = await send(form("preview", { readList: exactReads, minutes: "15", ...extra }));
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");
      const html = await response.text();
      expect(html).toContain("Review read access");
      expect(html).not.toContain("private_note");
      expect(html).not.toContain("context:write");
      expect(html).not.toContain("events:read");
      const content = html.split('aria-label="Confirm read access">')[1]!.split("</form>")[0]!;
      const fields = new URLSearchParams({ step: "approve", confirm: "yes" });
      for (const [, field, value] of content.matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)) {
        fields.append(field!, value!.replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
      }
      expect(fields.get("readList")).toBe(extra.readList || exactReads);
      expect(fields.has("readReview")).toBe(true);
      return { fields, html };
    };
    const finish = async (response: Response) => {
      expect(response.status).toBe(303);
      const url = new URL(response.headers.get("location")!);
      expect(url.origin + url.pathname).toBe(callback);
      expect(url.searchParams.get("state")).toBe("review");
      expect(url.searchParams.get("iss")).toBe(ISSUER);
      const code = url.searchParams.get("code");
      if (!code) throw Error("Missing code");
      const redeem = () => w.token({ grant_type: "authorization_code", code, code_verifier: pending.verifier, redirect_uri: callback });
      const grant = await redeem();
      expect(grant.status).toBe(200);
      return { ...grant, replay: redeem };
    };
    return { pending, form, preview, finish };
  };
  return { ...w, send, begin, events, selected: stored };
}
