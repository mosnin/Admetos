import type { DirectConnector, DirectExecuteInput } from "@admetos/contracts";
import { DirectUnavailable, directFetch, form, jsonOf, outcome, seg } from "./direct-http.js";

/**
 * The Vercel integration connector (ADR 0045): the only file that knows
 * Vercel's API. A connection is one installation (configuration) of the
 * Admetos integration on a Vercel team or personal account. Vercel returns
 * the person to the integration's redirect URL with a single-use code, which
 * is exchanged once for an access token scoped to that installation. The
 * token is sealed by the service; it never leaves it.
 */
export interface VercelOptions {
  /** The integration's install page, https://vercel.com/integrations/<slug>/new. */
  installUrl: string;
  clientId: string;
  clientSecret: string;
  apiBase?: string;
  fetch?: typeof fetch;
}

/** The policy environment a call names, as Vercel's deployment target: development is a preview, which Vercel means by no target. */
function deployTarget(env: unknown): "production" | "staging" | undefined {
  return env === "production" ? "production" : env === "staging" ? "staging" : undefined;
}

/** The same, as an environment variable's targets. */
function envTargets(env: unknown): string[] {
  return env === "production" ? ["production"] : env === "staging" ? ["preview"] : ["development"];
}

interface Spec {
  method: "GET" | "POST" | "DELETE";
  path: string;
  query?: Record<string, string | undefined>;
  body?: Record<string, unknown>;
}

export function vercelSpec(tool: string, a: Record<string, unknown>): Spec | undefined {
  switch (tool) {
    case "vercel_list_projects":
      return { method: "GET", path: "/v10/projects", query: { search: a.search as string | undefined } };
    case "vercel_list_deployments":
      return { method: "GET", path: "/v7/deployments", query: { projectId: a.project_id as string | undefined, target: a.environment as string | undefined } };
    case "vercel_create_deployment": {
      const target = deployTarget(a.environment);
      return { method: "POST", path: "/v13/deployments", body: { name: a.project, deploymentId: a.deployment_id, ...(target ? { target } : {}) } };
    }
    case "vercel_promote_deployment":
      return { method: "POST", path: `/v10/projects/${seg(a.project_id)}/promote/${seg(a.deployment_id)}` };
    case "vercel_rollback_deployment":
      return { method: "POST", path: `/v1/projects/${seg(a.project_id)}/rollback/${seg(a.deployment_id)}` };
    case "vercel_delete_project":
      return { method: "DELETE", path: `/v9/projects/${seg(a.project)}` };
    case "vercel_create_env_var":
      return { method: "POST", path: `/v10/projects/${seg(a.project)}/env`, body: { key: a.key, value: a.value, type: "encrypted", target: envTargets(a.environment) } };
  }
  return undefined;
}

export function vercelConnector(opts: VercelOptions): DirectConnector {
  const api = (opts.apiBase ?? "https://api.vercel.com").replace(/\/$/, "");
  const doFetch = opts.fetch ?? fetch;

  /** Requests on a team's installation name the team; a personal account's do not. */
  const withTeam = (url: URL, scope: string | undefined) => {
    if (scope?.startsWith("team_")) url.searchParams.set("teamId", scope);
    return url;
  };

  return {
    toolkit: "vercel",
    begin() {
      return opts.installUrl;
    },
    async complete(input, signal) {
      const p = input.params;
      if (p.error) return { kind: "refused", reason: "denied" };
      if (!p.code || p.code.length > 512) return { kind: "refused", reason: "invalid_request" };
      try {
        const res = await directFetch(doFetch, `${api}/v2/oauth/access_token`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
          body: form({ client_id: opts.clientId, client_secret: opts.clientSecret, code: p.code, redirect_uri: input.redirectUri }),
          signal,
        });
        const t = (await jsonOf(res)) as { access_token?: unknown; installation_id?: unknown; team_id?: unknown; user_id?: unknown } | null;
        if (!res.ok || typeof t?.access_token !== "string" || typeof t.installation_id !== "string") return { kind: "refused", reason: res.status >= 500 ? "provider_unavailable" : "denied" };
        if (!/^icfg_[A-Za-z0-9]{1,64}$/.test(t.installation_id)) return { kind: "refused", reason: "provider_error" };
        // The configuration Vercel named in the redirect must be the one the code was issued for.
        if (p.configurationId && p.configurationId !== t.installation_id) return { kind: "refused", reason: "mismatch" };
        const team = typeof t.team_id === "string" && /^team_[A-Za-z0-9]{1,64}$/.test(t.team_id) ? t.team_id : undefined;
        const user = typeof t.user_id === "string" && /^[A-Za-z0-9]{1,64}$/.test(t.user_id) ? t.user_id : undefined;
        const scope = team ?? user;
        return { kind: "linked", externalId: t.installation_id, ...(scope ? { scope } : {}), label: team ? "Team" : "Personal account", credential: { token: t.access_token } };
      } catch (err) {
        if (err instanceof DirectUnavailable) return { kind: "refused", reason: "provider_unavailable" };
        throw err;
      }
    },
    async execute(input: DirectExecuteInput, signal) {
      const spec = vercelSpec(input.tool, input.arguments);
      const token = input.link.credential?.token;
      if (!spec) return { ok: false, error: "invalid_arguments" };
      if (!token) return { ok: false, error: "not_connected" };
      try {
        const url = withTeam(new URL(`${api}${spec.path}`), input.link.scope);
        for (const [k, v] of Object.entries(spec.query ?? {})) if (v !== undefined) url.searchParams.set(k, v);
        const res = await directFetch(doFetch, url.toString(), {
          method: spec.method,
          headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(spec.body ? { "content-type": "application/json" } : {}) },
          ...(spec.body ? { body: JSON.stringify(spec.body) } : {}),
          signal,
        });
        return outcome(res, await jsonOf(res));
      } catch (err) {
        if (err instanceof DirectUnavailable) return { ok: false, error: "provider_unavailable" };
        throw err;
      }
    },
    async remove(link, signal) {
      const token = link.credential?.token;
      if (!token) return;
      const url = withTeam(new URL(`${api}/v1/integrations/configuration/${seg(link.externalId)}`), link.scope);
      const res = await directFetch(doFetch, url.toString(), { method: "DELETE", headers: { authorization: `Bearer ${token}` }, signal });
      // Gone already, or the token died with the installation: nothing left to remove.
      if (!res.ok && res.status !== 404 && res.status !== 401 && res.status !== 403) throw new DirectUnavailable(`removing a configuration answered ${res.status}`);
    },
  };
}
