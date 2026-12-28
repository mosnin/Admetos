import { afterEach, describe, expect, it, vi } from "vitest";
import { FIRST_PARTY_SERVICE_IDS, RESERVED_APP_IDS } from "@admetos/contracts";
import { ManifestRejected } from "../src/clients.js";
import type { ManifestFetcher } from "../src/operator.js";
import { Browser, ISSUER, location, manifest, operatorBrowser, person, register, registerThroughPage, setup, textById, type Env } from "./helpers.js";

/** A network with named hosts: what each resolves to and what its well-known path answers. */
function network(hosts: Record<string, { addresses: string[]; answer?: () => Response }>) {
  const fetched: string[] = [];
  const fetcher: ManifestFetcher = {
    resolve: async (host) => hosts[host]?.addresses ?? [],
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      fetched.push(url.toString());
      expect(init?.redirect).toBe("manual");
      const answer = hosts[url.hostname]?.answer;
      if (!answer) throw new TypeError("unreachable");
      return answer();
    }) as typeof fetch,
  };
  return { fetcher, fetched };
}

const PUBLIC = "93.184.216.34";

function clientRows(env: Env) {
  return env.sqlite.prepare(`select * from "oauthClient"`).all() as Record<string, unknown>[];
}

/** Whether a client id and secret authenticate at the token endpoint. A wrong pair is invalid_client; a right one fails later, for want of an org. */
async function authenticates(env: Env, clientId: string, secret: string): Promise<boolean> {
  const res = await env.app.request(`${ISSUER}/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${btoa(`${clientId}:${secret}`)}` },
    body: new URLSearchParams({ grant_type: "client_credentials", scope: "org:read" }).toString(),
  });
  const json = (await res.json()) as { error?: string };
  return json.error !== "invalid_client";
}

afterEach(() => vi.restoreAllMocks());

describe("/operator/apps access", () => {
  it("sends the signed out to sign in, and back", async () => {
    const env = await setup();
    const res = await new Browser(env).fetch("/operator/apps");
    expect(res.status).toBe(303);
    expect(location(res)).toBe(`${ISSUER}/login?next=%2Foperator%2Fapps`);
  });

  it("is an unknown path to anyone but an operator", async () => {
    const env = await setup();
    const mallory = await person(env, "mallory@example.com");
    const unknown = await mallory.browser.fetch("/operator/nothing-here");
    for (const res of [
      await mallory.browser.fetch("/operator/apps"),
      await mallory.browser.post("/operator/apps/review", { manifest: JSON.stringify(manifest()) }),
      await mallory.browser.post("/operator/apps", { manifest: JSON.stringify(manifest()) }),
    ]) {
      expect(res.status).toBe(404);
      expect(res.status).toBe(unknown.status);
    }
    expect(clientRows(env)).toHaveLength(0);
  });

  it("refuses cross-origin posts, even an operator's", async () => {
    const env = await setup();
    const browser = await operatorBrowser(env);
    for (const path of ["/operator/apps/review", "/operator/apps"]) {
      const res = await browser.fetch(path, {
        method: "POST",
        headers: { origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ manifest: JSON.stringify(manifest()) }).toString(),
      });
      expect(res.status).toBe(403);
    }
    expect(clientRows(env)).toHaveLength(0);
  });

  it("shows an operator the form", async () => {
    const env = await setup();
    const res = await (await operatorBrowser(env)).fetch("/operator/apps");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const html = await res.text();
    expect(html).toContain('action="/operator/apps/review"');
    expect(html).toContain('name="origin"');
    expect(html).toContain('name="manifest"');
  });
});

describe("checking a manifest", () => {
  it("refuses ambiguous JSON at both review and confirm, without creating credentials", async () => {
    const env = await setup();
    const browser = await operatorBrowser(env);
    const text = JSON.stringify(manifest());
    const duplicate = '{"\\u0069d":"duplicate",' + text.slice(1);
    for (const path of ["/operator/apps/review", "/operator/apps"]) {
      for (const input of [duplicate, '{"padding":"' + "x".repeat(65536) + '",' + text.slice(1)]) {
        expect((await browser.post(path, { manifest: input })).status).toBe(400);
      }
    }
    expect(clientRows(env)).toHaveLength(0);
  });

  it("refuses an invalid manifest with its reasons, and registers nothing", async () => {
    const env = await setup();
    const browser = await operatorBrowser(env);
    const bad = { ...(manifest() as Record<string, unknown>), homepage: "http://notes.example.com", auth: { redirectUris: ["https://notes.example.com/cb"], scopes: ["email"] } };
    const res = await browser.post("/operator/apps/review", { manifest: JSON.stringify(bad) });
    expect(res.status).toBe(400);
    const html = await res.text();
    expect(html).toContain("homepage: must be https");
    expect(html).toContain("auth.scopes: openid is required");
    // Confirming it anyway is refused the same way.
    const forced = await browser.post("/operator/apps", { manifest: JSON.stringify(bad) });
    expect(forced.status).toBe(400);
    expect(await forced.text()).toContain("openid is required");
    expect((await browser.post("/operator/apps/review", { manifest: "{not json" })).status).toBe(400);
    expect(clientRows(env)).toHaveLength(0);
  });

  it("refuses the platform's own ids, on the page and in the registration itself", async () => {
    const env = await setup();
    const browser = await operatorBrowser(env);
    // Platform services that hold a first-party client (FIRST_PARTY_SERVICE_IDS) are tested below and in the contracts.
    for (const id of RESERVED_APP_IDS.filter((r) => !(FIRST_PARTY_SERVICE_IDS as readonly string[]).includes(r))) {
      const res = await browser.post("/operator/apps/review", { manifest: JSON.stringify(manifest({ id, firstParty: true })) });
      expect(res.status, id).toBe(400);
      expect(await res.text()).toContain(`id: ${id} is reserved for the platform`);
      await expect(register(env, manifest({ id, firstParty: true }))).rejects.toBeInstanceOf(ManifestRejected);
    }
    // The gateway's id belongs to the gateway's own first-party client, and nothing else.
    await expect(register(env, manifest({ id: "mcp" }))).rejects.toBeInstanceOf(ManifestRejected);
    expect(clientRows(env)).toHaveLength(0);
    await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
    expect(clientRows(env)).toHaveLength(1);
    // The agent layer's likewise (ADR 0027).
    await expect(register(env, manifest({ id: "agents" }))).rejects.toBeInstanceOf(ManifestRejected);
    await register(env, manifest({ id: "agents", firstParty: true, scopes: ["openid"] }));
    expect(clientRows(env)).toHaveLength(2);
    // And research's (ADR 0033).
    await expect(register(env, manifest({ id: "research" }))).rejects.toBeInstanceOf(ManifestRejected);
    await register(env, manifest({ id: "research", firstParty: true, scopes: ["openid"] }));
    expect(clientRows(env)).toHaveLength(3);
  });

  it("shows what will be registered", async () => {
    const env = await setup();
    const res = await (await operatorBrowser(env)).post("/operator/apps/review", { manifest: JSON.stringify({ ...(manifest() as object), mcp: { url: "https://notes.example.com/mcp" } }) });
    expect(res.status).toBe(200);
    const html = await res.text();
    for (const s of ["<code>notes</code>", "https://notes.example.com/callback", "<code>org:read</code>", "https://notes.example.com/mcp", ">Register<"]) expect(html).toContain(s);
    expect(html).not.toContain("Rotate secret");
    expect(clientRows(env)).toHaveLength(0);
  });
});

describe("fetching a manifest from an origin", () => {
  const served = () => Response.json(manifest());

  async function review(origin: string, net: ReturnType<typeof network>) {
    const env = await setup({ manifestFetcher: net.fetcher });
    const res = await (await operatorBrowser(env)).post("/operator/apps/review", { origin });
    return { res, html: await res.text() };
  }

  it("fetches the well-known path of a public https origin", async () => {
    const net = network({ "notes.example.com": { addresses: [PUBLIC], answer: served } });
    const { res, html } = await review("https://notes.example.com/some/page", net);
    expect(res.status).toBe(200);
    expect(net.fetched).toEqual(["https://notes.example.com/.well-known/admetos-app.json"]);
    expect(html).toContain("<code>notes</code>");
  });

  it("refuses http, odd ports, private and loopback addresses, without fetching", async () => {
    const net = network({
      "notes.example.com": { addresses: [PUBLIC], answer: served },
      "inside.example.com": { addresses: [PUBLIC, "10.0.0.7"], answer: served },
      "loop.example.com": { addresses: ["127.0.0.1"], answer: served },
    });
    const cases: [string, string][] = [
      ["http://notes.example.com", "must be https"],
      ["file:///etc/passwd", "must be https"],
      ["https://notes.example.com:8443", "default port"],
      ["https://10.0.0.7", "private"],
      ["https://[::1]", "private"],
      ["https://169.254.169.254", "private"],
      ["https://localhost", "public name"],
      ["https://inside.example.com", "non-public address 10.0.0.7"],
      ["https://loop.example.com", "non-public address 127.0.0.1"],
      ["https://user:pw@notes.example.com", "credentials"],
    ];
    for (const [origin, reason] of cases) {
      const { res, html } = await review(origin, net);
      expect(res.status, origin).toBe(400);
      expect(html, origin).toContain(reason);
    }
    expect(net.fetched).toEqual([]);
  });

  it("does not follow redirects", async () => {
    const net = network({ "notes.example.com": { addresses: [PUBLIC], answer: () => new Response(null, { status: 302, headers: { location: "http://10.0.0.7/" } }) } });
    const { res, html } = await review("https://notes.example.com", net);
    expect(res.status).toBe(400);
    expect(html).toContain("redirects are not followed");
    expect(net.fetched).toHaveLength(1);
  });

  it("refuses an answer that is too large, not JSON, or not a success", async () => {
    const big = "x".repeat(70 * 1024);
    for (const [answer, reason] of [
      [() => new Response(JSON.stringify({ pad: big })), "larger than 64 KB"],
      [() => new Response(JSON.stringify({ pad: big }), { headers: { "content-length": String(big.length + 10) } }), "larger than 64 KB"],
      [() => new Response("<html>"), "not JSON"],
      [() => new Response(new Uint8Array([0xff])), "not JSON"],
      [() => new Response('{"id":"notes","\\u0069d":"other"}'), "not JSON"],
      [() => new Response("gone", { status: 404 }), "returned 404"],
      [() => { throw new DOMException("slow", "TimeoutError"); }, "did not answer in time"],
    ] as [() => Response, string][]) {
      const { res, html } = await review("https://notes.example.com", network({ "notes.example.com": { addresses: [PUBLIC], answer } }));
      expect(res.status, reason).toBe(400);
      expect(html).toContain(reason);
    }
  });
});

describe("registering", () => {
  it("creates the app, shows its secret once and stores it hashed, and never logs it", async () => {
    const env = await setup();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const done = await registerThroughPage(env, { ...(manifest() as Record<string, unknown>), auth: { ...(manifest() as { auth: object }).auth, native: { redirectUris: ["http://127.0.0.1/callback"] } } });
    expect(done.page).toContain("Notes registered");
    expect(done.clientSecret).toBeTruthy();
    expect(done.nativeClientId).toBeTruthy();
    expect(await authenticates(env, done.clientId, done.clientSecret!)).toBe(true);

    const rows = clientRows(env);
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(JSON.stringify(row)).not.toContain(done.clientSecret!);
    const web = rows.find((r) => r.clientId === done.clientId)!;
    expect(web.softwareId).toBe("notes");
    expect(web.clientSecret).toBeTruthy();

    // The trail is an audit row, never the secret, and no log line carries the secret either.
    const trail = env.sqlite.prepare(`select * from "auditLog" where "action" = 'operator.app_registered'`).all() as Record<string, unknown>[];
    expect(trail).toHaveLength(1);
    expect(trail[0]).toMatchObject({ actorType: "operator", target: "notes" });
    expect(JSON.stringify(trail)).not.toContain(done.clientSecret!);
    const logged = log.mock.calls.map((c) => String(c[0]));
    expect(logged.join("\n")).not.toContain(done.clientSecret!);
  });

  it("updates an existing app without touching its secret", async () => {
    const env = await setup();
    vi.spyOn(console, "info").mockImplementation(() => {});
    const browser = await operatorBrowser(env);
    const first = await registerThroughPage(env, manifest(), { browser });
    const review = await browser.post("/operator/apps/review", { manifest: JSON.stringify({ ...(manifest() as object), name: "Notes 2" }) });
    const html = await review.text();
    expect(html).toContain("Rotate secret");
    expect(html).toContain(">Update<");

    const second = await registerThroughPage(env, { ...(manifest() as object), name: "Notes 2" }, { browser });
    expect(second.page).toContain("Notes 2 updated");
    expect(second.clientId).toBe(first.clientId);
    expect(second.clientSecret).toBeUndefined();
    expect(await authenticates(env, first.clientId, first.clientSecret!)).toBe(true);
    expect(clientRows(env)).toHaveLength(1);
  });

  it("moves an app to another origin only when the operator confirms it", async () => {
    const env = await setup();
    vi.spyOn(console, "info").mockImplementation(() => {});
    const browser = await operatorBrowser(env);
    const first = await registerThroughPage(env, manifest(), { browser });
    const base = manifest() as { homepage: string; auth: Record<string, unknown> };
    const elsewhere = {
      ...base,
      homepage: "https://elsewhere.example.net",
      auth: { ...base.auth, redirectUris: ["https://elsewhere.example.net/callback"], backchannelLogoutUri: "https://elsewhere.example.net/logout" },
    };

    const review = await (await browser.post("/operator/apps/review", { manifest: JSON.stringify(elsewhere) })).text();
    expect(review).toContain(`Move from ${new URL(base.homepage).origin}`);

    const refused = await browser.post("/operator/apps", { manifest: JSON.stringify(elsewhere) });
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("Confirm the move");
    const unchanged = await registerThroughPage(env, manifest(), { browser });
    expect(unchanged.clientId).toBe(first.clientId);

    const moved = await registerThroughPage(env, elsewhere, { browser, move: true });
    expect(moved.clientId).toBe(first.clientId);
    const again = await (await browser.post("/operator/apps/review", { manifest: JSON.stringify(elsewhere) })).text();
    expect(again).not.toContain("Move from");
  });

  it("rotates the secret only when asked", async () => {
    const env = await setup();
    vi.spyOn(console, "info").mockImplementation(() => {});
    const browser = await operatorBrowser(env);
    const first = await registerThroughPage(env, manifest(), { browser });
    const rotated = await registerThroughPage(env, manifest(), { browser, rotate: true });
    expect(rotated.clientId).toBe(first.clientId);
    expect(rotated.clientSecret).toBeTruthy();
    expect(rotated.clientSecret).not.toBe(first.clientSecret);
    expect(textById(rotated.page, "client-secret")).toBe(rotated.clientSecret);
    expect(await authenticates(env, first.clientId, first.clientSecret!)).toBe(false);
    expect(await authenticates(env, first.clientId, rotated.clientSecret!)).toBe(true);
  });
});
