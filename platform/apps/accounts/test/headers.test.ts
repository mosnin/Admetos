import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_CSP, SECURITY_HEADERS, withSecurityHeaders } from "@admetos/sdk/headers";
import { codePage, namePage, page, passwordPage } from "../src/pages.js";
import { setup } from "./helpers.js";

const BASE = SECURITY_HEADERS;

function expectBaseline(res: Response, label: string, policy = BASE["referrer-policy"]) {
  for (const name of ["strict-transport-security", "x-content-type-options", "x-frame-options", "permissions-policy"]) {
    expect(res.headers.get(name), `${label}: ${name}`).toBe(BASE[name]);
  }
  expect(res.headers.get("referrer-policy"), label).toBe(policy);
  const csp = res.headers.get("content-security-policy") ?? "";
  expect(csp, `${label}: csp`).toContain("frame-ancestors 'none'");
  expect(csp, `${label}: csp`).toContain("default-src 'none'");
}

describe("security headers on every Accounts answer", () => {
  it("pages keep their own CSP and gain the rest", async () => {
    const env = await setup({ google: { clientId: "g-client", clientSecret: "g-secret" } });
    const res = await env.app.request("/login");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/html/);
    expectBaseline(res, "GET /login", "strict-origin");
    // The page's own policy (same-origin styles), not the API default.
    expect(res.headers.get("content-security-policy")).toContain("style-src 'self'");
    expect(res.headers.get("content-security-policy")).not.toBe(DEFAULT_CSP);
  });

  it("keeps sign-in queries out of the referrer and rejects opaque and foreign origins", async () => {
    const { app } = await setup();
    const form = await app.request("/login/password?next=%2Ffiles");
    expectBaseline(form, "GET /login/password", "strict-origin");
    for (const origin of ["null", "https://foreign.example"]) {
      const res = await app.request("/login", {
        method: "POST",
        headers: { origin, "content-type": "application/x-www-form-urlencoded" },
        body: "email=reader%40example.test",
      });
      expect(res.status).toBe(403);
      expectBaseline(res, "refused POST");
    }
  });
  it("preserves the browser origin for forms without disclosing the path or query", () => {
    const email = "pilot@example.com";
    for (const res of [
      codePage({ email }),
      passwordPage({ email }),
      namePage({ next: "/account" }),
      page("Account", '<form method="post" action="/orgs"></form>', 200, { layout: "console" }),
    ]) {
      expectBaseline(withSecurityHeaders(res), "form document", "strict-origin");
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    expectBaseline(withSecurityHeaders(page("Info", "<p>Read only</p>")), "no form");
  });

  it("JSON, redirects and Better Auth's own endpoints get the default set", async () => {
    const env = await setup();
    for (const path of ["/.well-known/openid-configuration", "/api/auth/jwks", "/", "/no-such-page"]) {
      const res = await env.app.request(path);
      expectBaseline(res, `GET ${path} (${res.status})`);
      if (!(res.headers.get("content-type") ?? "").startsWith("text/html")) {
        expect(res.headers.get("content-security-policy"), path).toBe(DEFAULT_CSP);
      }
    }
  });

  it("static assets carry the same set (public/_headers matches the SDK)", () => {
    const file = readFileSync(new URL("../public/_headers", import.meta.url), "utf8");
    const declared = Object.fromEntries(
      file
        .split("\n")
        .slice(1)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => {
          const i = l.indexOf(":");
          return [l.slice(0, i).toLowerCase(), l.slice(i + 1).trim()];
        }),
    );
    expect(file.split("\n")[0]).toBe("/*");
    expect(declared).toEqual({ ...BASE });
  });
});
