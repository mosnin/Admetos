import { afterEach, describe, expect, it, vi } from "vitest";
import { drainOutbox, type BusPublisher } from "../src/outbox.js";
import { sweepGrants } from "../src/grants.js";
import { ACCESS_EVENT_TYPES } from "../src/events.js";
import { ADA, world, type World } from "./harness.js";
import { guest, setUpPortal } from "./portal-kit.js";

/**
 * The human paths do not wait on the platform (ADR 0078 decision 11): a
 * reviewer asks, proves a code, accepts the NDA and reads; a person decides
 * and revokes; all of it while the bus refuses every event, Operate and
 * Govern are never reached and billing does not answer (and is never called). Events wait in the outbox
 * and go out once the bus answers. Drive down stops bytes, never a revoke.
 */
const failingBus = (): BusPublisher & { calls: number } => {
  const bus = {
    calls: 0,
    async publish() {
      bus.calls++;
      throw new Error("bus unreachable");
    },
  };
  return bus;
};
const okBus = (): BusPublisher & { sent: string[] } => {
  const bus = {
    sent: [] as string[],
    async publish(_org: string, e: { type: string }) {
      bus.sent.push(e.type);
      return { status: 202, body: { accepted: true } };
    },
  };
  return bus;
};
const pending = (w: World) => w.rows("SELECT type FROM outbox WHERE status = 'pending' ORDER BY created_at").map((r) => r.type as string);

afterEach(() => vi.unstubAllGlobals());

describe("with the platform failing", () => {
  it("the whole flow runs while nothing outside Candor answers, and the events wait for the bus", async () => {
    // Any network call at all (bus, Operate, Govern, Billing) fails the test.
    const fetch = vi.fn(async () => {
      throw new Error("no network in this test");
    });
    vi.stubGlobal("fetch", fetch);
    const w = await world();
    const p = await setUpPortal(w);
    const bus = failingBus();
    // Billing is down too (the wallet is a port, not fetch): no person's path may wait on it or charge.
    w.wallet.state.down = true;
    const callsBefore = w.wallet.calls.length;

    const g = guest(w, "acme");
    expect((await g.reach("rev@customer.example", [p.approval.id])).body.error).toBe("awaiting_approval");
    await drainOutbox(w.d1, bus, w.now());
    const request = w.rows("SELECT id FROM access_requests")[0].id;
    const admin = await w.personToken(ADA, "admin");
    expect((await w.call("POST", `/v1/access_requests/${request}/decide`, admin, { decision: "grant" })).status).toBe(200);
    expect((await g.req("GET", `/e/${p.approval.id}/bytes`)).status).toBe(200);
    await drainOutbox(w.d1, bus, w.now() + 60_000);
    const grant = w.rows("SELECT id FROM grants")[0].id;
    expect((await w.call("POST", `/v1/grants/${grant}/revoke`, admin)).body.grant.state).toBe("revoked");
    expect((await g.req("GET", `/e/${p.approval.id}/bytes`)).status).toBe(401);

    expect(fetch).not.toHaveBeenCalled();
    expect(w.wallet.calls.slice(callsBefore)).toEqual([]);
    expect(bus.calls).toBeGreaterThan(0);
    expect(pending(w)).toEqual(expect.arrayContaining([ACCESS_EVENT_TYPES.requested, ACCESS_EVENT_TYPES.granted, ACCESS_EVENT_TYPES.revoked]));
    expect(w.rows("SELECT count(*) AS n FROM outbox WHERE status = 'sent'")[0].n).toBe(0);

    // The bus comes back: everything goes out once, in order.
    const back = okBus();
    await drainOutbox(w.d1, back, w.now() + 3_600_000);
    expect(pending(w)).toEqual([]);
    expect(back.sent.filter((t) => t === ACCESS_EVENT_TYPES.granted)).toHaveLength(1);
    expect(back.sent.indexOf(ACCESS_EVENT_TYPES.requested)).toBeLessThan(back.sent.indexOf(ACCESS_EVENT_TYPES.granted));
    expect(back.sent.indexOf(ACCESS_EVENT_TYPES.granted)).toBeLessThan(back.sent.indexOf(ACCESS_EVENT_TYPES.revoked));
  });

  it("a mail service that is down loses the code, not the page: the guest is told the same and asks again", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    w.mailer.down = true;
    const g = guest(w, "acme");
    const r = await g.req("POST", "/request", { email: "rev@customer.example", evidenceIds: [p.nda.id] });
    expect(r.status).toBe(202);
    expect(w.mailer.sent).toHaveLength(0);
    w.mailer.down = false;
    w.clock.offsetMs = 2 * 60_000;
    expect((await g.reach("rev@customer.example", [p.nda.id])).body.status).toBe("granted");
  });
});

describe("with Drive down", () => {
  it("reading stops without recording a read; revoking still ends access; the cron deletes the copies later", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.reach("rev@customer.example", [p.nda.id]);
    expect((await g.req("GET", `/e/${p.nda.id}/bytes`)).status).toBe(200);
    const logged = w.rows("SELECT count(*) AS n FROM disclosure_log")[0].n;

    w.drive.state.down = true;
    const r = await g.req("GET", `/e/${p.nda.id}/bytes`);
    expect(r.status).toBe(503);
    expect(w.rows("SELECT count(*) AS n FROM disclosure_log")[0].n).toBe(logged);
    expect(w.rows("SELECT views FROM grants")[0].views).toBe(1);

    const grant = w.rows("SELECT id FROM grants")[0].id;
    expect((await w.call("POST", `/v1/grants/${grant}/revoke`, await w.personToken(ADA, "admin"))).body.grant.state).toBe("revoked");
    expect((await g.req("GET", `/e/${p.nda.id}/bytes`)).status).toBe(401);
    expect(w.rows("SELECT deleted_at FROM renditions")[0].deleted_at).toBeNull();
    expect((await sweepGrants(w.d1, w.drive.port, w.now())).renditionsDeleted).toBe(0);

    w.drive.state.down = false;
    expect((await sweepGrants(w.d1, w.drive.port, w.now())).renditionsDeleted).toBe(1);
    expect(w.rows("SELECT deleted_at FROM renditions")[0].deleted_at).not.toBeNull();
    expect((await sweepGrants(w.d1, w.drive.port, w.now())).renditionsDeleted).toBe(0);
  });

  it("the trust page and the decision still work", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.reach("rev@customer.example", [p.approval.id]);
    w.drive.state.down = true;
    expect((await w.app.request("https://candor.sh/p/acme", { headers: { accept: "text/html" } })).status).toBe(200);
    const request = w.rows("SELECT id FROM access_requests")[0].id;
    expect((await w.call("POST", `/v1/access_requests/${request}/decide`, await w.personToken(ADA, "admin"), { decision: "grant" })).status).toBe(200);
  });
});
