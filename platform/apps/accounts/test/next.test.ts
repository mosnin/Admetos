import { describe, expect, it } from "vitest";
import { safeNext } from "../src/app.js";
import { Browser, ISSUER, person, setup } from "./helpers.js";

/** Where a browser goes for this Location, read against the issuer as a browser reads it. */
function landsOn(location: string | null): string {
  if (!location) throw new Error("no redirect");
  return new URL(location, ISSUER).origin;
}

describe("where a sign-in continues to", () => {
  it("keeps a path on this origin", () => {
    expect(safeNext("/")).toBe("/");
    expect(safeNext("/orgs/acme?tab=apps#top")).toBe("/orgs/acme?tab=apps#top");
    expect(safeNext("/oauth2/authorize?client_id=a&scope=openid%20email")).toBe("/oauth2/authorize?client_id=a&scope=openid%20email");
  });

  it("refuses anything a browser would read as another origin", () => {
    for (const value of [
      "//evil.example/",
      "/a/..//evil.example/",
      "/a/../..//evil.example/x?y#z",
      "/./..//evil.example/",
      "/%2e%2e//evil.example/",
      "/a/..//[/",
      "/\\evil.example/",
      "/\t/evil.example/",
      "/\n/evil.example/",
      "/\r/evil.example/",
      "\t//evil.example/",
      "/\u0000/evil.example/",
      "https://evil.example/",
      "evil.example",
      "javascript:alert(1)",
      "",
    ]) {
      expect(safeNext(value), JSON.stringify(value)).toBeUndefined();
    }
    expect(safeNext(undefined)).toBeUndefined();
    expect(safeNext(null)).toBeUndefined();
  });

  it("never sends a signed-in person to another origin from /verify", async () => {
    const env = await setup();
    const ada = await person(env, "ada@example.com");
    for (const next of ["/\t/evil.example/", "/\\/evil.example/", "//evil.example/", "/a/..//evil.example/", "/a/..//[/"]) {
      const res = await ada.browser.fetch(`/verify?next=${encodeURIComponent(next)}`);
      expect(res.status, JSON.stringify(next)).toBe(302);
      expect(landsOn(res.headers.get("location")), JSON.stringify(next)).toBe(new URL(ISSUER).origin);
    }
  });

  it("never sends a person to another origin after the password step", async () => {
    const env = await setup();
    await person(env, "ed@example.com");
    const res = await new Browser(env).post("/login/password", { email: "ed@example.com", password: "correct horse battery", next: "/\t/evil.example/" });
    expect(res.status).toBe(303);
    expect(landsOn(res.headers.get("location"))).toBe(new URL(ISSUER).origin);
    const normalized = await new Browser(env).post("/login/password", { email: "ed@example.com", password: "correct horse battery", next: "/a/..//evil.example/" });
    expect(normalized.status).toBe(303);
    expect(landsOn(normalized.headers.get("location"))).toBe(new URL(ISSUER).origin);
  });
});
