import { describe, expect, it } from "vitest";
import { ACCESS_EVENT_TYPES } from "../src/events.js";
import { ADA, ORG_A, ORG_B, world, type World } from "./harness.js";
import { guest, lastCode, NDA_TEXT, setUpPortal, type Portal } from "./portal-kit.js";

/**
 * Access after a decision (ADR 0078 decisions 7, 9 and 10): a revoked or
 * suspended reviewer does not get access back by asking again; an owner or
 * admin can refuse one address; the tier is read again when the NDA is
 * accepted; a newer NDA revision can be accepted; a request is never left
 * waiting with no card; erasing a guest announces what ended; and the
 * portal's answer to a request does not wait on the mail.
 */
const outbox = (w: World, type: string) => w.rows("SELECT envelope FROM outbox WHERE type = ?", type).map((r) => JSON.parse(r.envelope));
const requests = (w: World) => w.rows("SELECT id, state, tier, work_urn, evidence_ids_json FROM access_requests ORDER BY created_at, id");

async function granted(w: World, p: Portal, email = "rev@customer.example") {
  const g = guest(w, "acme");
  const r = await g.reach(email, [p.nda.id]);
  expect(r.body.status, JSON.stringify(r.body)).toBe("granted");
  const grant = w.rows("SELECT id FROM grants ORDER BY created_at DESC LIMIT 1")[0].id as string;
  return { g, grant };
}

describe("a revoked or suspended reviewer asking again", () => {
  it("after a revoke, the same address waits for a person instead of being granted again", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const { grant } = await granted(w, p);
    const admin = await w.personToken(ADA, "admin");
    expect((await w.call("POST", `/v1/grants/${grant}/revoke`, admin)).status).toBe(200);
    w.clock.offsetMs += 61_000; // one code per address per minute
    const again = guest(w, "acme");
    const r = await again.reach("rev@customer.example", [p.nda.id]);
    expect(r.body.error).toBe("awaiting_approval");
    expect(w.rows("SELECT count(*) AS n FROM grants WHERE state = 'active'")[0].n).toBe(0);
    const last = requests(w).at(-1)!;
    expect(last).toMatchObject({ state: "pending", tier: "approval" });
    expect(last.work_urn).toBe(`urn:admetos:candor:access_request:${last.id}`);
    expect(outbox(w, ACCESS_EVENT_TYPES.requested).map((e) => e.data.accessRequestId)).toContain(last.id);
    // A person may still decide to grant it.
    expect((await w.call("POST", `/v1/access_requests/${last.id}/decide`, admin, { decision: "grant" })).status).toBe(200);
  });

  it("after a suspension for a signal, the same address waits for a person too", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const { grant } = await granted(w, p);
    expect((await w.call("POST", `/v1/grants/${grant}/suspend`, await w.personToken(ADA, "admin"))).status).toBe(200);
    w.clock.offsetMs += 61_000;
    const r = await guest(w, "acme").reach("rev@customer.example", [p.nda.id]);
    expect(r.body.error).toBe("awaiting_approval");
    expect(w.rows("SELECT count(*) AS n FROM grants")[0].n).toBe(1);
  });
});

describe("refusing one address", () => {
  it("an owner refuses an address: no code, no grant, and a grant it holds reads nothing more; stored only as a keyed hash", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const { g } = await granted(w, p, "leaker@customer.example");
    expect((await g.req("GET", `/e/${p.nda.id}`)).status).toBe(200);
    const owner = await w.personToken(ADA, "owner");
    const set = await w.call("PUT", "/v1/settings", owner, { denyEmails: { add: ["Leaker@Customer.example"] } });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body.settings.deniedEmails).toBe(1);
    expect(JSON.stringify(w.rows("SELECT * FROM org_settings"))).not.toContain("leaker");
    // The grant it holds no longer opens anything.
    expect((await g.req("GET", `/e/${p.nda.id}`)).body.error).toBe("access_ended");
    // Asking again answers the same as for anyone, and no code goes out.
    w.clock.offsetMs += 61_000;
    const before = w.mailer.sent.length;
    const r = await guest(w, "acme").req("POST", "/request", { email: "leaker@customer.example", evidenceIds: [p.nda.id] });
    expect(r).toMatchObject({ status: 202, body: { status: "code_sent" } });
    expect(w.mailer.sent.length).toBe(before);
    // A colleague at the same domain is not affected.
    await granted(w, p, "colleague@customer.example");
    // Taken back, the address may ask again.
    expect((await w.call("PUT", "/v1/settings", owner, { denyEmails: { remove: ["leaker@customer.example"] } })).body.settings.deniedEmails).toBe(0);
    expect((await g.req("GET", `/e/${p.nda.id}`)).status).toBe(200);
  });

  it("only an owner or admin refuses addresses, and a malformed address is refused", async () => {
    const w = await world();
    await setUpPortal(w);
    expect((await w.call("PUT", "/v1/settings", await w.personToken(ADA, "member"), { denyEmails: { add: ["a@b.example"] } })).status).toBe(403);
    expect((await w.call("PUT", "/v1/settings", await w.personToken(ADA, "owner"), { denyEmails: { add: ["not an address"] } })).status).toBe(400);
  });
});

describe("the tier, read again at the NDA", () => {
  it("an item raised to approval after the code was proven is not granted without a person", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.req("POST", "/request", { email: "rev@customer.example", evidenceIds: [p.nda.id] });
    const code = await g.req("POST", "/code", { email: "rev@customer.example", code: lastCode(w, "rev@customer.example") });
    expect(code.status).toBe(200);
    const owner = await w.personToken(ADA, "owner");
    expect((await w.call("PATCH", `/v1/evidence/${p.nda.id}`, owner, { tier: "approval" })).status).toBe(200);
    const nda = await g.req("POST", "/nda", { accept: true, revision: code.body.nda.revision });
    expect(nda.body.error).toBe("awaiting_approval");
    expect(w.rows("SELECT count(*) AS n FROM grants")[0].n).toBe(0);
    expect(requests(w)[0]).toMatchObject({ state: "pending", tier: "approval" });
    expect(outbox(w, ACCESS_EVENT_TYPES.requested)).toHaveLength(1);
  });

  it("an item taken off the page meanwhile is dropped; with nothing left, the request ends", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.req("POST", "/request", { email: "rev@customer.example", evidenceIds: [p.nda.id] });
    const code = await g.req("POST", "/code", { email: "rev@customer.example", code: lastCode(w, "rev@customer.example") });
    await p.publish([p.pub.id]);
    const nda = await g.req("POST", "/nda", { accept: true, revision: code.body.nda.revision });
    expect(nda.body.error).toBe("access_ended");
    expect(w.rows("SELECT count(*) AS n FROM grants")[0].n).toBe(0);
    expect(requests(w)[0].state).toBe("expired");
    expect(outbox(w, ACCESS_EVENT_TYPES.expired)).toHaveLength(1);
  });
});

describe("a newer NDA revision", () => {
  it("a waiting request accepts the new revision and moves on, instead of looping on the NDA page", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    expect((await g.reach("rev@customer.example", [p.approval.id])).body.error).toBe("awaiting_approval");
    const owner = await w.personToken(ADA, "owner");
    expect((await w.call("PUT", "/v1/settings", owner, { nda: { text: `${NDA_TEXT} Revised.` } })).body.settings.ndaRevision).toBe(2);
    const state = await g.req("GET", "/state");
    expect(state.body).toMatchObject({ error: "nda_required", nda: { revision: 2 } });
    const again = await g.req("POST", "/nda", { accept: true, revision: 2 });
    expect(again.body.error).toBe("awaiting_approval");
    expect(w.rows("SELECT nda_revision FROM nda_acceptances ORDER BY nda_revision").map((r) => r.nda_revision)).toEqual([1, 2]);
    expect(w.rows("SELECT nda_revision FROM access_requests")[0].nda_revision).toBe(2);
    // One card, not a second one.
    expect(outbox(w, ACCESS_EVENT_TYPES.requested)).toHaveLength(1);
    const id = requests(w)[0].id;
    const decided = await w.call("POST", `/v1/access_requests/${id}/decide`, owner, { decision: "grant" });
    expect(decided.status).toBe(200);
    expect(decided.body.grant.ndaRevision).toBe(2);
    expect((await g.req("GET", "/state")).body.status).toBe("granted");
  });
});

describe("no request waits unseen", () => {
  it("an nda-tier request whose address the lists refuse by the time of the NDA is denied, with its event", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.req("POST", "/request", { email: "rev@customer.example", evidenceIds: [p.nda.id] });
    const code = await g.req("POST", "/code", { email: "rev@customer.example", code: lastCode(w, "rev@customer.example") });
    expect((await w.call("PUT", "/v1/settings", await w.personToken(ADA, "owner"), { domainDeny: ["customer.example"] })).status).toBe(200);
    const nda = await g.req("POST", "/nda", { accept: true, revision: code.body.nda.revision });
    expect(nda.body.error).toBe("access_ended");
    expect(requests(w)[0].state).toBe("denied");
    expect(outbox(w, ACCESS_EVENT_TYPES.denied)).toHaveLength(1);
    expect(w.rows("SELECT count(*) AS n FROM grants")[0].n).toBe(0);
  });
});

describe("erasing a guest", () => {
  it("announces each grant it revokes and each request it ends, so the cards close", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const { grant } = await granted(w, p);
    // A second, waiting request from the same guest.
    w.clock.offsetMs += 61_000;
    expect((await guest(w, "acme").reach("rev@customer.example", [p.approval.id])).body.error).toBe("awaiting_approval");
    const viewer = w.rows("SELECT id FROM viewers")[0].id;
    const admin = await w.personToken(ADA, "admin");
    expect((await w.call("POST", `/v1/viewers/${viewer}/erase`, admin)).status).toBe(200);
    const revoked = outbox(w, ACCESS_EVENT_TYPES.revoked);
    expect(revoked).toHaveLength(1);
    expect(revoked[0].data).toMatchObject({ grantId: grant, object: { state: "done" } });
    const expired = outbox(w, ACCESS_EVENT_TYPES.expired);
    expect(expired).toHaveLength(1);
    expect(expired[0].data.object.state).toBe("canceled");
    expect(JSON.stringify([...revoked, ...expired])).not.toContain("rev@customer.example");
    // Erasing again changes and announces nothing more.
    expect((await w.call("POST", `/v1/viewers/${viewer}/erase`, admin)).status).toBe(404);
    expect(outbox(w, ACCESS_EVENT_TYPES.revoked)).toHaveLength(1);
  });
});

describe("the answer to a request", () => {
  it("does not wait on the mail: an allowed and a refused address answer alike while the mail is still going", async () => {
    const w = await world();
    const p = await setUpPortal(w, { settings: { domainDeny: ["blocked.example"] } });
    let release: () => void = () => undefined;
    const sending = new Promise<void>((r) => (release = r));
    const send = w.mailer.send;
    w.mailer.send = async (m) => {
      await sending;
      return send(m);
    };
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException: () => undefined, props: {} };
    const ask = (email: string) =>
      w.app.request(
        "https://candor.sh/p/acme/request",
        { method: "POST", headers: { accept: "application/json", "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" }, body: JSON.stringify({ email, evidenceIds: [p.nda.id] }) },
        {},
        ctx as unknown as ExecutionContext,
      );
    const allowed = await ask("rev@customer.example");
    const refused = await ask("someone@blocked.example");
    expect([allowed.status, refused.status]).toEqual([202, 202]);
    expect(await allowed.json()).toEqual(await refused.json());
    // The allowed address's code is still on its way: handed to the runtime, not awaited by the answer.
    expect(pending).toHaveLength(1);
    expect(lastCode(w, "rev@customer.example")).toBeNull();
    release();
    await Promise.all(pending);
    expect(lastCode(w, "rev@customer.example")).toMatch(/^[0-9]{6}$/);
    expect(lastCode(w, "someone@blocked.example")).toBeNull();
  });
});

describe("guest data rights across workspaces", () => {
  it("one workspace's admin can neither export nor erase another's guest", async () => {
    const w = await world();
    await setUpPortal(w, { org: ORG_B, slug: "globex" });
    const pB = await setUpPortal(w);
    void pB;
    const gB = guest(w, "globex");
    const nda = w.rows("SELECT id FROM evidence WHERE org_id = ? AND tier = 'nda'", ORG_B)[0].id;
    expect((await gB.reach("rev@customer.example", [nda])).body.status).toBe("granted");
    const viewerB = w.rows("SELECT id, sealed_identity, erased_at FROM viewers WHERE org_id = ?", ORG_B)[0];
    const adminA = await w.personToken(ADA, "admin", ORG_A);
    const exp = await w.call("GET", `/v1/viewers/${viewerB.id}/export`, adminA);
    expect(exp.status).toBe(404);
    expect(JSON.stringify(exp.body)).not.toContain("rev@customer.example");
    expect((await w.call("POST", `/v1/viewers/${viewerB.id}/erase`, adminA)).status).toBe(404);
    expect(w.rows("SELECT id, sealed_identity, erased_at FROM viewers WHERE org_id = ?", ORG_B)[0]).toEqual(viewerB);
    expect(w.rows("SELECT state FROM grants WHERE org_id = ?", ORG_B)[0].state).toBe("active");
    // B's own admin can.
    expect((await w.call("GET", `/v1/viewers/${viewerB.id}/export`, await w.personToken(ADA, "admin", ORG_B))).status).toBe(200);
  });
});
