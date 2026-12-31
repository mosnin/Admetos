import { describe, expect, it } from "vitest";
import type { RegisteredApp } from "../src/clients.js";
import { catalog } from "../src/products.js";
import { signInApps, signInManifest, signInPath } from "../src/sign-in-apps.js";
import {
  Browser, ISSUER, appAudience, cheapPasswordHasher, consent, exchange, follow, location,
  operatorBrowser, queryOf, setup, signUpThroughPages, startAuthorize, textById, verifier,
} from "./helpers.js";

describe("Application sign in", () => {
  it("requires operator access, address confirmation and a supported product", async () => {
    const env = await setup({ passwordHasher: cheapPasswordHasher });
    const guest = new Browser(env);
    expect(new URL(location(await guest.fetch(signInPath))).searchParams.get("next")).toBe(signInPath);
    const operator = await operatorBrowser(env);
    const directory = await (await operator.fetch(signInPath)).text();
    for (const item of catalog) expect(directory.split(">" + item.name + "<")).toHaveLength(2);
    for (const item of signInApps) expect(catalog.some(product => product.id === item.id)).toBe(true);
    expect(directory).not.toContain("?app=poggle");
    expect((await operator.fetch(signInPath + "?app=poggle")).status).toBe(404);
    const confirmed = "yes";
    const invalid: Record<string, string>[] = [{ preset: "poggle", confirmed }, { preset: "govern" },
      { preset: "govern", confirmed, rotate: "true" }, { preset: "govern", confirmed, manifest: "{}" }];
    for (const fields of invalid) {
      expect((await operator.post("/operator/apps", fields)).status).toBe(400);
    }
    expect(env.sqlite.prepare("select count(*) as n from oauthClient").get()).toMatchObject({ n: 0 });
  });

  it("issues separate grants to one account in one workspace and delivers a signed logout to each client", async () => {
    const env = await setup({ passwordHasher: cheapPasswordHasher });
    const operator = await operatorBrowser(env);
    const browser = new Browser(env);
    const clients = new Map<string, string>();
    let subject: string | undefined;
    let session: string | undefined;
    for (const product of signInApps) {
      const manifest = signInManifest(product);
      const redirectUri = manifest.auth.redirectUris[0]!;
      const path = signInPath + "?app=" + product.id;
      const page = await (await operator.fetch(path)).text();
      expect(page).toContain(redirectUri);
      expect(page).toContain(manifest.auth.backchannelLogoutUri);
      const fields = { preset: product.id, confirmed: "yes" };
      const res = await operator.post("/operator/apps", fields);
      const html = await res.text();
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toContain("no-store");
      const clientId = textById(html, "client-id")!;
      const clientSecret = textById(html, "client-secret")!;
      expect(Boolean(clientId && clientSecret)).toBe(true);
      clients.set(manifest.auth.backchannelLogoutUri, clientId);
      const again = await (await operator.fetch(path)).text();
      expect(again.includes(clientSecret)).toBe(false);
      expect(again).not.toContain('name="preset"');
      expect((await operator.post("/operator/apps", fields)).status).toBe(400);
      const row = env.sqlite.prepare("select grantTypes from oauthClient where clientId = ?").get(clientId) as { grantTypes: string };
      expect(row.grantTypes).not.toContain("client_credentials");
      const scopes = manifest.auth.scopes;
      const app: RegisteredApp = { appId: product.id, clientId, clientSecret, audience: appAudience(product.id), scopes, created: true };
      const pending = await startAuthorize(app, { scopes, redirectUri });
      let step = !subject
        ? await signUpThroughPages(env, browser, pending, { email: "shared@example.com", org: "engineering" })
        : await follow(browser, pending.url);
      const team = env.sqlite.prepare("select id from organization where slug = ?").get("engineering") as { id: string };
      if (new URL(step.url).pathname === "/select-org") {
        const after = await browser.post("/select-org", { organizationId: team.id, oauth_query: queryOf(step.url) });
        step = await follow(browser, location(after));
      }
      expect(new URL(step.url).pathname).toBe("/consent");
      const cb = new URL(await consent(browser, step.url));
      expect(cb.origin + cb.pathname).toBe(redirectUri);
      expect(cb.searchParams.get("state")).toBe(pending.state);
      const tokens = await exchange(env, app, cb.searchParams.get("code")!, pending.verifier, redirectUri);
      expect(tokens.status).toBe(200);
      const claims = await (await verifier(env, app.audience)).verifyAccessToken(tokens.json.access_token as string, ["org:read"]);
      expect(claims.org.id).toBe(team.id);
      subject ??= claims.sub;
      session ??= claims.sid;
      expect(claims.sub).toBe(subject);
      expect(claims.sid).toBe(session);
      expect(Boolean(tokens.json.refresh_token)).toBe(product.id === "tellme");
    }
    expect((await browser.fetch(signInPath)).status).toBe(404);
    expect((await browser.post("/operator/apps", { preset: "govern", confirmed: "yes" })).status).toBe(404);
    expect(new Set(clients.values()).size).toBe(signInApps.length);
    const logout = await browser.fetch("/sign-out", { method: "POST", headers: { origin: ISSUER, "content-type": "application/json" }, body: "{}" });
    expect(logout.status).toBe(200);
    expect(env.deliveries).toHaveLength(clients.size);
    for (const d of env.deliveries) {
      const clientId = clients.get(d.uri);
      expect(clientId).toBeTruthy();
      const token = await (await verifier(env, clientId!)).verifyLogoutToken(d.token);
      expect(token).toMatchObject({ sub: subject, sid: session });
      clients.delete(d.uri);
    }
    expect(clients.size).toBe(0);
  }, 60_000);
});
