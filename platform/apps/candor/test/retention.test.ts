import { describe, expect, it } from "vitest";
import type { LogInput } from "../src/core/audit.js";
import { LOG_EVENT_TYPES, candorEvent } from "../src/events.js";
import { anchorLog, appendLog, verifyLog } from "../src/log.js";
import { enqueue } from "../src/outbox.js";
import { pruneExpired, pruneRetained } from "../src/retention.js";
import { sweepGrants } from "../src/grants.js";
import { ADA, ORG_A, ORG_B, world, type World } from "./harness.js";
import { guest, setUpPortal } from "./portal-kit.js";

/**
 * Retention (specs/candor.md, "Retention"; SOC 2 C1): codes and sessions go
 * at expiry, watermarked copies when their grant ends, and disclosure
 * receipts, NDA acceptances and the log's oldest entries only past the
 * workspace's retention, 365 days at least. The tables' triggers refuse
 * anything sooner, whatever the code asks; the chain still verifies from
 * the first entry kept, and its anchors still sign.
 */
const DAY = 86_400_000;
const entry = (i: number): LogInput => ({ action: "evidence.viewed", actor: { type: "guest", id: `gst_${"b".repeat(32)}` }, subject: "ev_0123456789012345678901", data: { n: i } });

async function seedLog(w: World, org: string, ages: number[]) {
  for (const [i, ageDays] of ages.entries()) await appendLog(w.d1, org, entry(i), { now: w.now() - ageDays * DAY });
}

describe("at expiry", () => {
  it("codes and guest sessions go when they expire; ended sessions an hour later", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    await guest(w, "acme").req("POST", "/request", { email: "a@customer.example", evidenceIds: [p.nda.id] });
    const g = guest(w, "acme");
    await g.reach("b@customer.example", [p.nda.id]);
    const ended = guest(w, "acme");
    await ended.reach("c@customer.example", [p.nda.id]);
    await ended.req("POST", "/logout", {});
    expect(w.rows("SELECT count(*) AS n FROM otp_codes")[0].n).toBe(1);
    expect(w.rows("SELECT count(*) AS n FROM viewer_sessions")[0].n).toBe(2);

    await pruneExpired(w.d1, w.now());
    expect(w.rows("SELECT count(*) AS n FROM otp_codes")[0].n).toBe(1);
    expect(w.rows("SELECT count(*) AS n FROM viewer_sessions")[0].n).toBe(2);

    await pruneExpired(w.d1, w.now() + 16 * 60_000);
    expect(w.rows("SELECT count(*) AS n FROM otp_codes")[0].n).toBe(0);
    await pruneExpired(w.d1, w.now() + 61 * 60_000);
    expect(w.rows("SELECT count(*) AS n FROM viewer_sessions")[0].n).toBe(1);
    await pruneExpired(w.d1, w.now() + 13 * 3_600_000);
    expect(w.rows("SELECT count(*) AS n FROM viewer_sessions")[0].n).toBe(0);
    // Grants, the log and the receipts are untouched by expiry pruning.
    expect(w.rows("SELECT count(*) AS n FROM grants")[0].n).toBe(2);
  });

  it("watermarked copies go when their grant ends, not before", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.reach("a@customer.example", [p.nda.id]);
    await g.req("GET", `/e/${p.nda.id}/bytes`);
    expect((await sweepGrants(w.d1, w.drive.port, w.now())).renditionsDeleted).toBe(0);
    expect(w.rows("SELECT deleted_at FROM renditions")[0].deleted_at).toBeNull();
    expect((await sweepGrants(w.d1, w.drive.port, w.now() + 31 * DAY)).renditionsDeleted).toBe(1);
    const file = w.rows("SELECT drive_urn FROM renditions")[0].drive_urn.split(":").pop();
    expect(w.drive.files.get(file)!.trashed).toBe(true);
  });

  it("a request nobody decided expires after 30 days", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    await guest(w, "acme").reach("a@customer.example", [p.approval.id]);
    expect((await sweepGrants(w.d1, w.drive.port, w.now() + 29 * DAY)).requestsExpired).toBe(0);
    expect((await sweepGrants(w.d1, w.drive.port, w.now() + 31 * DAY)).requestsExpired).toBe(1);
    expect(w.rows("SELECT state FROM access_requests")[0].state).toBe("expired");
  });
});

describe("past retention", () => {
  it("the log's oldest entries go past 365 days, the head always stays, and the chain verifies from the first kept", async () => {
    const w = await world();
    await seedLog(w, ORG_A, [800, 700, 400, 366, 300, 10]);
    await seedLog(w, ORG_B, [800, 800]);
    const out = await pruneRetained(w.d1, w.now());
    expect(out.log).toBe(4 + 1);
    expect(w.rows("SELECT seq FROM disclosure_log WHERE org_id = ? ORDER BY seq", ORG_A).map((r) => r.seq)).toEqual([5, 6]);
    // B's head stays even though it is old: the chain goes on from it.
    expect(w.rows("SELECT seq FROM disclosure_log WHERE org_id = ? ORDER BY seq", ORG_B).map((r) => r.seq)).toEqual([2]);
    const v = await verifyLog(w.d1, ORG_A, {}, w.anchorKeys);
    expect(v).toMatchObject({ ok: true, from: 5, to: 6, prunedThrough: 4 });
    // The next entry chains on as before; the old head may then go too.
    await appendLog(w.d1, ORG_B, entry(9), { now: w.now() });
    expect((await verifyLog(w.d1, ORG_B, {}, w.anchorKeys)).ok).toBe(true);
    expect((await pruneRetained(w.d1, w.now())).log).toBe(1);
    expect(await verifyLog(w.d1, ORG_B, {}, w.anchorKeys)).toMatchObject({ ok: true, from: 3, to: 3, prunedThrough: 2 });
    expect((await pruneRetained(w.d1, w.now())).log).toBe(0);
  });

  it("workspaces with a long retention and nothing yet to remove never crowd out one that has", async () => {
    const w = await world();
    const at = new Date(w.now()).toISOString();
    // More long-retention workspaces than one pass takes, each with entries past 365 days but inside its own retention.
    for (let i = 0; i < 6; i++) {
      const org = `org_long${String(i).padStart(4, "0")}`;
      w.raw.prepare("INSERT INTO org_settings (org_id, retention_days, updated_at) VALUES (?, 1000, ?)").run(org, at);
      await seedLog(w, org, [800, 700, 1]);
    }
    // A workspace whose old entries are due, sorting after all of them.
    await seedLog(w, "org_zzzz0001", [800, 700, 1]);
    const out = await pruneRetained(w.d1, w.now(), 5);
    expect(out.log).toBe(2);
    expect(w.rows("SELECT seq FROM disclosure_log WHERE org_id = 'org_zzzz0001'").map((r) => r.seq)).toEqual([3]);
    expect(w.rows("SELECT count(*) AS n FROM disclosure_log WHERE org_id LIKE 'org_long%'")[0].n).toBe(18);
    expect(await verifyLog(w.d1, "org_zzzz0001", {}, w.anchorKeys)).toMatchObject({ ok: true, prunedThrough: 2 });
  });

  it("a longer retention is honoured, and a shorter one cannot go under 365 days", async () => {
    const w = await world();
    const owner = await w.personToken(ADA, "owner");
    expect((await w.call("PUT", "/v1/settings", owner, { retentionDays: 1000 })).status).toBe(200);
    await seedLog(w, ORG_A, [1200, 800, 400, 1]);
    expect((await pruneRetained(w.d1, w.now())).log).toBe(1);
    expect((await w.call("PUT", "/v1/settings", owner, { retentionDays: 30 })).status).toBe(400);
  });

  it("the database refuses to delete a recent entry, and to change any entry, whatever the code asks", async () => {
    const w = await world();
    await seedLog(w, ORG_A, [400, 10, 1]);
    expect(() => w.raw.exec(`DELETE FROM disclosure_log WHERE org_id = '${ORG_A}' AND seq = 2`)).toThrow();
    expect(() => w.raw.exec(`UPDATE disclosure_log SET entry_json = '{}' WHERE org_id = '${ORG_A}' AND seq = 1`)).toThrow();
    expect(() => w.raw.exec(`UPDATE disclosure_log SET entry_json = '{}' WHERE org_id = '${ORG_A}' AND seq = 3`)).toThrow();
    // The old one may go: it is past retention.
    w.raw.exec(`DELETE FROM disclosure_log WHERE org_id = '${ORG_A}' AND seq = 1`);
    expect(w.rows("SELECT count(*) AS n FROM disclosure_log")[0].n).toBe(2);
  });

  it("NDA acceptances and reported disclosure receipts go past retention; recent ones stay", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    // A guest who read 400 days ago (the triggers read the real clock, so the reading is put in the past).
    w.clock.offsetMs = -400 * DAY;
    const old = guest(w, "acme");
    await old.reach("old@customer.example", [p.nda.id]);
    await old.req("GET", `/e/${p.nda.id}/bytes`);
    await sweepGrants(w.d1, w.drive.port, w.now() + 31 * 60_000);
    w.clock.offsetMs = 0;
    // Recent: nothing may go, and the database says so too.
    const g = guest(w, "acme");
    await g.reach("new@customer.example", [p.nda.id]);
    await g.req("GET", `/e/${p.nda.id}/bytes`);
    expect(() => w.raw.exec("DELETE FROM nda_acceptances")).toThrow();
    await sweepGrants(w.d1, w.drive.port, w.now() + 31 * 60_000);
    expect(w.rows("SELECT count(*) AS n FROM disclosures WHERE reported_at IS NOT NULL")[0].n).toBe(2);
    const logged = w.rows("SELECT count(*) AS n FROM disclosure_log")[0].n;
    const out = await pruneRetained(w.d1, w.now());
    expect(out).toMatchObject({ ndas: 1, disclosures: 1 });
    expect(w.rows("SELECT count(*) AS n FROM nda_acceptances")[0].n).toBe(1);
    expect(w.rows("SELECT count(*) AS n FROM disclosures")[0].n).toBe(1);
    // The log's old entries sit after recent ones (the page was published today), so none of them is a prefix to drop.
    expect(w.rows("SELECT count(*) AS n FROM disclosure_log")[0].n).toBe(logged);
    expect((await verifyLog(w.d1, ORG_A, {}, w.anchorKeys)).ok).toBe(true);
  });
});

describe("anchors", () => {
  it("an anchor signs the head, is announced in the same batch, and verify reports it", async () => {
    const w = await world();
    await seedLog(w, ORG_A, [3, 2, 1]);
    const announce = (a: { seq: number; headHash: string; sig: string; kid: string }) => {
      const e = candorEvent({ type: LOG_EVENT_TYPES.anchored, org: ORG_A, key: `${ORG_A}:${a.seq}`, data: { seq: a.seq, headHash: a.headHash, sig: a.sig, kid: a.kid } });
      return { eventId: e.id, statement: enqueue(w.d1, e, w.now()) };
    };
    const a = await anchorLog(w.d1, ORG_A, w.anchor, w.now(), announce);
    expect(a).toMatchObject({ seq: 3, kid: "anc1" });
    expect(await anchorLog(w.d1, ORG_A, w.anchor, w.now(), announce)).toBeNull();
    const [row] = w.rows("SELECT published_event_id FROM log_anchors");
    const [ev] = w.rows("SELECT event_id, type FROM outbox WHERE type = ?", LOG_EVENT_TYPES.anchored);
    expect(row.published_event_id).toBe(ev.event_id);
    const v = await w.call("GET", "/v1/log/verify", await w.personToken(ADA, "admin"));
    expect(v.body).toMatchObject({ ok: true, anchor: { seq: 3, kid: "anc1", ok: true } });
    // An anchor with a key nobody trusts does not verify.
    expect((await verifyLog(w.d1, ORG_A, {}, new Map())).ok).toBe(false);
  });
});
