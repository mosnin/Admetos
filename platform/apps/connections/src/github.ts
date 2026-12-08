import type { DirectConnector, DirectExecuteInput, LinkStepResult, ProviderExecution } from "@admetos/contracts";
import { rs256Signer } from "./crypto.js";
import { DirectUnavailable, directFetch, etagOf, ifMatch, jsonOf, outcome, refPath, seg } from "./direct-http.js";

/**
 * The GitHub App connector (ADR 0045): the only file that knows GitHub's
 * API. A connection is one installation of the Admetos GitHub App, on a
 * person's account or an organization. Nothing long-lived is stored: each
 * call mints a one-hour installation token narrowed to the one repository
 * and the permissions that tool needs, and forgets it.
 *
 * Linking takes two returns. GitHub sends the person to the setup URL with an
 * `installation_id` that anyone can forge, so that id is only a candidate:
 * the person then authorizes the app (web flow with PKCE), and the candidate
 * must be among the installations their own token can see. The user token is
 * used for that one request and dropped.
 */
export interface GithubOptions {
  /** The app's URL slug, as in github.com/apps/<slug>. */
  appSlug: string;
  /** The app's client id (`Iv1.`/`Iv23` style); also the JWT issuer, as GitHub recommends. */
  clientId: string;
  clientSecret: string;
  /** The app's private key, PEM (PKCS#1 as GitHub issues it, or PKCS#8). */
  privateKey: string;
  apiVersion?: string;
  apiBase?: string;
  webBase?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

export const GITHUB_API_VERSION = "2022-11-28";

type Permissions = Record<string, "read" | "write">;

interface Spec {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  path: string;
  body?: Record<string, unknown>;
  query?: Record<string, string | undefined>;
  /** What the installation token for this call may do. Metadata read is implied by GitHub. */
  permissions: Permissions;
}

const s = (v: unknown) => (v === undefined ? undefined : String(v));

/** Each catalog tool as one REST call, with the least permissions it needs. */
export function githubSpec(tool: string, a: Record<string, unknown>): Spec | undefined {
  const r = `/repos/${seg(a.owner)}/${seg(a.repo)}`;
  switch (tool) {
    case "github_get_repository":
      return { method: "GET", path: r, permissions: { metadata: "read" } };
    case "github_list_repository_issues":
      return { method: "GET", path: `${r}/issues`, query: { state: s(a.state) }, permissions: { issues: "read" } };
    case "github_create_an_issue":
      return { method: "POST", path: `${r}/issues`, body: { title: a.title, ...(a.body !== undefined ? { body: a.body } : {}) }, permissions: { issues: "write" } };
    case "github_create_an_issue_comment":
      return { method: "POST", path: `${r}/issues/${seg(a.issue_number)}/comments`, body: { body: a.body }, permissions: { issues: "write" } };
    case "github_list_pull_requests":
      return { method: "GET", path: `${r}/pulls`, query: { state: s(a.state) }, permissions: { pull_requests: "read" } };
    case "github_create_branch":
      return { method: "POST", path: `${r}/git/refs`, body: { ref: `refs/heads/${a.branch}`, sha: a.sha }, permissions: { contents: "write" } };
    case "github_get_branch":
      return { method: "GET", path: `${r}/branches/${refPath(a.branch)}`, permissions: { contents: "read" } };
    case "github_delete_branch":
      return { method: "DELETE", path: `${r}/git/refs/heads/${refPath(a.branch)}`, permissions: { contents: "write" } };
    case "github_create_pull_request":
      return {
        method: "POST",
        path: `${r}/pulls`,
        body: { title: a.title, head: a.head, base: a.base, ...(a.body !== undefined ? { body: a.body } : {}), ...(a.draft !== undefined ? { draft: a.draft } : {}) },
        permissions: { pull_requests: "write" },
      };
    case "github_get_pull_request":
      return { method: "GET", path: `${r}/pulls/${seg(a.pull_number)}`, permissions: { pull_requests: "read" } };
    case "github_close_pull_request":
      return { method: "PATCH", path: `${r}/pulls/${seg(a.pull_number)}`, body: { state: "closed" }, permissions: { pull_requests: "write" } };
    case "github_merge_pull_request":
      return {
        method: "PUT",
        path: `${r}/pulls/${seg(a.pull_number)}/merge`,
        body: { ...(a.sha !== undefined ? { sha: a.sha } : {}), ...(a.merge_method !== undefined ? { merge_method: a.merge_method } : {}) },
        permissions: { contents: "write", pull_requests: "write" },
      };
    case "github_force_update_branch":
      return { method: "PATCH", path: `${r}/git/refs/heads/${refPath(a.branch)}`, body: { sha: a.sha, force: true }, permissions: { contents: "write" } };
    case "github_get_file":
      return { method: "GET", path: `${r}/contents/${refPath(a.path)}`, query: { ref: s(a.ref) }, permissions: { contents: "read" } };
    case "github_list_workflow_runs":
      return { method: "GET", path: `${r}/actions/runs`, query: { branch: s(a.branch) }, permissions: { actions: "read" } };
  }
  return undefined;
}

export function githubConnector(opts: GithubOptions): DirectConnector {
  const api = (opts.apiBase ?? "https://api.github.com").replace(/\/$/, "");
  const web = (opts.webBase ?? "https://github.com").replace(/\/$/, "");
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const headers = { accept: "application/vnd.github+json", "x-github-api-version": opts.apiVersion ?? GITHUB_API_VERSION, "user-agent": "admetos-connections" };
  let signer: Promise<(claims: Record<string, unknown>) => Promise<string>> | undefined;

  async function appJwt(): Promise<string> {
    signer ??= rs256Signer(opts.privateKey);
    const t = Math.floor(now() / 1000);
    // iat 60 seconds back for clock drift; exp well inside GitHub's 10-minute limit.
    return (await signer)({ iat: t - 60, exp: t + 540, iss: opts.clientId });
  }

  const rateLimited = (res: Response) => res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0";

  async function installationToken(installationId: string, repo: string | undefined, permissions: Permissions, signal?: AbortSignal): Promise<{ token?: string; error?: ProviderExecution["error"] }> {
    const res = await directFetch(doFetch, `${api}/app/installations/${seg(installationId)}/access_tokens`, {
      method: "POST",
      headers: { ...headers, authorization: `Bearer ${await appJwt()}`, "content-type": "application/json" },
      body: JSON.stringify({ ...(repo ? { repositories: [repo] } : {}), permissions }),
      signal,
    });
    const data = (await jsonOf(res)) as { token?: unknown } | null;
    if (res.ok && typeof data?.token === "string") return { token: data.token };
    // 404: the installation is gone; 422: it does not cover this repository or permission.
    if (res.status === 404 || res.status === 401) return { error: "not_connected" };
    if (res.status === 422) return { error: "invalid_arguments" };
    return { error: outcome(res, null, rateLimited(res)).error ?? "provider_error" };
  }

  async function verifyInstallation(code: string, input: { redirectUri: string; codeVerifier: string }, candidate: string, signal?: AbortSignal): Promise<LinkStepResult> {
    const tokenRes = await directFetch(doFetch, `${web}/login/oauth/access_token`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ client_id: opts.clientId, client_secret: opts.clientSecret, code, redirect_uri: input.redirectUri, code_verifier: input.codeVerifier }),
      signal,
    });
    const t = (await jsonOf(tokenRes)) as { access_token?: unknown } | null;
    if (!tokenRes.ok) return { kind: "refused", reason: tokenRes.status >= 500 ? "provider_unavailable" : "provider_error" };
    if (typeof t?.access_token !== "string") return { kind: "refused", reason: "denied" };
    const userToken = t.access_token;
    for (let page = 1; page <= 5; page++) {
      const res = await directFetch(doFetch, `${api}/user/installations?per_page=100&page=${page}`, { method: "GET", headers: { ...headers, authorization: `Bearer ${userToken}` }, signal });
      const data = (await jsonOf(res)) as { installations?: { id?: unknown; account?: { login?: unknown } }[] } | null;
      if (!res.ok) return { kind: "refused", reason: res.status >= 500 ? "provider_unavailable" : "provider_error" };
      const list = data?.installations ?? [];
      const hit = list.find((i) => String(i.id) === candidate);
      if (hit) {
        const login = typeof hit.account?.login === "string" && /^[A-Za-z0-9-]{1,39}$/.test(hit.account.login) ? hit.account.login : `installation ${candidate}`;
        return { kind: "linked", externalId: candidate, label: login };
      }
      if (list.length < 100) break;
    }
    return { kind: "refused", reason: "mismatch" };
  }

  return {
    toolkit: "github",
    begin() {
      return `${web}/apps/${seg(opts.appSlug)}/installations/new`;
    },
    async complete(input, signal) {
      const p = input.params;
      if (p.error) return { kind: "refused", reason: "denied" };
      try {
        if (p.code) {
          if (!input.candidate) return { kind: "refused", reason: "invalid_request" };
          return await verifyInstallation(p.code, input, input.candidate, signal);
        }
        const id = p.installation_id;
        if (!id || !/^[0-9]{1,20}$/.test(id)) return { kind: "refused", reason: "invalid_request" };
        const url = new URL(`${web}/login/oauth/authorize`);
        url.searchParams.set("client_id", opts.clientId);
        url.searchParams.set("redirect_uri", input.redirectUri);
        url.searchParams.set("state", input.state);
        url.searchParams.set("code_challenge", input.codeChallenge);
        url.searchParams.set("code_challenge_method", "S256");
        return { kind: "continue", url: url.toString(), candidate: id };
      } catch (err) {
        if (err instanceof DirectUnavailable) return { kind: "refused", reason: "provider_unavailable" };
        throw err;
      }
    },
    async execute(input: DirectExecuteInput, signal) {
      const spec = githubSpec(input.tool, input.arguments);
      if (!spec) return { ok: false, error: "invalid_arguments" };
      try {
        const repo = typeof input.arguments.repo === "string" ? input.arguments.repo : undefined;
        const minted = await installationToken(input.link.externalId, repo, spec.permissions, signal);
        if (!minted.token) return { ok: false, error: minted.error ?? "provider_error" };
        const url = new URL(`${api}${spec.path}`);
        for (const [k, v] of Object.entries(spec.query ?? {})) if (v !== undefined) url.searchParams.set(k, v);
        const res = await directFetch(doFetch, url.toString(), {
          method: spec.method,
          headers: { ...headers, authorization: `Bearer ${minted.token}`, ...(spec.body ? { "content-type": "application/json" } : {}), ...ifMatch(spec.method, input.ifMatch) },
          ...(spec.body ? { body: JSON.stringify(spec.body) } : {}),
          signal,
        });
        return { ...outcome(res, await jsonOf(res), rateLimited(res)), ...etagOf(spec.method, res) };
      } catch (err) {
        if (err instanceof DirectUnavailable) return { ok: false, error: "provider_unavailable" };
        throw err;
      }
    },
    async remove(link, signal) {
      const res = await directFetch(doFetch, `${api}/app/installations/${seg(link.externalId)}`, { method: "DELETE", headers: { ...headers, authorization: `Bearer ${await appJwt()}` }, signal });
      if (!res.ok && res.status !== 404) throw new DirectUnavailable(`removing an installation answered ${res.status}`);
    },
  };
}
