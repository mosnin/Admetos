import { describe, expect, it } from "vitest";
import { DEFAULT_CSP, SECURITY_HEADERS, withSecurityHeaders } from "../src/headers.js";

const NAMES = ["content-security-policy", "strict-transport-security", "x-content-type-options", "referrer-policy", "x-frame-options", "permissions-policy"];

describe("withSecurityHeaders", () => {
  it("adds the full set to a JSON response, with a CSP that loads nothing and refuses framing", () => {
    const res = withSecurityHeaders(Response.json({ ok: true }));
    for (const name of NAMES) expect(res.headers.get(name), name).toBe(SECURITY_HEADERS[name]);
    expect(res.headers.get("content-security-policy")).toBe(DEFAULT_CSP);
    expect(DEFAULT_CSP).toContain("default-src 'none'");
    expect(DEFAULT_CSP).toContain("frame-ancestors 'none'");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("strict-transport-security")).toMatch(/^max-age=\d{8,}; includeSubDomains$/);
  });

  it("keeps a page's own CSP and referrer policy, and fills in the rest", () => {
    const own = "default-src 'none'; style-src 'self'; frame-ancestors 'none'";
    const res = withSecurityHeaders(new Response("<!doctype html>", { headers: { "content-type": "text/html", "content-security-policy": own, "referrer-policy": "same-origin" } }));
    expect(res.headers.get("content-security-policy")).toBe(own);
    expect(res.headers.get("referrer-policy")).toBe("same-origin");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("permissions-policy")).toBe(SECURITY_HEADERS["permissions-policy"]);
  });

  it("copies a response whose headers are immutable, keeping status and body", async () => {
    const redirect = Response.redirect("https://accounts.example.com/next", 302);
    expect(() => redirect.headers.set("x-probe", "1")).toThrow();
    const res = withSecurityHeaders(redirect);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://accounts.example.com/next");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const body = withSecurityHeaders(new Response("hello", { status: 418 }));
    expect(body.status).toBe(418);
    expect(await body.text()).toBe("hello");
  });
});
