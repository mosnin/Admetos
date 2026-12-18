import { describe, expect, it } from "vitest";
import { servedByBetterAuth } from "../src/app.js";
import { isPersonal } from "../src/org.js";
import { ISSUER, org, person, setup, type Env } from "./helpers.js";

interface Endpoint {
  path?: string;
  options?: { method?: string | string[]; metadata?: { SERVER_ONLY?: boolean } };
}

/** Every endpoint Better Auth would answer over HTTP, with each of its methods. */
function betterAuthEndpoints(env: Env): { path: string; method: string }[] {
  const out: { path: string; method: string }[] = [];
  for (const e of Object.values(env.auth.api as unknown as Record<string, Endpoint>)) {
    if (!e?.path || e.options?.metadata?.SERVER_ONLY) continue;
    const methods = Array.isArray(e.options?.method) ? e.options.method : [e.options?.method ?? "GET"];
    for (const method of methods) out.push({ path: e.path, method });
  }
  return out;
}

/** The Better Auth endpoints served over HTTP as they are. Adding one is a decision; this list makes it visible. */
const SERVED = [
  "/.well-known/jwks.json",
  "/device/code",
  "/error",
  "/get-session",
  "/oauth2/authorize",
  "/oauth2/delete-consent",
  "/oauth2/end-session",
  "/oauth2/get-consent",
  "/oauth2/get-consents",
  "/oauth2/introspect",
  "/oauth2/register",
  "/oauth2/revoke",
  "/oauth2/token",
  "/oauth2/userinfo",
  "/ok",
  "/organization/accept-invitation",
  "/organization/delete",
  "/organization/leave",
  "/revoke-other-sessions",
  "/revoke-session",
  "/revoke-sessions",
  "/sign-out",
];

function json(browser: { fetch: (url: string, init?: RequestInit) => Promise<Response> }, path: string, body: unknown) {
  return browser.fetch(path, { method: "POST", headers: { origin: ISSUER, "content-type": "application/json" }, body: JSON.stringify(body) });
}

function personalOf(env: Env, userId: string): { id: string; slug: string; metadata: string } {
  return env.sqlite
    .prepare(`select o."id", o."slug", o."metadata" from "organization" o join "member" m on m."organizationId" = o."id" where m."userId" = ? and o."metadata" like '%personal%'`)
    .get(userId) as { id: string; slug: string; metadata: string };
}

describe("Better Auth over HTTP", () => {
  it("serves exactly the listed endpoints", async () => {
    const env = await setup();
    const served = [...new Set(betterAuthEndpoints(env).map((e) => e.path).filter(servedByBetterAuth))].sort();
    expect(served).toEqual(SERVED);
  });

  it("answers every other endpoint as an unknown path, to a signed-in person", async () => {
    const env = await setup();
    const ada = await person(env, "ada@example.com");
    const ownRoute = (method: string, path: string) => env.app.routes.some((r) => r.path === path && (r.method === method || r.method === "ALL"));
    let closed = 0;
    for (const { path, method } of betterAuthEndpoints(env)) {
      if (servedByBetterAuth(path) || ownRoute(method, path)) continue;
      const res = await ada.browser.fetch(path.replace(/:[A-Za-z_]+/g, "x"), {
        method,
        headers: { origin: ISSUER, "content-type": "application/json" },
        ...(method === "GET" ? {} : { body: "{}" }),
      });
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(await res.json(), `${method} ${path}`).toEqual({ error: "not_found" });
      closed++;
    }
    expect(closed).toBeGreaterThan(50);
  });
});

describe("a workspace's handle and settings", () => {
  it("cannot be rewritten over HTTP, even by its owner", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const res = await json(acme.owner.browser, "/organization/update", { organizationId: acme.id, data: { slug: "stolen", metadata: { personal: true } } });
    expect(res.status).toBe(404);
    expect(env.sqlite.prepare(`select "slug", "metadata" from "organization" where "id" = ?`).get(acme.id)).toEqual({ slug: "acme", metadata: null });
  });

  it("are refused by the plugin whatever calls it; only the name changes, and that is audited", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    for (const data of [{ slug: "stolen" }, { metadata: { personal: true } }, { logo: "https://evil.example/x.png" }, { name: "Acme", slug: "stolen" }]) {
      await expect(env.auth.api.updateOrganization({ headers: acme.owner.headers, body: { organizationId: acme.id, data } }), JSON.stringify(data)).rejects.toThrow();
    }
    expect(env.sqlite.prepare(`select "name", "slug", "metadata", "logo" from "organization" where "id" = ?`).get(acme.id)).toEqual({ name: "ACME", slug: "acme", metadata: null, logo: null });

    const renamed = await acme.owner.browser.post("/orgs/acme/rename", { name: "Acme Inc" });
    expect(renamed.status).toBeLessThan(400);
    expect(env.sqlite.prepare(`select "name" from "organization" where "id" = ?`).get(acme.id)).toEqual({ name: "Acme Inc" });
    expect(env.sqlite.prepare(`select "actorId", "target" from "auditLog" where "action" = 'organization.renamed'`).all()).toEqual([{ actorId: acme.owner.id, target: acme.id }]);
  });
});

describe("a personal workspace", () => {
  it("stays personal, and closed to other people", async () => {
    const env = await setup();
    const ada = await person(env, "ada@example.com");
    const personal = personalOf(env, ada.id);

    expect((await json(ada.browser, "/organization/update", { organizationId: personal.id, data: { metadata: { personal: false } } })).status).toBe(404);
    await expect(env.auth.api.updateOrganization({ headers: ada.headers, body: { organizationId: personal.id, data: { metadata: { personal: false } } } })).rejects.toThrow();
    expect(isPersonal(personalOf(env, ada.id).metadata)).toBe(true);

    expect((await json(ada.browser, "/organization/invite-member", { organizationId: personal.id, email: "eve@example.com", role: "member" })).status).toBe(404);
    expect(env.sqlite.prepare(`select count(*) as n from "invitation"`).get()).toEqual({ n: 0 });
  });

  it("is never made by a person: a workspace they create carries no metadata", async () => {
    const env = await setup();
    const ada = await person(env, "ada@example.com");
    await expect(env.auth.api.createOrganization({ headers: ada.headers, body: { name: "Fake", slug: "fake", metadata: { personal: true } } })).rejects.toThrow();
    expect(env.sqlite.prepare(`select count(*) as n from "organization" where "slug" = 'fake'`).get()).toEqual({ n: 0 });
  });
});

describe("invitations", () => {
  it("go out only from the console, with its limit and its mail", async () => {
    const env = await setup();
    const acme = await org(env, "acme");
    const res = await json(acme.owner.browser, "/organization/invite-member", { organizationId: acme.id, email: "eve@example.com", role: "member" });
    expect(res.status).toBe(404);
    expect(env.sqlite.prepare(`select count(*) as n from "invitation"`).get()).toEqual({ n: 0 });
  });
});

describe("a person's picture", () => {
  it("cannot be set: over HTTP the endpoint is closed, and the account refuses one from anywhere", async () => {
    const env = await setup();
    const ada = await person(env, "ada@example.com");
    expect((await json(ada.browser, "/update-user", { image: "javascript:alert(1)" })).status).toBe(404);
    await expect(env.auth.api.updateUser({ headers: ada.headers, body: { image: "https://evil.example/x.png" } })).rejects.toThrow();
    expect(env.sqlite.prepare(`select "image" from "user" where "id" = ?`).get(ada.id)).toEqual({ image: null });
    // A name still changes.
    await env.auth.api.updateUser({ headers: ada.headers, body: { name: "Ada L" } });
    expect(env.sqlite.prepare(`select "name" from "user" where "id" = ?`).get(ada.id)).toEqual({ name: "Ada L" });
  });
});
