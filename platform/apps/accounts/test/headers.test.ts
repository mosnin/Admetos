import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_CSP, SECURITY_HEADERS, withSecurityHeaders } from "@admetos/sdk/headers";
import { page } from "../src/pages.js";
import { setup } from "./helpers.js";

const BASE = SECURITY_HEADERS;

function expectBaseline(res: Response, label: string, referrer = BASE["referrer-policy"]) {
  expect(res.headers.get("referrer-policy"), label).toBe(referrer);
  for (const name of ["strict-transport-security", "x-content-type-options", "x-frame-options", "permissions-policy"]) {
    expect(res.headers.get(name), `${label}: ${name}`).toBe(BASE[name]);
  }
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

  it("uses an origin-only policy for native forms in either page layout", () => {
    for (const layout of ["auth", "console"] as const) {
      const form = page("Confirm", '<form method="post" action="/logout"></form>', 200, { layout });
      expectBaseline(withSecurityHeaders(form), layout, "strict-origin");
      expectBaseline(withSecurityHeaders(page("Done", "<p>Saved</p>", 200, { layout })), layout);
    }
  });

  it("keeps the same-origin requirement for form submissions", async () => {
    const { app } = await setup();
    for (const origin of ["null", "https://other.example"]) {
      const res = await app.request("/login", {
        method: "POST",
        headers: { origin, "content-type": "application/x-www-form-urlencoded" },
        body: "email=member%40example.com",
      });
      expect(res.status).toBe(403);
    }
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
