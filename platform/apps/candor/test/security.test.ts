// Adapted from Atrium (Apache-2.0), mosnin/agentic-dataroom@aec71af — modified for Candor
import { describe, expect, it } from "vitest";
import { ADA, ORG_A, ORG_B, world } from "./harness.js";
import { guest, lastCode, setUpPortal } from "./portal-kit.js";

/**
 * Guest access, attacked: Atrium's link-access cases (allow and deny lists,
 * suffix spoofing, expiry, view caps, revocation of a live session, the
 * agreement before the bytes, downloads, cookies bound to their link, code
 * brute force, strict headers and refused input), rewritten for Candor's
 * portal at `/p/:org`, where a guest holds a grant instead of a link.
 */
const MINUTE = 60_000;

describe("who may be a guest", () => {
  it("allow and deny lists, subdomains and suffix spoofing; a refused address gets the same answer and no code", async () => {
    const w = await world();
    const p = await setUpPortal(w, { settings: { domainAllow: ["partner.example"], domainDeny: ["blocked.partner.example"] } });
    expect((await guest(w, "acme").reach("a@partner.example", [p.nda.id])).body.status).toBe("granted");
    expect((await guest(w, "acme").reach("a@eu.partner.example", [p.nda.id])).body.status).toBe("granted");
    for (const refused of ["a@evilpartner.example", "a@partner.example.evil.example", "x@blocked.partner.example"]) {
      const g = guest(w, "acme");
      const r = await g.req("POST", "/request", { email: refused, evidenceIds: [p.nda.id] });
      expect(r.status, refused).toBe(202);
      expect(r.body).toEqual({ status: "code_sent" });
      expect(lastCode(w, refused), refused).toBeNull();
      // A guessed code reads exactly as a wrong code for a real address would.
      expect((await g.req("POST", "/code", { email: refused, code: "123456" })).body.error).toBe("wrong_code");
    }
    expect(w.rows("SELECT count(*) AS n FROM viewers")[0].n).toBe(2);
  });
});

describe("a grant's limits hold against a live session", () => {
  it("expiry: the session that read yesterday reads nothing once the grant ends", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.reach("rev@customer.example", [p.nda.id]);
    expect((await g.req("GET", `/e/${p.nda.id}/bytes`)).status).toBe(200);
    w.clock.offsetMs = 30 * 86_400_000;
    const r = await g.req("GET", `/e/${p.nda.id}/bytes`);
    expect([401, 403]).toContain(r.status);
  });

  it("a cap of one view allows one", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.reach("rev@customer.example", [p.approval.id]);
    const id = w.rows("SELECT id FROM access_requests")[0].id;
    await w.call("POST", `/v1/access_requests/${id}/decide`, await w.personToken(ADA, "admin"), { decision: "grant", maxViews: 1 });
    expect((await g.req("GET", `/e/${p.approval.id}/bytes`)).status).toBe(200);
    expect((await g.req("GET", `/e/${p.approval.id}/bytes`)).body.error).toBe("access_ended");
  });

  it("revocation kills the live session", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.reach("live@customer.example", [p.nda.id]);
    expect((await g.req("GET", `/e/${p.nda.id}/bytes`)).status).toBe(200);
    const grant = w.rows("SELECT id FROM grants")[0].id;
    await w.call("POST", `/v1/grants/${grant}/revoke`, await w.personToken(ADA, "admin"));
    expect((await g.req("GET", `/e/${p.nda.id}/bytes`)).status).toBe(401);
    expect((await g.req("GET", `/e/${p.nda.id}`)).status).toBe(401);
  });

  it("an item the grant does not name stays unreadable", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.reach("rev@customer.example", [p.nda.id]);
    expect((await g.req("GET", `/e/${p.approval.id}/bytes`)).status).toBe(404);
  });
});

describe("the agreement before the bytes, and downloads", () => {
  it("nothing moves before the NDA is accepted; download is an attachment only when the grant and the item allow it", async () => {
    const w = await world();
    const p = await setUpPortal(w, { download: true });
    const g = guest(w, "acme");
    const proven = await g.reach("nda@customer.example", [p.nda.id], { accept: false });
    expect(proven.body.status).toBe("nda_required");
    const blocked = await g.req("GET", `/e/${p.nda.id}/bytes`);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error).toBe("nda_required");
    expect(w.rows("SELECT count(*) AS n FROM grants")[0].n).toBe(0);
    // A stale revision is not this NDA.
    expect((await g.req("POST", "/nda", { accept: true, revision: 99 })).status).toBeGreaterThanOrEqual(400);
    expect((await g.req("POST", "/nda", { accept: true, revision: proven.body.nda.revision })).body.status).toBe("granted");
    expect((await g.req("GET", `/e/${p.nda.id}/bytes`)).status).toBe(200);
    // An NDA-tier grant leaves download off; reading inline is all it gives.
    expect((await g.req("GET", `/e/${p.nda.id}/bytes?download=1`)).status).toBe(403);
    expect((await g.req("GET", `/e/${p.nda.id}`)).body.download).toBe(false);
  });
});

describe("sessions", () => {
  it("a portal cookie is bound to its workspace", async () => {
    const w = await world();
    const a = await setUpPortal(w);
    await setUpPortal(w, { org: ORG_B, slug: "globex" });
    const g = guest(w, "acme");
    await g.reach("a@customer.example", [a.nda.id]);
    const stolen = g.cookie;
    const attacker = guest(w, "globex");
    attacker.cookie = stolen;
    expect((await attacker.req("GET", "/state")).status).toBe(401);
    // The cookie's path names its own portal.
    const fresh = guest(w, "acme");
    const r = await fresh.req("POST", "/request", { email: "b@customer.example", evidenceIds: [a.nda.id] });
    expect(r.status).toBe(202);
    const c = await w.app.request("https://candor.sh/p/acme/code", { method: "POST", headers: { accept: "application/json", "content-type": "application/json", "cf-connecting-ip": "203.0.113.8" }, body: JSON.stringify({ email: "b@customer.example", code: lastCode(w, "b@customer.example") }) });
    const set = c.headers.get("set-cookie")!;
    expect(set).toMatch(/^cnd_g=[A-Za-z0-9_-]{43}; Path=\/p\/acme; HttpOnly; Secure; SameSite=Strict; Max-Age=\d+$/);
    expect(w.rows("SELECT org_id FROM viewer_sessions").every((r) => r.org_id === ORG_A)).toBe(true);
  });

  it("logging out ends the session on the server, so a replayed cookie reads nothing", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.reach("bye@customer.example", [p.nda.id]);
    const cookie = g.cookie;
    expect((await g.req("POST", "/logout", {})).status).toBe(200);
    const replay = guest(w, "acme");
    replay.cookie = cookie;
    expect((await replay.req("GET", "/state")).status).toBe(401);
    expect((await replay.req("GET", `/e/${p.nda.id}/bytes`)).status).toBe(401);
  });

  it("code brute force is capped: five tries, then the code is gone", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.req("POST", "/request", { email: "otp@customer.example", evidenceIds: [p.nda.id] });
    const right = lastCode(w, "otp@customer.example")!;
    const wrong = right === "000000" ? "000001" : "000000";
    const out: (string | number)[] = [];
    for (let i = 0; i < 6; i++) {
      const r = await g.req("POST", "/code", { email: "otp@customer.example", code: wrong });
      out.push(r.body.error);
    }
    expect(out.slice(0, 4)).toEqual(["wrong_code", "wrong_code", "wrong_code", "wrong_code"]);
    expect(out[4]).toBe("too_many_attempts");
    expect(out[5]).toBe("code_expired");
    // The real code no longer works either: the guest asks again.
    expect((await g.req("POST", "/code", { email: "otp@customer.example", code: right })).body.error).toBe("code_expired");
    // And asking again within the minute is rate limited.
    expect((await g.req("POST", "/request", { email: "otp@customer.example", evidenceIds: [p.nda.id] })).status).toBe(429);
    w.clock.offsetMs = 2 * MINUTE;
    expect((await g.req("POST", "/request", { email: "otp@customer.example", evidenceIds: [p.nda.id] })).status).toBe(202);
  });

  it("a code is single-use and expires after 15 minutes", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.req("POST", "/request", { email: "late@customer.example", evidenceIds: [p.nda.id] });
    w.clock.offsetMs = 16 * MINUTE;
    expect((await g.req("POST", "/code", { email: "late@customer.example", code: lastCode(w, "late@customer.example") })).body.error).toBe("code_expired");
    w.clock.offsetMs = 20 * MINUTE;
    await g.req("POST", "/request", { email: "late@customer.example", evidenceIds: [p.nda.id] });
    const code = lastCode(w, "late@customer.example");
    expect((await g.req("POST", "/code", { email: "late@customer.example", code })).status).toBe(200);
    expect((await guest(w, "acme").req("POST", "/code", { email: "late@customer.example", code })).body.error).toBe("code_expired");
  });
});

describe("headers and input", () => {
  it("strict headers on every portal answer; bytes may be framed only by the portal", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.reach("rev@customer.example", [p.nda.id]);
    for (const path of ["", "/state", `/e/${p.nda.id}`, "/nope"]) {
      const r = await w.app.request(`https://candor.sh/p/acme${path}`, { headers: { cookie: g.cookie, "cf-connecting-ip": "203.0.113.7" } });
      const csp = r.headers.get("content-security-policy") ?? "";
      expect(csp, path).toContain("default-src 'none'");
      expect(csp, path).toContain("frame-ancestors 'none'");
      expect(csp, path).not.toContain("script-src");
      expect(r.headers.get("x-content-type-options"), path).toBe("nosniff");
      expect(r.headers.get("referrer-policy"), path).toBe("no-referrer");
      expect(r.headers.get("strict-transport-security"), path).toContain("max-age=");
      expect(r.headers.get("cache-control"), path).toContain("no-store");
    }
    const bytes = await g.req("GET", `/e/${p.nda.id}/bytes`);
    expect(bytes.headers.get("content-security-policy")).toBe("default-src 'none'; frame-ancestors 'self'");
    expect(bytes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(bytes.headers.get("cache-control")).toContain("no-store");
  });

  it("refuses wrong content types, oversized and malformed bodies, cross-origin posts and bearer tokens", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const post = (body: string, headers: Record<string, string>) => w.app.request("https://candor.sh/p/acme/request", { method: "POST", headers: { accept: "application/json", "cf-connecting-ip": "203.0.113.9", ...headers }, body });
    const valid = JSON.stringify({ email: "x@customer.example", evidenceIds: [p.nda.id] });
    expect((await post(valid, { "content-type": "text/plain" })).status).toBeGreaterThanOrEqual(400);
    expect((await post("{not json", { "content-type": "application/json" })).status).toBe(400);
    expect((await post(JSON.stringify({ email: "x@customer.example", evidenceIds: [p.nda.id], pad: "x".repeat(200_000) }), { "content-type": "application/json" })).status).toBeGreaterThanOrEqual(400);
    expect((await post(JSON.stringify({ email: "not an address", evidenceIds: [p.nda.id] }), { "content-type": "application/json" })).status).toBe(400);
    expect((await post(JSON.stringify({ email: "x@customer.example", evidenceIds: [p.pub.id] }), { "content-type": "application/json" })).status).toBe(400);
    expect((await post(valid, { "content-type": "application/json", origin: "https://evil.example" })).status).toBe(403);
    expect((await post(valid, { "content-type": "application/json", authorization: `Bearer ${await w.personToken(ADA, "owner")}` })).status).toBe(403);
    expect(w.mailer.sent.filter((m) => m.to === "x@customer.example")).toHaveLength(0);
  });

  it("a portal that does not exist, or a slug that cannot be one, is not found", async () => {
    const w = await world();
    await setUpPortal(w);
    for (const path of ["/p/nobody", "/p/ACME", "/p/a..b/state", "/p/acme/e/not-an-id/bytes"]) {
      const r = await w.app.request(`https://candor.sh${path}`, { headers: { accept: "application/json" } });
      expect(r.status, path).toBe(404);
    }
  });
});
