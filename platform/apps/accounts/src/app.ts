import { Hono, type Context } from "hono";
import type { Auth } from "./auth.js";
import { appAudience } from "./apps.js";
import { appForClient } from "./clients.js";
import { listUserOrgs, resolveOrgHint } from "./org.js";
import { accountPage, consentPage, errorPage, loginPage, selectOrgPage } from "./pages.js";

interface AuthCall {
  status: number;
  json: unknown;
  cookies: string[];
}

/** The redirect target Better Auth hands back to JSON callers, if any. */
function redirectUrl(json: unknown): string | undefined {
  if (json && typeof json === "object" && "url" in json && typeof json.url === "string") return json.url;
  return undefined;
}

function errorMessage(json: unknown): string {
  if (json && typeof json === "object") {
    const o = json as Record<string, unknown>;
    for (const k of ["message", "error_description", "error"]) if (typeof o[k] === "string") return o[k];
  }
  return "Something went wrong";
}

/**
 * Accounts HTTP surface. Better Auth owns the protocol endpoints; this adds the
 * three pages it delegates to (login, org selection, consent), the default
 * `resource` for apps that do not send one, and `org_hint`.
 */
export function createApp(auth: Auth, issuer: string) {
  const origin = new URL(issuer).origin;
  const app = new Hono();

  /** Call a Better Auth endpoint as the browser would, carrying its cookies. */
  async function callAuth(c: Context, path: string, body: Record<string, unknown>, extraCookies: string[] = []): Promise<AuthCall> {
    const cookie = [c.req.header("cookie"), ...extraCookies.map((sc) => sc.split(";")[0])].filter(Boolean).join("; ");
    const res = await auth.handler(
      new Request(`${issuer}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          origin,
          ...(cookie ? { cookie } : {}),
          // Keep the caller's identity for rate limiting and session metadata.
          ...forwarded(c, ["user-agent", "cf-connecting-ip"]),
        },
        body: JSON.stringify(body),
      }),
    );
    const json: unknown = await res.json().catch(() => null);
    return { status: res.status, json, cookies: res.headers.getSetCookie() };
  }

  function forwarded(c: Context, names: string[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const n of names) {
      const v = c.req.header(n);
      if (v) out[n] = v;
    }
    return out;
  }

  function seeOther(url: string, cookies: string[]): Response {
    const headers = new Headers({ location: url, "cache-control": "no-store" });
    for (const sc of cookies) headers.append("set-cookie", sc);
    return new Response(null, { status: 303, headers });
  }

  /** Form posts must come from this origin; consent is a state change. */
  function sameOrigin(c: Context): boolean {
    return c.req.header("origin") === origin;
  }

  async function form(c: Context): Promise<Record<string, string>> {
    const body = await c.req.parseBody();
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(body)) if (typeof v === "string") out[k] = v;
    return out;
  }

  async function sessionUser(c: Context) {
    return auth.api.getSession({ headers: c.req.raw.headers });
  }

  app.get("/healthz", (c) => c.text("ok"));

  app.get("/", async (c) => {
    const session = await sessionUser(c);
    if (!session) return c.redirect("/login", 302);
    return accountPage(session.user.email);
  });

  app.post("/logout", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const result = await callAuth(c, "/sign-out", {});
    return seeOther("/login", result.cookies);
  });

  app.get("/oauth2/authorize", async (c) => {
    const url = new URL(c.req.url);
    const clientId = url.searchParams.get("client_id");
    // Access tokens are JWTs only when a resource is named, so an app that
    // does not send one gets its own audience.
    if (clientId && !url.searchParams.has("resource")) {
      const app = await appForClient(auth, clientId);
      if (app) {
        url.searchParams.set("resource", appAudience(app.metadata.appId));
        return c.redirect(`${url.pathname}${url.search}`, 302);
      }
    }
    const hint = url.searchParams.get("org_hint");
    if (hint) {
      const session = await sessionUser(c);
      if (session) {
        const db = (await auth.$context).adapter;
        const orgId = await resolveOrgHint(db, hint, session.user.id);
        if (orgId) await auth.api.setActiveOrganization({ headers: c.req.raw.headers, body: { organizationId: orgId } });
      }
    }
    return auth.handler(c.req.raw);
  });

  app.get("/login", async (c) => {
    const query = new URL(c.req.url).search.slice(1);
    const clientId = c.req.query("client_id");
    const app = clientId ? await appForClient(auth, clientId) : undefined;
    return loginPage({ oauthQuery: query || undefined, appName: app?.name });
  });

  app.post("/login", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const f = await form(c);
    const oauthQuery = f.oauth_query || undefined;
    const signUp = f.mode === "sign-up";
    const result = await callAuth(c, signUp ? "/sign-up/email" : "/sign-in/email", {
      email: f.email ?? "",
      password: f.password ?? "",
      ...(signUp ? { name: f.name ?? "" } : {}),
      ...(oauthQuery ? { oauth_query: oauthQuery } : {}),
    });
    if (result.status >= 400) return loginPage({ oauthQuery, error: errorMessage(result.json) }, result.status === 401 ? 401 : 400);
    return seeOther(redirectUrl(result.json) ?? "/", result.cookies);
  });

  app.get("/select-org", async (c) => {
    const session = await sessionUser(c);
    const query = new URL(c.req.url).search.slice(1);
    if (!session) return c.redirect(`/login?${query}`, 302);
    const db = (await auth.$context).adapter;
    const hint = c.req.query("org_hint");
    const hinted = hint ? await resolveOrgHint(db, hint, session.user.id) : undefined;
    if (hinted) return chooseOrg(c, query, { organizationId: hinted });
    return selectOrgPage({ oauthQuery: query, orgs: await listUserOrgs(db, session.user.id) });
  });

  app.post("/select-org", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const f = await form(c);
    const choice = f.organizationId ? { organizationId: f.organizationId } : { name: f.name ?? "", slug: f.slug ?? "" };
    return chooseOrg(c, f.oauth_query ?? "", choice);
  });

  async function chooseOrg(c: Context, oauthQuery: string, choice: { organizationId: string } | { name: string; slug: string }) {
    const selected =
      "organizationId" in choice
        ? await callAuth(c, "/organization/set-active", { organizationId: choice.organizationId })
        : await callAuth(c, "/organization/create", choice);
    if (selected.status >= 400) {
      const session = await sessionUser(c);
      const orgs = session ? await listUserOrgs((await auth.$context).adapter, session.user.id) : [];
      return selectOrgPage({ oauthQuery, orgs, error: errorMessage(selected.json) }, 400);
    }
    const next = await callAuth(c, "/oauth2/continue", { postLogin: true, oauth_query: oauthQuery }, selected.cookies);
    const url = redirectUrl(next.json);
    if (!url) return errorPage(errorMessage(next.json));
    return seeOther(url, [...selected.cookies, ...next.cookies]);
  }

  app.get("/consent", async (c) => {
    const clientId = c.req.query("client_id");
    const app = clientId ? await appForClient(auth, clientId) : undefined;
    if (!app) return errorPage("Unknown app");
    return consentPage({ oauthQuery: new URL(c.req.url).search.slice(1), appName: app.name, scope: c.req.query("scope") });
  });

  app.post("/consent", async (c) => {
    if (!sameOrigin(c)) return c.text("forbidden", 403);
    const f = await form(c);
    const result = await callAuth(c, "/oauth2/consent", { accept: f.accept === "true", oauth_query: f.oauth_query ?? "" });
    const url = redirectUrl(result.json);
    if (!url) return errorPage(errorMessage(result.json));
    return seeOther(url, result.cookies);
  });

  // Everything else (sign-in API, /oauth2/*, discovery, JWKS) is Better Auth.
  app.all("*", (c) => auth.handler(c.req.raw));

  return app;
}
