import { describe, expect, it } from "vitest";
import { createLocalJWKSet, decodeJwt, type JSONWebKeySet } from "jose";
import { ACCOUNTS_EVENT_TYPES, EVENTS_AUDIENCE, WebhookPreparation, accountsUrn, type EventEnvelope } from "@admetos/contracts";
import { admetosVerifier, appToken, createEvent, memoryProvider, TokenRequestError } from "@admetos/sdk";
import { createApp as createEventsApp, type QueueMessage } from "../../events/src/app.js";
import { testD1 } from "../../events/test/d1.js";
import { importSecretKey } from "../../events/src/secrets.js";
import { httpBusPublisher } from "../src/outbox.js";
import { MACHINE_TOKEN_TTL_SECONDS } from "../src/auth.js";
import { installFirstPartyApp, InstallRefused, type RegisteredApp } from "../src/clients.js";
import { install, machineScopes, installationGrant, removeInstallation, removedInstallationGrant } from "../src/installations.js";
import { handleQueue } from "../../events/src/queue.js";
import { Browser, ISSUER, appAudience, location, manifest, org, register, setup, tokenRequest, verifier, type Env } from "./helpers.js";

it("grants machines only declared non-person scope names", () => {
  expect(machineScopes(["constructor", "toString", "__proto__", "org:admin", "context:read", "context:read"]))
    .toEqual(["context:read"]);
});

const MACHINE = ["openid", "profile", "email", "offline_access", "org:read", "org:admin", "context:read", "events:publish", "events:subscribe"];

async function installThroughPages(browser: Browser, appId: string, orgId: string) {
  const page = await browser.fetch(`/install?app=${appId}`);
  const reviewedGrant = /name="reviewedGrant" value="([^"]+)"/.exec(await page.clone().text())?.[1];
  const res = await browser.post("/install", { app: appId, organizationId: orgId, ...(reviewedGrant ? { reviewedGrant } : {}) });
  return { page, res };
}

function machine(env: Env, app: RegisteredApp, fields: Record<string, string>) {
  return tokenRequest(env, app, new URLSearchParams({ grant_type: "client_credentials", ...fields }));
}

function sdkAppToken(env: Env, app: RegisteredApp, opts: { org: string; resource?: string; scopes?: string[] }) {
  return appToken({
    issuer: ISSUER,
    clientId: app.clientId,
    clientSecret: app.clientSecret!,
    org: opts.org,
    ...(opts.resource ? { resource: opts.resource } : {}),
    ...(opts.scopes ? { scopes: opts.scopes as never } : {}),
    fetch: (input, init) => Promise.resolve(env.app.request(input as string, init)),
  });
}

function installations(env: Env) {
  return env.sqlite.prepare(`select "organizationId", "appId", "status", "scopes", "installedBy" from "appInstallation"`).all() as {
    organizationId: string;
    appId: string;
    status: string;
    scopes: string;
    installedBy: string;
  }[];
}

describe("installing an app", () => {
  it("lets an org owner install from the install page, grants only machine scopes, and lists it", async () => {
    const env = await setup();
    await register(env, manifest({ scopes: MACHINE }));
    const acme = await org(env, "acme");

    const { page, res } = await installThroughPages(acme.owner.browser, "notes", acme.id);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Notes");
    expect(html).toContain("Publish events for this app");
    expect(html).not.toContain("Manage members, apps and billing");
    expect(html).not.toContain("Stay signed in");
    expect(res.status).toBe(303);
    expect(location(res)).toBe(`${ISSUER}/orgs/acme`);

    const rows = installations(env);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ organizationId: acme.id, appId: "notes", status: "active", installedBy: acme.owner.id });
    expect(JSON.parse(rows[0]!.scopes).sort()).toEqual(["context:read", "events:publish", "events:subscribe", "org:read"]);

    const list = await acme.owner.browser.fetch("/orgs/acme");
    expect(list.status).toBe(200);
    expect(await list.text()).toContain("Notes");
  });

  it("refuses members", async () => {
    const env = await setup();
    await register(env, manifest({ scopes: MACHINE }));
    const acme = await org(env, "acme");
    const { page, res } = await installThroughPages(acme.member.browser, "notes", acme.id);
    // The page offers only the space they own: their personal workspace, never acme.
    expect(page.status).toBe(200);
    const offered = await page.text();
    expect(offered).not.toContain(acme.id);
    expect(offered).toContain("member&#39;s workspace");
    expect(res.status).toBe(403);
    expect(installations(env)).toHaveLength(0);
    // Members see the org's apps (none here) but get no controls for them.
    const console = await acme.member.browser.fetch("/orgs/acme");
    expect(console.status).toBe(200);
    expect(await console.text()).not.toContain("/apps/remove");
  });

  it("refuses an admin of another org, and a cross-origin post", async () => {
    const env = await setup();
    await register(env, manifest({ scopes: MACHINE }));
    const acme = await org(env, "acme");
    const globex = await org(env, "globex");
    expect((await installThroughPages(globex.owner.browser, "notes", acme.id)).res.status).toBe(403);
    const forged = await acme.owner.browser.fetch("/install", {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ app: "notes", organizationId: acme.id }).toString(),
    });
    expect(forged.status).toBe(403);
    expect(installations(env)).toHaveLength(0);
  });

  it("keeps one installation per org and app, reinstalling in place", async () => {
    const env = await setup();
    await register(env, manifest({ scopes: MACHINE }));
    const acme = await org(env, "acme");
    await installThroughPages(acme.owner.browser, "notes", acme.id);
    await installThroughPages(acme.owner.browser, "notes", acme.id);
    expect(installations(env)).toHaveLength(1);
    await acme.owner.browser.post("/orgs/acme/apps/remove", { app: "notes" });
    expect(installations(env)[0]!.status).toBe("removed");
    expect(await (await acme.owner.browser.fetch("/orgs/acme")).text()).not.toContain("Notes <form");
    await installThroughPages(acme.owner.browser, "notes", acme.id);
    expect(installations(env)).toHaveLength(1);
    expect(installations(env)[0]!.status).toBe("active");
  });

  it("lets an operator seed a first-party app in one org, and nothing else", async () => {
    const env = await setup();
    await register(env, manifest({ id: "operate", firstParty: true, scopes: MACHINE }));
    await register(env, manifest({ id: "notes", scopes: MACHINE }));
    const acme = await org(env, "acme");
    const seeded = await installFirstPartyApp(env.auth, env.config, { org: "acme", appId: "operate" }, { headers: env.operator });
    expect(seeded).toMatchObject({ organizationId: acme.id, appId: "operate", status: "active" });
    await expect(installFirstPartyApp(env.auth, env.config, { org: "acme", appId: "notes" }, { headers: env.operator })).rejects.toBeInstanceOf(InstallRefused);
    await expect(installFirstPartyApp(env.auth, env.config, { org: "acme", appId: "operate" }, { headers: acme.owner.headers })).rejects.toBeInstanceOf(InstallRefused);
    expect(installations(env).map((r) => r.appId)).toEqual(["operate"]);
  });
});

describe("what an installation grants on the bus", () => {
  const SUBSCRIBES = ["com.admetos.operate.task.*", "com.admetos.stored.memory.created"];
  const grant = async (env: Env, orgId: string, appId = "notes") => installationGrant((await env.auth.$context).adapter, orgId, appId);

  it("records the event types the manifest subscribes to at install, and answers them while installed", async () => {
    const env = await setup();
    await register(env, manifest({ scopes: MACHINE, subscribes: SUBSCRIBES }));
    const acme = await org(env, "acme");
    expect(await grant(env, acme.id)).toBeNull();
    await installThroughPages(acme.owner.browser, "notes", acme.id);
    const answer = await grant(env, acme.id);
    expect(answer?.subscribes).toEqual(SUBSCRIBES);
    expect(answer?.scopes.sort()).toEqual(["context:read", "events:publish", "events:subscribe", "org:read"]);
    expect(await grant(env, (await org(env, "globex")).id)).toBeNull();

    await acme.owner.browser.post("/orgs/acme/apps/remove", { app: "notes" });
    expect(await grant(env, acme.id)).toBeNull();
  });

  it("makes a receive-only filter visible on review and records it only at installation", async () => {
    const env = await setup();
    const standard = manifest({ scopes: MACHINE }) as Record<string, unknown>;
    const receive = (consumes: string[]) => register(env, { ...standard, events: { consumes } });
    await receive([SUBSCRIBES[0]!]);
    const acme = await org(env, "acme");
    const { page } = await installThroughPages(acme.owner.browser, "notes", acme.id);
    expect(await page.text()).toContain(SUBSCRIBES[0]);
    expect((await grant(env, acme.id))?.subscribes).toEqual(SUBSCRIBES.slice(0, 1));
    await receive(SUBSCRIBES);
    expect((await grant(env, acme.id))?.subscribes).toEqual(SUBSCRIBES.slice(0, 1));
    await installThroughPages(acme.owner.browser, "notes", acme.id);
    expect((await grant(env, acme.id))?.subscribes).toEqual(SUBSCRIBES);
    await receive([]);
    expect((await grant(env, acme.id))?.subscribes).toEqual([]);
  });

  it("shows changed permissions again and leaves the previous installation and audit alone until reviewed", async () => {
    const env = await setup();
    const standard = manifest({ scopes: MACHINE }) as Record<string, unknown>;
    await register(env, standard);
    const acme = await org(env, "acme");
    const browser = acme.owner.browser;
    const view = async () => (await browser.fetch("/install?app=notes")).text();
    const submit = (review?: string) => browser.post("/install", {
      app: "notes", organizationId: acme.id, ...(review ? { reviewedGrant: review } : {}),
    });
    const stamp = (page: string) => {
      const match = /name="reviewedGrant" value="(sha256:[0-9a-f]{64})"/.exec(page);
      expect(match).toBeTruthy();
      return match![1]!;
    };
    const audits = () => env.sqlite.prepare(`SELECT seq FROM auditLog WHERE action='installation.created' AND organizationId=?`).all(acme.id);
    const old = stamp(await view());
    await register(env, { ...standard, events: { consumes: SUBSCRIBES } });
    expect((await submit()).status).toBe(409);
    const changed = await submit(old);
    expect(changed.status).toBe(409);
    const replacement = await changed.text();
    expect(replacement).toContain("Review the current permissions");
    expect(replacement).toContain(SUBSCRIBES[1]);
    expect(installations(env)).toHaveLength(0);
    expect(audits()).toHaveLength(0);

    const current = stamp(replacement);
    expect(current).not.toBe(old);
    expect((await submit(current)).status).toBe(303);
    expect(audits()).toHaveLength(1);
    expect((await grant(env, acme.id))?.subscribes).toEqual(SUBSCRIBES);
    const previouslyGranted = installations(env);
    await register(env, manifest({ scopes: [...MACHINE, "context:write"], subscribes: ["com.admetos.*"] }));
    const stale = await submit(current);
    expect(stale.status).toBe(409);
    expect(installations(env)).toEqual(previouslyGranted);
    expect((await grant(env, acme.id))?.subscribes).toEqual(SUBSCRIBES);
    expect(audits()).toHaveLength(1);
    const updated = stamp(await stale.text());
    expect((await submit(updated)).status).toBe(303);
    expect(audits()).toHaveLength(2);
    expect((await grant(env, acme.id))?.subscribes).toEqual(["com.admetos.*"]);
    // Earlier direct requests still work for standard subscription manifests.
    expect((await submit()).status).toBe(303);
  });

  it("keeps endpoint-free additions out of the legacy implicit filter set", async () => {
    const env = await setup();
    const standard = manifest({ scopes: MACHINE, subscribes: [SUBSCRIBES[0]!] }) as { events: object };
    await register(env, { ...standard, events: { ...standard.events, consumes: SUBSCRIBES } });
    const acme = await org(env, "acme");
    await installThroughPages(acme.owner.browser, "notes", acme.id);
    expect((await grant(env, acme.id))?.subscribes).toEqual(SUBSCRIBES);
    env.sqlite.prepare(`update "appInstallation" set "subscribes" = null`).run();
    expect((await grant(env, acme.id))?.subscribes).toEqual([SUBSCRIBES[0]]);
    await installThroughPages(acme.owner.browser, "notes", acme.id);
    expect((await grant(env, acme.id))?.subscribes).toEqual(SUBSCRIBES);
  });

  it("narrows at once when the manifest narrows, and widens only when the workspace installs again", async () => {
    const env = await setup();
    await register(env, manifest({ scopes: MACHINE, subscribes: SUBSCRIBES }));
    const acme = await org(env, "acme");
    await installThroughPages(acme.owner.browser, "notes", acme.id);

    await register(env, manifest({ scopes: MACHINE, subscribes: ["com.admetos.operate.*"] }));
    expect((await grant(env, acme.id))?.subscribes).toEqual(["com.admetos.operate.task.*"]);
    await register(env, manifest({ scopes: MACHINE, subscribes: ["com.admetos.*"] }));
    expect((await grant(env, acme.id))?.subscribes).toEqual(SUBSCRIBES);
    await installThroughPages(acme.owner.browser, "notes", acme.id);
    expect((await grant(env, acme.id))?.subscribes).toEqual(["com.admetos.*"]);
  });

  it("grants no event types without events:subscribe, and reads rows from before grants were recorded as the manifest now", async () => {
    const env = await setup();
    await register(env, manifest({ scopes: ["openid", "org:read", "events:publish"] }));
    const acme = await org(env, "acme");
    await installThroughPages(acme.owner.browser, "notes", acme.id);
    expect(await grant(env, acme.id)).toEqual({ scopes: ["org:read", "events:publish"], subscribes: [] });

    await register(env, manifest({ scopes: MACHINE, subscribes: SUBSCRIBES }));
    await installThroughPages(acme.owner.browser, "notes", acme.id);
    env.sqlite.prepare(`update "appInstallation" set "subscribes" = null`).run();
    expect((await grant(env, acme.id))?.subscribes).toEqual(SUBSCRIBES);
  });
});

describe("machine tokens (client credentials)", () => {
  async function installed(scopes = MACHINE) {
    const env = await setup();
    const app = await register(env, manifest({ scopes }));
    const acme = await org(env, "acme");
    await installThroughPages(acme.owner.browser, "notes", acme.id);
    return { env, app, acme };
  }

  it("keeps token and directory lifetimes aligned across refresh, removal and immediate reinstall", async () => {
    const { env, app, acme } = await installed();
    const db = (await env.auth.$context).adapter;
    const reference = async () => {
      const token = (await sdkAppToken(env, app, { org: acme.id, resource: EVENTS_AUDIENCE })).access_token;
      const claims = await (await verifier(env, EVENTS_AUDIENCE)).verifyAccessToken(token);
      const directory = (await installationGrant(db, acme.id, "notes"))?.installation;
      expect(claims.org.installation).toEqual(directory);
      expect(directory).toBeDefined();
      return directory!;
    };
    const first = await reference();
    expect(first.generation).toBe(1);
    await installThroughPages(acme.owner.browser, "notes", acme.id);
    expect(await reference()).toEqual(first);
    for (const generation of [1, 2]) {
      await acme.owner.browser.post("/orgs/acme/apps/remove", { app: "notes" });
      const removed = await removedInstallationGrant(db, acme.id, "notes", first.id);
      expect(removed?.installation).toEqual({ id: first.id, generation });
      await installThroughPages(acme.owner.browser, "notes", acme.id);
      expect(await reference()).toEqual({ id: first.id, generation: generation + 1 });
    }
  });

  it("keeps a concurrent removal in force when a refresh resumes", async () => {
    const { env, acme } = await installed();
    const db = (await env.auth.$context).adapter;
    const changed = new Proxy(db, {
      get(target, key) {
        if (key !== "update") return Reflect.get(target, key);
        return async (input: Parameters<typeof db.update>[0]) => {
          await removeInstallation(db, { orgId: acme.id, appId: "notes", by: acme.owner.id });
          return target.update(input);
        };
      },
    });
    const refresh = install(changed, { orgId: acme.id, appId: "notes", by: acme.owner.id, declared: MACHINE });
    await expect(refresh).rejects.toThrow("Installation changed");
    expect(await installationGrant(db, acme.id, "notes")).toBeNull();
  });

  it("does not remove a new installation from an old observation", async () => {
    const { env, acme } = await installed();
    const db = (await env.auth.$context).adapter;
    const changed = new Proxy(db, {
      get(target, key) {
        if (key !== "update") return Reflect.get(target, key);
        return (input: Parameters<typeof db.update>[0]) => {
          // Two legacy status writes with an identical wall time.
          const flip = env.sqlite.prepare("UPDATE appInstallation SET status=? WHERE appId='notes' AND organizationId=?");
          flip.run("removed", acme.id);
          flip.run("active", acme.id);
          return target.update(input);
        };
      },
    });
    expect(await removeInstallation(changed, { orgId: acme.id, appId: "notes", by: acme.owner.id })).toBeNull();
    expect((await installationGrant(db, acme.id, "notes"))?.installation?.generation).toBe(2);
  });

  it("issues a short-lived app token for an org with an active installation, by slug or id", async () => {
    const { env, app, acme } = await installed();
    const res = await machine(env, app, { org: "acme" });
    expect(res.status).toBe(200);
    expect(res.json.refresh_token).toBeUndefined();
    expect(res.json.id_token).toBeUndefined();
    expect(res.json.expires_in).toBe(MACHINE_TOKEN_TTL_SECONDS);
    const claims = await (await verifier(env, appAudience("notes"))).verifyAccessToken(res.json.access_token as string);
    expect(claims).toMatchObject({ sub: app.clientId, client_id: app.clientId, app: "notes", org: { id: acme.id, slug: "acme", name: "ACME", role: "app" } });
    expect(claims.sid).toBeUndefined();
    expect(claims.act).toBeUndefined();
    expect(claims.scope.split(" ").sort()).toEqual(["context:read", "events:publish", "events:subscribe", "org:read"]);
    expect(decodeJwt(res.json.access_token as string).aud).toBe(appAudience("notes"));

    const byId = await sdkAppToken(env, app, { org: acme.id });
    expect((await (await verifier(env, appAudience("notes"))).verifyAccessToken(byId.access_token)).org.id).toBe(acme.id);
  });

  it("refuses an org without an installation, and an unknown or missing org", async () => {
    const { env, app } = await installed();
    await org(env, "globex");
    for (const org of ["globex", "nowhere", ""]) {
      const res = await machine(env, app, org ? { org } : {});
      expect(res.status).toBe(400);
      expect(res.json.error).toBe(org ? "invalid_grant" : "invalid_request");
    }
    await expect(sdkAppToken(env, app, { org: "globex" })).rejects.toBeInstanceOf(TokenRequestError);
  });

  it("answers a wrong secret before anything about installations", async () => {
    const { env, app } = await installed();
    for (const org of ["acme", "globex"]) {
      const res = await tokenRequest(env, { ...app, clientSecret: "wrong" }, new URLSearchParams({ grant_type: "client_credentials", org }));
      expect(res.status).toBe(401);
      expect(res.json.error).toBe("invalid_client");
    }
  });

  it("issues requested ∩ granted scopes, never a person's", async () => {
    const { env, app } = await installed();
    const narrow = await machine(env, app, { org: "acme", scope: "events:publish wallet:charge openid" });
    expect(narrow.status).toBe(200);
    expect(narrow.json.scope).toBe("events:publish");
    // Nothing requested is granted: refused, not widened.
    for (const scope of ["org:admin", "offline_access", "wallet:charge"]) {
      const res = await machine(env, app, { org: "acme", scope });
      expect(res.status).toBe(400);
      expect(res.json.error).toBe("invalid_scope");
    }
  });

  it("keeps to the scopes granted at install when the manifest later declares more", async () => {
    const { env, app } = await installed(["openid", "offline_access", "org:read"]);
    await register(env, manifest({ scopes: MACHINE }));
    const res = await machine(env, app, { org: "acme" });
    expect(res.status).toBe(200);
    expect(res.json.scope).toBe("org:read");
    const wider = await machine(env, app, { org: "acme", scope: "events:publish" });
    expect(wider.status).toBe(400);
    expect(wider.json.error).toBe("invalid_scope");
  });

  it("refuses new tokens once the installation is removed", async () => {
    const { env, app, acme } = await installed();
    expect((await machine(env, app, { org: "acme" })).status).toBe(200);
    await acme.owner.browser.post("/orgs/acme/apps/remove", { app: "notes" });
    const res = await machine(env, app, { org: "acme" });
    expect(res.status).toBe(400);
    expect(res.json.error).toBe("invalid_grant");
  });

  it("refuses the native (public) client", async () => {
    const env = await setup();
    const m = manifest({ scopes: MACHINE }) as { auth: Record<string, unknown> };
    m.auth.native = { redirectUris: ["http://127.0.0.1/callback"] };
    const app = await register(env, m);
    const acme = await org(env, "acme");
    await installThroughPages(acme.owner.browser, "notes", acme.id);
    const res = await env.app.request(`${ISSUER}/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: app.native!.clientId, org: "acme" }).toString(),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("unauthorized_client");
  });

  it("keeps audiences apart: the app's own, or the bus's alone, never another app's", async () => {
    const { env, app } = await installed();
    await register(env, manifest({ id: "ledger", scopes: MACHINE }));
    const bus = await sdkAppToken(env, app, { org: "acme", resource: EVENTS_AUDIENCE });
    const busClaims = await (await verifier(env, EVENTS_AUDIENCE)).verifyAccessToken(bus.access_token);
    expect(busClaims.scope.split(" ").sort()).toEqual(["events:publish", "events:subscribe"]);
    expect(busClaims.app).toBe("notes");
    await expect((await verifier(env, appAudience("notes"))).verifyAccessToken(bus.access_token)).rejects.toThrow();

    const own = await sdkAppToken(env, app, { org: "acme" });
    await expect((await verifier(env, EVENTS_AUDIENCE)).verifyAccessToken(own.access_token)).rejects.toThrow();

    for (const resource of [appAudience("ledger"), "https://elsewhere.example"]) {
      const res = await machine(env, app, { org: "acme", resource });
      expect(res.status).toBe(400);
      expect(res.json.error).toBe("invalid_target");
    }
    const both = new URLSearchParams({ grant_type: "client_credentials", org: "acme" });
    both.append("resource", EVENTS_AUDIENCE);
    both.append("resource", appAudience("notes"));
    expect((await tokenRequest(env, app, both)).json.error).toBe("invalid_target");
  });

  it("refuses the bus audience to an app whose manifest requests no bus scope", async () => {
    const { env, app } = await installed(["openid", "org:read", "context:read"]);
    const res = await machine(env, app, { org: "acme", resource: EVENTS_AUDIENCE });
    expect(res.status).toBe(400);
    expect(res.json.error).toBe("invalid_target");
  });
});

describe("a machine token on the event bus", () => {
  /** The events Worker's app over an in-memory D1, verifying with this issuer's JWKS. */
  async function bus(env: Env, opts: { sealing?: boolean } = {}) {
    const { d1, raw } = testD1();
    const key = opts.sealing ? await importSecretKey(btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))) : undefined;
    const jwks = createLocalJWKSet((await (await env.app.request(`${ISSUER}/.well-known/jwks.json`)).json()) as JSONWebKeySet);
    const verifier = admetosVerifier({ issuer: ISSUER, audience: EVENTS_AUDIENCE, jwks });
    const sent: QueueMessage[] = [];
    const queue = {
      async send(body: QueueMessage) {
        sent.push(body);
      },
      async sendBatch(msgs: Iterable<{ body: QueueMessage }>) {
        for (const m of msgs) sent.push(m.body);
      },
    } as unknown as Queue<QueueMessage>;
    const secretKey = () => (key ? Promise.resolve(key) : Promise.reject(new Error("not needed")));
    // What production's service binding calls: the same functions, against this Accounts.
    const installations = {
      grant: async (orgId: string, app: string) => installationGrant((await env.auth.$context).adapter, orgId, app),
      removedGrant: async (orgId: string, app: string, id: string) => removedInstallationGrant((await env.auth.$context).adapter, orgId, app, id),
    };
    const app = createEventsApp({ db: d1, queue, realtime: memoryProvider(), verify: (t) => verifier.verifyAccessToken(t), secretKey, installations });
    /** Webhooks the queue consumer sent, by endpoint. */
    const posts: { url: string; body: string }[] = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      posts.push({ url: String(input), body: String(init?.body) });
      return new Response("ok");
    }) as typeof globalThis.fetch;
    /** Run the queue consumer until nothing is left on the queue. */
    const drain = async (batches = Infinity) => {
      while (sent.length && batches-- > 0) {
        const messages = sent.splice(0).map((body, i) => ({ id: String(i), timestamp: new Date(), body, attempts: 1, ack() {}, retry() {} })) as unknown as Message<QueueMessage>[];
        await handleQueue({ messages }, { db: d1, queue, realtime: memoryProvider(), fetch, resolve: async () => ["93.184.216.34"], secretKey, installations });
      }
    };
    const call = async (method: string, path: string, token: string, body?: unknown) => {
      const res = await app.request(path, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    };
    return { raw, call, app, drain, posts };
  }

  function ev(app: string, orgid: string, actor: Pick<EventEnvelope, "actortype" | "actorid">): EventEnvelope {
    return createEvent({ source: `adm://${app}`, type: `com.admetos.${app}.digest.sent`, orgid, ...actor, data: { count: 3 } });
  }

  it("publishes as system in its org, reads its org, and nothing else", async () => {
    const env = await setup();
    const app = await register(env, manifest({ scopes: MACHINE, subscribes: ["com.admetos.notes.*"] }));
    await register(env, manifest({ id: "ledger", scopes: MACHINE }));
    const acme = await org(env, "acme");
    const globex = await org(env, "globex");
    await installThroughPages(acme.owner.browser, "notes", acme.id);
    const token = (await sdkAppToken(env, app, { org: "acme", resource: EVENTS_AUDIENCE })).access_token;
    const b = await bus(env);

    const ok = ev("notes", acme.id, { actortype: "system", actorid: "notes" });
    expect((await b.call("POST", "/v1/events", token, { events: [ok] })).status).toBe(200);
    expect(b.raw.prepare("SELECT orgid, publisher_app FROM events WHERE id = ?").get(ok.id)).toMatchObject({ orgid: acme.id, publisher_app: "notes" });

    // Another app's namespace, another app as the system actor, a user it is not, another org.
    expect((await b.call("POST", "/v1/events", token, { events: [ev("ledger", acme.id, { actortype: "system", actorid: "ledger" })] })).status).toBe(403);
    expect((await b.call("POST", "/v1/events", token, { events: [ev("notes", acme.id, { actortype: "system", actorid: "ledger" })] })).status).toBe(403);
    expect((await b.call("POST", "/v1/events", token, { events: [ev("notes", acme.id, { actortype: "user", actorid: acme.owner.id })] })).status).toBe(403);
    expect((await b.call("POST", "/v1/events", token, { events: [ev("notes", acme.id, { actortype: "user", actorid: app.clientId })] })).status).toBe(403);
    expect((await b.call("POST", "/v1/events", token, { events: [ev("notes", globex.id, { actortype: "system", actorid: "notes" })] })).status).toBe(403);

    const read = await b.call("GET", "/v1/events", token);
    expect(read.status).toBe(200);
    expect((read.json.events as EventEnvelope[]).map((e) => e.id)).toEqual([ok.id]);
    // org:admin is never a machine scope, and role "app" is not an admin role.
    expect((await b.call("GET", "/v1/consents", token)).status).toBe(403);
  });

  it("stops the moment the workspace removes the app, though the token has not expired", async () => {
    const env = await setup();
    const app = await register(env, manifest({ scopes: MACHINE, subscribes: ["com.admetos.notes.*"] }));
    const acme = await org(env, "acme");
    await installThroughPages(acme.owner.browser, "notes", acme.id);
    const token = (await sdkAppToken(env, app, { org: "acme", resource: EVENTS_AUDIENCE })).access_token;
    const b = await bus(env);
    const subscribe = (filter: string) => b.call("POST", "/v1/subscriptions", token, { filter, endpoint: "https://notes.example.com/events" });
    expect((await subscribe("com.admetos.operate.*")).status).toBe(403);
    expect((await subscribe("com.admetos.notes.*")).status).toBe(503); // granted; this bus has no sealing key

    await acme.owner.browser.post("/orgs/acme/apps/remove", { app: "notes" });
    const refused = await b.call("POST", "/v1/events", token, { events: [ev("notes", acme.id, { actortype: "system", actorid: "notes" })] });
    expect(refused).toEqual({ status: 403, json: { error: "notes is not installed in this workspace" } });
    expect((await subscribe("com.admetos.notes.*")).status).toBe(403);
    expect((await b.call("GET", "/v1/events", token)).status).toBe(403);
  });

  it("carries Accounts' member.removed to an app subscribed to com.admetos.accounts.member.*", async () => {
    const env = await setup();
    const app = await register(env, manifest({ scopes: MACHINE, subscribes: ["com.admetos.accounts.member.*"] }));
    const acme = await org(env, "acme");
    await installThroughPages(acme.owner.browser, "notes", acme.id);
    const token = (await sdkAppToken(env, app, { org: "acme", resource: EVENTS_AUDIENCE })).access_token;
    const b = await bus(env, { sealing: true });
    const sub = await b.call("POST", "/v1/subscriptions", token, { filter: "com.admetos.accounts.member.*", endpoint: "https://notes.example.com/events" });
    expect(sub.status).toBe(201);
    // Another namespace is not in the grant.
    expect((await b.call("POST", "/v1/subscriptions", token, { filter: "com.admetos.accounts.*", endpoint: "https://notes.example.com/events" })).status).toBe(403);

    const memberId = (env.sqlite.prepare(`select "id" from "member" where "userId" = ? and "organizationId" = ?`).get(acme.member.id, acme.id) as { id: string }).id;
    await acme.owner.browser.post("/orgs/acme/members/remove", { member: memberId });
    // Accounts publishes with its own token, over HTTP, as production does.
    const publisher = httpBusPublisher({
      eventsUrl: "https://events.admetos.test",
      token: async (o) => (await env.auth.api.platformBusToken({ body: { org: o } })).token,
      fetch: (input, init) => Promise.resolve(b.app.request(String(input), init)),
    });
    expect(await env.auth.security.outbox.drain(publisher)).toBe(1);

    const read = await b.call("GET", "/v1/events?type=com.admetos.accounts.member.removed", token);
    expect(read.status).toBe(200);
    const [event] = read.json.events as EventEnvelope[];
    expect(event).toMatchObject({
      type: ACCOUNTS_EVENT_TYPES.memberRemoved,
      source: "adm://accounts",
      subject: accountsUrn("person", acme.member.id),
      actortype: "system",
      actorid: "accounts",
      data: { org: acme.id, userId: acme.member.id, role: "member", reason: "removed" },
    });
    expect(b.raw.prepare("SELECT publisher_app FROM events WHERE id = ?").get(event!.id)).toEqual({ publisher_app: "accounts" });
  });

  it("checks the original lifetime of an already queued webhook after an unobserved removal", async () => {
    const env = await setup();
    const filter = "com.admetos.notes.*";
    const app = await register(env, manifest({ scopes: MACHINE, subscribes: [filter] }));
    const acme = await org(env, "acme");
    const install = async () => {
      await installThroughPages(acme.owner.browser, "notes", acme.id);
      return (await sdkAppToken(env, app, { org: acme.id, resource: EVENTS_AUDIENCE })).access_token;
    };
    const first = await install(), b = await bus(env, { sealing: true });
    const target = { webhookVersion: 1, orgId: acme.id, appId: "notes", filter, endpoint: "https://notes.example.com/first" };
    const saved = WebhookPreparation.parse((await b.call("POST", "/v1/webhooks/prepare", first, target)).json);
    const spare = WebhookPreparation.parse((await b.call("POST", "/v1/webhooks/prepare", first, target)).json);
    expect((await b.call("POST", `/v1/webhooks/${saved.binding.id}/activate`, first, saved.binding)).status).toBe(200);
    const publish = (token: string) => b.call("POST", "/v1/events", token, {
      events: [ev("notes", acme.id, { actortype: "system", actorid: "notes" })],
    });
    expect((await publish(first)).status).toBe(200);
    await b.drain(1);
    expect(b.raw.prepare("SELECT count(*) AS n FROM held_deliveries").get()).toEqual({ n: 1 });
    await acme.owner.browser.post("/orgs/acme/apps/remove", { app: "notes" });
    const second = await install();
    expect((await b.call("POST", "/v1/webhooks/prepare", first, target)).status).toBe(403);
    for (const token of [first, second]) {
      expect((await b.call("POST", `/v1/webhooks/${spare.binding.id}/activate`, token, spare.binding)).status).toBe(403);
    }
    await b.drain();
    expect(b.posts).toHaveLength(0);
    expect(b.raw.prepare("SELECT disabled_reason FROM subscriptions").get()).toEqual({ disabled_reason: "not_granted" });
    expect((await b.call("POST", `/v1/subscriptions/${saved.binding.id}/enable`, second, {})).status).toBe(403);
    const endpoint = "https://notes.example.com/second";
    const fresh = WebhookPreparation.parse((await b.call("POST", "/v1/webhooks/prepare", second, { ...target, endpoint })).json);
    expect(fresh.binding.installation).toEqual({ id: saved.binding.installation.id, generation: 2 });
    expect((await b.call("POST", `/v1/webhooks/${fresh.binding.id}/activate`, second, fresh.binding)).status).toBe(200);
    expect((await publish(second)).status).toBe(200);
    await b.drain();
    expect(b.posts.map(p => p.url)).toEqual([endpoint]);
  });

  it("keeps two delayed final notices distinct when both name the same Accounts row", async () => {
    const env = await setup(), filter = "com.admetos.accounts.*";
    const app = await register(env, manifest({ scopes: MACHINE, subscribes: [filter] }));
    const acme = await org(env, "acme"), b = await bus(env, { sealing: true });
    for (const generation of [1, 2]) {
      await installThroughPages(acme.owner.browser, "notes", acme.id);
      const token = (await sdkAppToken(env, app, { org: acme.id, resource: EVENTS_AUDIENCE })).access_token;
      const config = { webhookVersion: 1, orgId: acme.id, appId: "notes", filter, endpoint: "https://notes.example.com/" + generation };
      const { binding } = WebhookPreparation.parse((await b.call("POST", "/v1/webhooks/prepare", token, config)).json);
      expect(binding.installation.generation).toBe(generation);
      expect((await b.call("POST", `/v1/webhooks/${binding.id}/activate`, token, binding)).status).toBe(200);
      await acme.owner.browser.post("/orgs/acme/apps/remove", { app: "notes" });
    }
    const publisher = httpBusPublisher({
      eventsUrl: "https://events.admetos.test",
      token: async o => (await env.auth.api.platformBusToken({ body: { org: o } })).token,
      fetch: (input, init) => Promise.resolve(b.app.request(String(input), init)),
    });
    expect(await env.auth.security.outbox.drain(publisher)).toBe(2);
    await b.drain();
    expect(b.posts.map(p => [p.url, JSON.parse(p.body).data.generation])).toEqual([["https://notes.example.com/2", 2]]);
  });

  it("sends the removed app its own installation.removed once, then nothing", async () => {
    const env = await setup();
    const app = await register(env, manifest({ scopes: MACHINE, subscribes: ["com.admetos.accounts.*"] }));
    const acme = await org(env, "acme");
    await installThroughPages(acme.owner.browser, "notes", acme.id);
    const token = (await sdkAppToken(env, app, { org: "acme", resource: EVENTS_AUDIENCE })).access_token;
    const b = await bus(env, { sealing: true });
    const sub = await b.call("POST", "/v1/subscriptions", token, { filter: "com.admetos.accounts.*", endpoint: "https://notes.example.com/events" });
    expect(sub.status).toBe(201);
    const installationId = (env.sqlite.prepare(`select "id" from "appInstallation" where "appId" = 'notes'`).get() as { id: string }).id;

    await acme.owner.browser.post("/orgs/acme/apps/remove", { app: "notes" });
    // Accounts has removed it before publishing: the token is refused from this moment.
    expect((await b.call("GET", "/v1/events", token)).status).toBe(403);
    const publisher = httpBusPublisher({
      eventsUrl: "https://events.admetos.test",
      token: async (o) => (await env.auth.api.platformBusToken({ body: { org: o } })).token,
      fetch: (input, init) => Promise.resolve(b.app.request(String(input), init)),
    });
    expect(await env.auth.security.outbox.drain(publisher)).toBe(1);
    await b.drain();

    expect(b.posts).toHaveLength(1);
    expect(JSON.parse(b.posts[0]!.body)).toMatchObject({
      type: ACCOUNTS_EVENT_TYPES.installationRemoved,
      subject: accountsUrn("installation", installationId),
      data: { org: acme.id, appId: "notes", installationId, generation: 1 },
    });
    // The subscription and its sealed secret are gone with it.
    expect(b.raw.prepare("SELECT count(*) AS n FROM subscriptions").get()).toEqual({ n: 0 });

    // What Accounts answers for it: only that installation, only while it stays removed.
    const db = (await env.auth.$context).adapter;
    expect(await removedInstallationGrant(db, acme.id, "notes", installationId)).toMatchObject({ scopes: expect.arrayContaining(["events:subscribe"]), subscribes: ["com.admetos.accounts.*"] });
    expect(await removedInstallationGrant(db, acme.id, "notes", "inst_other")).toBeNull();
    expect(await removedInstallationGrant(db, "org_other", "notes", installationId)).toBeNull();
    await installThroughPages(acme.owner.browser, "notes", acme.id);
    expect(await removedInstallationGrant(db, acme.id, "notes", installationId)).toBeNull();
  });
});
