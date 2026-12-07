import { describe, expect, it } from "vitest";
import { decide, forwardHeaders, parseConfig } from "../src/router.js";

const config = parseConfig(
  JSON.stringify({
    hosts: {
      "operate.to": { site: "https://operate-site.pages.dev", app: "https://operate-app.example.net" },
      "docs.operate.to": { site: "https://operate-docs.pages.dev" },
    },
  }),
);

describe("apex router", () => {
  it("serves marketing pages from the site and falls back to the app on a miss", () => {
    expect(decide("https://operate.to/pricing?x=1", config)).toEqual({
      kind: "proxy",
      target: "site",
      url: "https://operate-site.pages.dev/pricing?x=1",
      fallbackToApp: true,
    });
  });
  it("sends app paths to the app, on segment boundaries only", () => {
    expect(decide("https://operate.to/dashboard/l/1", config)).toMatchObject({ target: "app", url: "https://operate-app.example.net/dashboard/l/1" });
    expect(decide("https://operate.to/sign-in", config)).toMatchObject({ target: "app" });
    expect(decide("https://operate.to/.well-known/admetos-app.json", config)).toMatchObject({ target: "app" });
    expect(decide("https://operate.to/apiary", config)).toMatchObject({ target: "site" });
  });
  it("serves docs hosts from their site with no app fallback", () => {
    expect(decide("https://docs.operate.to/mcp", config)).toMatchObject({ target: "site", fallbackToApp: false });
  });
  it("redirects www to the apex and refuses hosts it does not know", () => {
    expect(decide("https://www.operate.to/a?b=1", config)).toEqual({ kind: "redirect", location: "https://operate.to/a?b=1" });
    expect(decide("https://evil.example/", config)).toEqual({ kind: "unknown-host" });
  });
  it("refuses origins that are not bare https origins", () => {
    for (const site of ["http://x.dev", "https://x.dev/path", "https://u:p@x.dev"])
      expect(() => parseConfig(JSON.stringify({ hosts: { "a.to": { site } } }))).toThrow();
  });
  it("replaces client-supplied forwarding headers", () => {
    const h = forwardHeaders(new Headers({ "x-forwarded-host": "evil.example", forwarded: "for=1.2.3.4", cookie: "a=1" }), "operate.to", "9.9.9.9");
    expect(h.get("x-forwarded-host")).toBe("operate.to");
    expect(h.get("forwarded")).toBeNull();
    expect(h.get("x-forwarded-for")).toBe("9.9.9.9");
    expect(h.get("cookie")).toBe("a=1");
  });
});
