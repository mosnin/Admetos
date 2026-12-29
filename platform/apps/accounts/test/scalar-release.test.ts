import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ISSUER, cheapPasswordHasher, operatorBrowser, org, setup } from "./helpers.js";
import { scalarSite, preview, production, scalarPath } from "../src/scalar-site.js";
import type { ManifestFetcher } from "../src/operator.js";

function document(site = production as string) {
  const address = (path: string) => site + path;
  return {
    manifestVersion: 1, id: "scalar", name: site === preview ? "Scalar Preview" : "Scalar",
    description: "CRM for sales teams and agents.", homepage: site, publisher: { name: "Admetos", url: site, firstParty: true },
    auth: {
      redirectUris: [address("/api/auth/admetos/callback")],
      postLogoutRedirectUris: [address("/")],
      backchannelLogoutUri: address("/api/auth/admetos/backchannel-logout"),
      scopes: ["openid", "profile", "email", "org:read", "events:publish", "events:subscribe",
        "events:read", "context:read", "context:write", "wallet:read", "wallet:charge", "research:read",
        "research:run", "catalog:call"],
      agents: { scopes: ["context:read", "context:write"] },
    },
    mcp: { url: address("/api/mcp/mcp"), tools: [
      { name: "sales_analytics", effect: "read" }, { name: "enrich_entity", effect: "external", areas: ["billing"] },
    ] },
    events: {
      publishes: [{ type: "com.admetos.scalar.contact.created" }],
      subscribes: [{ filter: "com.admetos.tellme.response.submitted", endpoint: address("/api/webhooks/admetos") }],
    },
    objects: [
      ["contact", "person", "/crm/{id}"], ["company", "organization", "/crm/entity/{id}"],
      ["deal", "work", "/o/deal/{id}"], ["conversation", "thread", "/crm/{id}#conversations"],
      ["claim", "claim", "/o/claim/{id}"],
    ].map(([kind, is, path]) => ({ kind, is, url: address(path!) })),
  };
}

const digest = (text: string) => "sha256:" + createHash("sha256").update(text).digest("hex");
function fields(html: string) {
  return Object.fromEntries(Array.from(html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]+)">/g),
    m => [m[1]!, m[2]!]));
}

async function fixture() {
  const delivery = { text: JSON.stringify(document()), reads: 0, calls: [] as string[] };
  const net: ManifestFetcher = {
    resolve: async host => host === "www.tryscalar.xyz" ? ["93.184.216.34"] : [],
    fetch: (async (url: RequestInfo | URL, opts?: RequestInit) => {
      delivery.reads++;
      delivery.calls.push(String(url));
      expect(opts?.redirect).toBe("manual");
      const headers = new Headers(opts?.headers);
      expect(headers.has("cookie") || headers.has("authorization")).toBe(false);
      return new Response(delivery.text);
    }) as typeof fetch,
  };
  const env = await setup({ passwordHasher: cheapPasswordHasher, manifestFetcher: net });
  const op = await operatorBrowser(env);
  const review = (scalarPin = digest(delivery.text)) => op.post(scalarPath + "/review", { scalarPin });
  const apply = (v: Record<string, string>) => op.post("/operator/apps", { confirmed: "yes", ...v });
  const row = () => env.sqlite.prepare("select name,uri from oauthClient where softwareId='scalar'").get();
  return { delivery, env, op, review, apply, row };
}

describe("Scalar release checks in Accounts", () => {
  it("uses only a fixed origin for each explicitly configured issuer", () => {
    const test = "https://accounts.scalar-test.example";
    expect(scalarSite(ISSUER)).toBe(production);
    expect(scalarSite("https://admetos.si")).toBe(production);
    expect(scalarSite(test, test)).toBe(preview);
    expect(scalarSite(test)).toBeUndefined();
    expect(scalarSite(test, "https://accounts.alt.example")).toBeUndefined();
    expect(scalarSite(ISSUER, "")).toBeUndefined();
    for (const value of [ISSUER, "https://admetos.si", "https://tenant.admetos.org", "https://tenant.admetos.si",
      production, preview, "https://admetos-accounts.mosninco.workers.dev", "http://issuer.example",
      "https://issuer.example:8443", "https://issuer.example/path", "https://127.0.0.1", "https://localhost",
      "https://issuer.example/?site=demo", "https://user@issuer.example", "https://issuer.example."])
      expect(scalarSite(value, value)).toBeUndefined();
  });

  it("requires operator access, the correct origin, a fresh review and explicit confirmation", async () => {
    const { delivery, env, op, review, apply, row } = await fixture();
    const pin = digest(delivery.text);
    const path = scalarPath + "?release=" + encodeURIComponent(pin);
    const team = await org(env, "scalar-team");
    expect((await team.owner.browser.fetch(path)).status).toBe(404);
    expect((await team.owner.browser.post(scalarPath + "/review", { scalarPin: pin })).status).toBe(404);
    expect((await op.fetch(scalarPath + "/review", { method: "POST", headers: { origin: "https://other.example" } })).status).toBe(403);
    expect((await op.fetch(scalarPath + "?release=invalid")).status).toBe(400);
    expect(await (await op.fetch(path)).text()).toContain(pin);
    expect(delivery.reads).toBe(0);
    expect(row()).toBeUndefined();
    const draft = await review();
    expect(draft.status).toBe(200);
    const html = await draft.text();
    expect(html).toContain("sales_analytics");
    expect(html).toContain("enrich_entity");
    expect(html).not.toContain('name="manifest"');
    const data = fields(html);
    expect(data.scalarPin).toBe(pin);
    expect(data.approval).toBeTruthy();
    expect((await op.post("/operator/apps", data)).status).toBe(400);
    for (const extra of ["preset", "manifest", "move", "rotate", "origin", "guided"])
      expect((await apply({ ...data, [extra]: "yes" })).status).toBe(400);
    expect((await apply({ ...data, until: "1" })).status).toBe(400);
    expect(delivery.reads).toBe(1);
    expect((await apply({ ...data, approval: "obsolete" })).status).toBe(409);
    const before = delivery.text;
    delivery.text += "\n";
    expect((await apply(data)).status).toBe(409);
    expect(row()).toBeUndefined();
    delivery.text = before;
    const registered = await apply(data);
    expect(registered.status).toBe(200);
    expect(registered.headers.get("cache-control")).toBe("no-store");
    expect(registered.headers.get("content-security-policy")).toContain("script-src 'none'");
    const result = await registered.text();
    expect(result.includes('id="client-secret"')).toBe(true);
    expect(result.includes("<script")).toBe(false);
    expect(row()).toEqual({ name: "Scalar", uri: production });
    expect((await apply(data)).status).toBe(409);
    const current = await (await review()).text();
    expect(current).toContain("Registration matches this release.");
    expect(current).not.toContain('name="approval"');
    expect(current).not.toContain('id="client-secret"');
    expect(env.sqlite.prepare("select count(*) as n from appInstallation where appId='scalar'").get()).toEqual({ n: 0 });
    expect(new Set(delivery.calls)).toEqual(new Set([production + "/.well-known/admetos-app.json"]));
  });

  it("compares changes, invalidates a stale review and preserves existing credentials on update", async () => {
    const { delivery, env, review, apply } = await fixture();
    const submit = async () => fields(await (await review()).text());
    expect((await apply(await submit())).status).toBe(200);
    const updated = document();
    updated.mcp.tools.push({ name: "sales_operations", effect: "read" });
    delivery.text = JSON.stringify(updated);
    const html = await (await review()).text();
    expect(html).toContain("Tool policy changes");
    const saved = fields(html);
    env.sqlite.prepare("update oauthClient set name='Predecessor' where softwareId='scalar'").run();
    expect((await apply(saved)).status).toBe(409);
    const done = await apply(await submit());
    expect(done.status).toBe(200);
    expect((await done.text()).includes('id="client-secret"')).toBe(false);
    expect((await apply(saved)).status).toBe(409);
    expect(env.sqlite.prepare("select count(*) as n from auditLog where action='operator.app_registered' and target='scalar'").get()).toEqual({ n: 2 });
    env.sqlite.prepare("update oauthClient set disabled=1 where softwareId='scalar'").run();
    expect((await review()).status).toBe(409);
  });

  it("holds drift, unsupported issuers, unexpected scopes and moves between environments", async () => {
    const { delivery, op, review, row, env } = await fixture();
    const original = delivery.text;
    for (const different of ["\ufeff" + original, original + " ", original.replace("sales_analytics", "sales_work")]) {
      delivery.text = different;
      expect((await review(digest(original))).status).toBe(409);
    }
    for (const different of [
      JSON.stringify(document(preview)), original.replace("/api/mcp/mcp", "/other"),
      original.replace("/api/auth/admetos/callback", "/callback"),
      original.replace("catalog:call", "offline_access"), original.replace("/api/webhooks/admetos", "/other"),
      original.replace("/crm/{id}", "/other/{id}"), original.replace('"firstParty":true', '"firstParty":false'),
    ]) {
      delivery.text = different;
      expect((await review()).status).toBe(409);
    }
    const manifest = JSON.stringify(document(preview));
    expect((await op.post("/operator/apps/review", { manifest })).status).toBe(409);
    expect((await op.post("/operator/apps", { manifest, move: "true" })).status).toBe(409);
    expect(row()).toBeUndefined();
    expect((await op.post("/operator/apps", { manifest: original })).status).toBe(200);
    env.sqlite.prepare("update oauthClient set uri=? where softwareId='scalar'").run(preview);
    expect((await op.post("/operator/apps", { manifest: original, move: "true" })).status).toBe(409);
    expect(row()).toMatchObject({ uri: preview });
  });
});
