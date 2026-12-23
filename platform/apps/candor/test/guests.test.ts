import { describe, expect, it } from "vitest";
import { ADA, BOB, ORG_A, ORG_B, erased, world, type World } from "./harness.js";
import { guest, setUpPortal } from "./portal-kit.js";

/**
 * Guests are product-local (ADR 0078 decision 3): a portal session is not an
 * Admetos identity and opens nothing but its own portal; a member's token
 * opens no portal. A guest's data rights are answered by an owner or admin:
 * export is logged before anything leaves, erase shreds the address, ends
 * sessions, revokes grants and deletes the watermarked copies.
 */
const actions = (w: World, org = ORG_A) => w.rows("SELECT entry_json FROM disclosure_log WHERE org_id = ? ORDER BY seq", org).map((r) => JSON.parse(r.entry_json).action as string);

describe("a guest session is the portal's alone", () => {
  it("a portal cookie opens nothing on /v1, /mcp or the webhook", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.reach("rev@customer.example", [p.nda.id]);
    const headers = { cookie: g.cookie, "content-type": "application/json", accept: "application/json" };
    for (const [method, path] of [["GET", "/v1/me"], ["GET", "/v1/evidence"], ["GET", `/v1/evidence/${p.nda.id}/content`], ["GET", "/v1/access_requests"], ["GET", "/v1/disclosures"], ["GET", "/v1/access_review.csv"]] as const) {
      expect((await w.app.request(`https://candor.sh${path}`, { method, headers })).status, path).toBe(401);
    }
    const mcp = await w.app.request("https://candor.sh/mcp", { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(mcp.status).toBe(401);
    const hook = await w.app.request("https://candor.sh/v1/webhooks/events", { method: "POST", headers, body: "{}" });
    expect([400, 401]).toContain(hook.status);
  });

  it("a member's token opens no portal", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const token = await w.personToken(ADA, "owner");
    for (const path of ["", "/state", `/e/${p.nda.id}/bytes`]) {
      const r = await w.app.request(`https://candor.sh/p/acme${path}`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" } });
      expect(r.status, path).toBe(403);
    }
  });

  it("a guest of one workspace reads nothing of another's, even with an id that exists there", async () => {
    const w = await world();
    const a = await setUpPortal(w);
    const b = await setUpPortal(w, { org: ORG_B, slug: "globex" });
    const g = guest(w, "acme");
    await g.reach("rev@customer.example", [a.nda.id]);
    // The same cookie at B's portal: no session there.
    const atB = guest(w, "globex");
    atB.cookie = g.cookie;
    expect((await atB.req("GET", `/e/${b.nda.id}/bytes`)).status).toBe(401);
    // B's item asked for at A's portal: not A's, so not found.
    expect((await g.req("GET", `/e/${b.nda.id}/bytes`)).status).toBe(404);
    expect((await g.req("POST", "/request", { email: "rev@customer.example", evidenceIds: [b.nda.id] })).status).toBe(400);
    // Members of A cannot decide B's requests or read B's grants.
    const atBGuest = guest(w, "globex");
    await atBGuest.reach("rev@customer.example", [b.approval.id]);
    const bRequest = w.rows("SELECT id FROM access_requests WHERE org_id = ?", ORG_B)[0].id;
    expect((await w.call("POST", `/v1/access_requests/${bRequest}/decide`, await w.personToken(ADA, "admin"), { decision: "grant" })).status).toBe(404);
    const aGrant = w.rows("SELECT id FROM grants WHERE org_id = ?", ORG_A)[0].id;
    expect((await w.call("POST", `/v1/grants/${aGrant}/revoke`, await w.personToken(ADA, "admin", ORG_B))).status).toBe(404);
    // The same address is two different viewers, with two different pseudonyms.
    const vs = w.rows("SELECT org_id, pseudonym FROM viewers ORDER BY org_id");
    expect(vs).toHaveLength(2);
    expect(vs[0].pseudonym).not.toBe(vs[1].pseudonym);
  });
});

describe("a guest's data rights", () => {
  it("export: everything held about the guest, logged before it leaves, for an owner or admin only", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.reach("rev@customer.example", [p.nda.id]);
    await g.req("GET", `/e/${p.nda.id}/bytes`);
    const admin = await w.personToken(ADA, "admin");
    const found = await w.call("GET", "/v1/viewers?email=Rev@Customer.example", admin);
    const id = found.body.viewer.id as string;
    expect((await w.call("GET", `/v1/viewers/${id}/export`, await w.personToken(BOB, "member"))).body.error).toBe("forbidden");
    const out = await w.call("GET", `/v1/viewers/${id}/export`, admin);
    expect(out.status).toBe(200);
    expect(out.body.viewer).toMatchObject({ id, email: "rev@customer.example" });
    expect(out.body.grants).toHaveLength(1);
    expect(out.body.ndaAcceptances).toHaveLength(1);
    expect(out.body.requests).toHaveLength(1);
    expect(out.body.disclosures).toEqual([expect.objectContaining({ evidenceId: p.nda.id, views: 1 })]);
    expect(actions(w).at(-1)).toBe("viewer.exported");
    // The log names the guest by pseudonym, never by address.
    expect(JSON.stringify(w.rows("SELECT entry_json FROM disclosure_log"))).not.toMatch(/customer\.example/i);
  });

  it("erase: the address is shredded, sessions end, grants are revoked and copies deleted, in one logged step", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.reach("gone@customer.example", [p.nda.id]);
    await g.req("GET", `/e/${p.nda.id}/bytes`);
    const admin = await w.personToken(ADA, "admin");
    const id = (await w.call("GET", "/v1/viewers?email=gone@customer.example", admin)).body.viewer.id as string;
    const before = w.rows("SELECT pseudonym FROM viewers")[0].pseudonym;
    expect((await w.call("POST", `/v1/viewers/${id}/erase`, admin)).body).toEqual({ erased: true });
    expect(w.rows("SELECT sealed_identity, dek_wrapped, email_hmac, pseudonym FROM viewers")[0]).toEqual({ sealed_identity: null, dek_wrapped: null, email_hmac: `erased:${id}`, pseudonym: before });
    expect(w.rows("SELECT state FROM grants")[0].state).toBe("revoked");
    expect(w.rows("SELECT count(*) AS n FROM viewer_sessions WHERE ended_at IS NULL")[0].n).toBe(0);
    expect(w.rows("SELECT deleted_at FROM renditions")[0].deleted_at).not.toBeNull();
    expect(actions(w).slice(-2)).toEqual(["viewer.erased", "rendition.deleted"]);
    expect((await g.req("GET", `/e/${p.nda.id}/bytes`)).status).toBe(401);
    expect((await w.call("GET", "/v1/viewers?email=gone@customer.example", admin)).body.viewer).toBeNull();
    expect((await w.call("GET", `/v1/viewers/${id}/export`, admin)).status).toBe(404);
    expect((await w.call("POST", `/v1/viewers/${id}/erase`, admin)).status).toBe(404);
    // Coming back is a new guest: a new viewer and a new pseudonym, nothing joined to the old one.
    w.clock.offsetMs = 2 * 60_000;
    await guest(w, "acme").reach("gone@customer.example", [p.nda.id]);
    const after = w.rows("SELECT id, pseudonym FROM viewers WHERE erased_at IS NULL");
    expect(after).toHaveLength(1);
    expect(after[0].id).not.toBe(id);
    expect(after[0].pseudonym).not.toBe(before);
  });

  it("erase drops a waiting request and its text, so it can never be granted", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.req("POST", "/request", { email: "wait@customer.example", evidenceIds: [p.approval.id], reason: "Vendor review for Contoso" });
    const { lastCode } = await import("./portal-kit.js");
    const r = await g.req("POST", "/code", { email: "wait@customer.example", code: lastCode(w, "wait@customer.example") });
    await g.req("POST", "/nda", { accept: true, revision: r.body.nda.revision });
    const request = w.rows("SELECT id, reason FROM access_requests")[0];
    expect(request.reason).toBe("Vendor review for Contoso");
    const admin = await w.personToken(ADA, "admin");
    const id = (await w.call("GET", "/v1/viewers?email=wait@customer.example", admin)).body.viewer.id;
    await w.call("POST", `/v1/viewers/${id}/erase`, admin);
    expect(w.rows("SELECT reason, state FROM access_requests")[0]).toEqual({ reason: null, state: "expired" });
    expect((await w.call("POST", `/v1/access_requests/${request.id}/decide`, admin, { decision: "grant" })).status).toBe(409);
    expect(w.rows("SELECT count(*) AS n FROM grants")[0].n).toBe(0);
  });

  it("person.erased for a member who decided requests keeps the decisions and the log intact", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.reach("rev@customer.example", [p.approval.id]);
    const request = w.rows("SELECT id FROM access_requests")[0].id;
    await w.call("POST", `/v1/access_requests/${request}/decide`, await w.personToken(BOB, "admin"), { decision: "grant" });
    expect((await w.deliver(erased(ORG_A, BOB))).status).toBe(200);
    expect(w.rows("SELECT created_by FROM grants")[0].created_by).toBe(BOB);
    expect((await w.call("GET", "/v1/log/verify", await w.personToken(ADA, "admin"))).body.ok).toBe(true);
    expect((await w.call("POST", `/v1/grants/${w.rows("SELECT id FROM grants")[0].id}/revoke`, await w.personToken(BOB, "admin"))).status).toBe(401);
  });
});
