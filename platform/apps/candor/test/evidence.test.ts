import { describe, expect, it } from "vitest";
import { DRIVE_EVENT_TYPES, EventEnvelope } from "@admetos/contracts";
import { createEvent } from "@admetos/sdk/events";
import { EVIDENCE_EVENT_TYPES, EXPIRING_NOTICE_MS, sweepEvidence } from "../src/evidence.js";
import { ADA, BOB, ORG_A, ORG_B, world, type World } from "./harness.js";
import type { FakeFile } from "./fake-drive.js";

/**
 * Evidence on Drive (ADR 0078 decision 4, "Invariants, as tests"): a file
 * becomes evidence only from Candor's own app space and scanned clean; a
 * blocked, deleted, trashed, unconfirmed, expired or foreign file is never
 * served; Drive's `file.blocked` and `file.deleted` withdraw every item on
 * the file and `file.versioned` sends it back to a person; validity is
 * noticed 30 days ahead, once, and enforced when it passes.
 */

const DAY = 86_400_000;

async function admin(w: World, org = ORG_A) {
  return w.personToken(ADA, "admin", org);
}

async function addEvidence(w: World, f: FakeFile, extra: Record<string, unknown> = {}, org = ORG_A) {
  const r = await w.call("POST", "/v1/evidence", await admin(w, org), { driveUrn: w.drive.urn(f), title: "SOC 2 Type II report", tier: "nda", ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.evidence as { id: string; urn: string; status: string; tier: string; driveVersionId: string; watermark: boolean; allowDownload: boolean };
}

function driveEvent(type: string, f: FakeFile, extra: Record<string, unknown> = {}) {
  const base = { org: f.org, fileId: f.id, space: "app", by: { type: "app", id: "candor" } };
  const data = type === DRIVE_EVENT_TYPES.fileDeleted ? { ...base, reason: "purged" } : type === DRIVE_EVENT_TYPES.fileTrashed ? base : { ...base, versionId: f.versionId, ...(type === DRIVE_EVENT_TYPES.fileVersioned ? { version: 2 } : {}) };
  return createEvent({ source: "adm://drive", type, subject: `urn:admetos:drive:file:${f.id}`, orgid: f.org, actortype: "system", actorid: "drive", data: { ...data, ...extra } }) as EventEnvelope;
}

const outbox = (w: World, type?: string) =>
  w.rows(`SELECT type, envelope FROM outbox${type ? " WHERE type = ?" : ""} ORDER BY created_at`, ...(type ? [type] : [])).map((r) => ({ type: r.type as string, e: JSON.parse(r.envelope) as EventEnvelope }));

async function preview(w: World, id: string, token?: string) {
  const res = await w.app.request(`https://candor.sh/v1/evidence/${id}/content`, { headers: { authorization: `Bearer ${token ?? (await w.personToken(BOB, "member"))}` } });
  return { status: res.status, text: await res.text(), headers: res.headers };
}

describe("adding evidence", () => {
  it("takes a clean file from Candor's app space, at its current version, and queues evidence.added with ids only", async () => {
    const w = await world();
    const f = w.drive.add({ org: ORG_A });
    const ev = await addEvidence(w, f, { citations: ["urn:admetos:companyos:document:pol_access"] });
    expect(ev).toMatchObject({ status: "active", tier: "nda", driveVersionId: f.versionId, watermark: true, allowDownload: false });
    expect(ev.urn).toBe(`urn:admetos:candor:evidence:${ev.id}`);
    const [added] = outbox(w, EVIDENCE_EVENT_TYPES.added);
    expect(added!.e).toMatchObject({ subject: ev.urn, orgid: ORG_A, actortype: "system", actorid: "candor", hopcount: 0 });
    expect(added!.e.idempotencykey).toMatch(/^candor\.evidence\.added:/);
    expect(added!.e.correlationid).toBe(added!.e.id);
    expect(added!.e.data).toMatchObject({ org: ORG_A, evidenceId: ev.id, tier: "nda", driveUrn: w.drive.urn(f) });
    expect((added!.e.data as { links: unknown[] }).links).toEqual([
      { rel: "from", urn: w.drive.urn(f), is: "file" },
      { rel: "about", urn: "urn:admetos:companyos:document:pol_access", is: "document" },
    ]);
    // The title the workspace chose stays out of the event.
    expect(JSON.stringify(added!.e)).not.toContain("SOC 2 Type II report");
  });

  it("refuses a file outside Candor's space, unscanned, blocked or trashed, and says only file_not_ready", async () => {
    const w = await world();
    for (const f of [w.drive.add({ org: ORG_A, space: "workspace" }), w.drive.add({ org: ORG_A, scan: "pending" }), w.drive.add({ org: ORG_A, scan: "blocked" }), w.drive.add({ org: ORG_A, trashed: true }), w.drive.add({ org: ORG_A, space: "other-app" }), w.drive.add({ org: ORG_B })]) {
      const r = await w.call("POST", "/v1/evidence", await admin(w), { driveUrn: w.drive.urn(f), title: "x", tier: "nda" });
      expect(r, f.id).toMatchObject({ status: 409, body: { error: "file_not_ready" } });
    }
    expect(w.rows("SELECT * FROM evidence")).toEqual([]);
    expect(outbox(w)).toEqual([]);
  });

  it("answers drive_unavailable when Drive does not answer, and stores nothing", async () => {
    const w = await world();
    const f = w.drive.add({ org: ORG_A });
    w.drive.state.down = true;
    const r = await w.call("POST", "/v1/evidence", await admin(w), { driveUrn: w.drive.urn(f), title: "x", tier: "nda" });
    expect(r).toMatchObject({ status: 503, body: { error: "drive_unavailable" } });
    expect(w.rows("SELECT * FROM evidence")).toEqual([]);
  });

  it("checks its input: a Drive file URN, a tier, dates in order and in the future, Company OS citations", async () => {
    const w = await world();
    const f = w.drive.add({ org: ORG_A });
    const t = await admin(w);
    const now = Date.now();
    for (const body of [
      { driveUrn: "https://drive.admetos.org/c/x", title: "x", tier: "nda" },
      { driveUrn: w.drive.urn(f), title: "x", tier: "secret" },
      { driveUrn: w.drive.urn(f), title: "", tier: "nda" },
      { driveUrn: w.drive.urn(f), title: "x", tier: "nda", validUntil: new Date(now - DAY).toISOString() },
      { driveUrn: w.drive.urn(f), title: "x", tier: "nda", validFrom: new Date(now + 9 * DAY).toISOString(), validUntil: new Date(now + 2 * DAY).toISOString() },
      { driveUrn: w.drive.urn(f), title: "x", tier: "nda", citations: ["urn:admetos:scalar:deal:d1"] },
      { driveUrn: w.drive.urn(f), title: "x", tier: "nda", bytes: "AAAA" },
    ]) {
      expect((await w.call("POST", "/v1/evidence", t, body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  it("is for owners and admins: a member, an agent and a product's token are refused", async () => {
    const w = await world();
    const f = w.drive.add({ org: ORG_A });
    const body = { driveUrn: w.drive.urn(f), title: "x", tier: "nda" };
    expect((await w.call("POST", "/v1/evidence", await w.personToken(BOB, "member"), body)).body.error).toBe("forbidden");
    expect((await w.call("POST", "/v1/evidence", await w.agentToken(), body)).body.error).toBe("person_required");
    expect((await w.call("POST", "/v1/evidence", await w.appToken(), body)).body.error).toBe("person_required");
    expect((await w.call("POST", "/v1/evidence/uploads", await w.personToken(BOB, "member"), { name: "r.pdf", bytes: 10 })).body.error).toBe("forbidden");
  });

  it("opens an upload into Candor's app space and answers only the one-upload ticket", async () => {
    const w = await world();
    const r = await w.call("POST", "/v1/evidence/uploads", await admin(w), { name: "soc2.pdf", bytes: 1024, mediaType: "application/pdf" });
    expect(r.status).toBe(201);
    expect(Object.keys(r.body.upload).sort()).toEqual(["expiresAt", "partBytes", "parts", "token", "url"]);
    expect(w.drive.calls.filter((c) => c.op === "startUpload")).toEqual([{ op: "startUpload", org: ORG_A }]);
  });
});

describe("reading evidence", () => {
  it("lists newest first in pages, and never another workspace's", async () => {
    const w = await world();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await addEvidence(w, w.drive.add({ org: ORG_A }))).id);
    await addEvidence(w, w.drive.add({ org: ORG_B }), {}, ORG_B);
    const t = await w.personToken(BOB, "member");
    const p1 = await w.call("GET", "/v1/evidence?limit=2", t);
    expect(p1.status).toBe(200);
    expect(p1.body.evidence).toHaveLength(2);
    const p2 = await w.call("GET", `/v1/evidence?limit=2&cursor=${encodeURIComponent(p1.body.cursor)}`, t);
    expect(p2.body.cursor).toBeNull();
    expect([...p1.body.evidence, ...p2.body.evidence].map((e: { id: string }) => e.id).sort()).toEqual([...ids].sort());
    expect((await w.call("GET", "/v1/evidence?cursor=nonsense", t)).status).toBe(400);
    const other = (await w.call("GET", "/v1/evidence", await w.personToken(BOB, "member", ORG_B))).body.evidence as { id: string }[];
    expect(other.every((e) => !ids.includes(e.id))).toBe(true);
    expect((await w.call("GET", `/v1/evidence/${ids[0]}`, await w.personToken(BOB, "member", ORG_B))).status).toBe(404);
  });

  it("serves a member's preview through the gate, proxied, sandboxed, with no URL in sight", async () => {
    const w = await world();
    const f = w.drive.add({ org: ORG_A, data: "%PDF-1.7 the report" });
    const ev = await addEvidence(w, f);
    const r = await preview(w, ev.id);
    expect(r.status).toBe(200);
    expect(r.text).toBe("%PDF-1.7 the report");
    expect(r.headers.get("content-type")).toBe("application/pdf");
    expect(r.headers.get("content-security-policy")).toContain("sandbox");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("location")).toBeNull();
    expect(w.drive.calls.filter((c) => c.op === "read")).toEqual([{ op: "read", org: ORG_A, fileId: f.id, versionId: f.versionId }]);
    // Another workspace's member reads nothing, as if it did not exist.
    expect((await preview(w, ev.id, await w.personToken(BOB, "member", ORG_B))).status).toBe(404);
    // An agent never receives bytes.
    expect((await preview(w, ev.id, await w.agentToken())).status).toBe(403);
  });

  it("downloads anything that is not a PDF or a raster image, never rendering it inline", async () => {
    const w = await world();
    const ev = await addEvidence(w, w.drive.add({ org: ORG_A, mediaType: "image/svg+xml", data: "<svg onload=alert(1)/>" }));
    const r = await preview(w, ev.id);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("application/octet-stream");
    expect(r.headers.get("content-disposition")).toBe("attachment");
  });
});

describe("a blocked or deleted file is never served (decision 4)", () => {
  it("withdraws every item on the file when Drive publishes file.blocked, and serves nothing after", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const f = w.drive.add({ org: ORG_A });
    const a = await addEvidence(w, f);
    const b = await addEvidence(w, f, { tier: "public" });
    const other = await addEvidence(w, w.drive.add({ org: ORG_A }));
    const blocked = driveEvent(DRIVE_EVENT_TYPES.fileBlocked, f);
    expect((await w.deliver(blocked)).status).toBe(200);
    expect(w.rows("SELECT id, status, withdrawn_reason FROM evidence ORDER BY id").filter((r) => r.id !== other.id)).toEqual(
      [a.id, b.id].sort().map((id) => ({ id, status: "withdrawn", withdrawn_reason: "file_blocked" })),
    );
    // Even if Drive still had the bytes clean, Candor does not ask for them.
    const reads = w.drive.calls.length;
    expect((await preview(w, a.id)).status).toBe(404);
    expect((await preview(w, b.id)).status).toBe(404);
    expect(w.drive.calls.length).toBe(reads);
    expect((await preview(w, other.id)).status).toBe(200);
    // One evidence.withdrawn per item, derived from Drive's event.
    const withdrawn = outbox(w, EVIDENCE_EVENT_TYPES.withdrawn);
    expect(withdrawn).toHaveLength(2);
    for (const { e } of withdrawn) expect(e).toMatchObject({ causationid: blocked.id, correlationid: blocked.id, hopcount: 1, actortype: "system", actorid: "candor" });
    // Redelivery changes nothing and queues nothing more.
    expect((await w.deliver(blocked)).body).toMatchObject({ duplicate: true });
    expect(outbox(w, EVIDENCE_EVENT_TYPES.withdrawn)).toHaveLength(2);
  });

  it("withdraws on file.deleted, and a withdrawn item never changes or comes back", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const f = w.drive.add({ org: ORG_A });
    const ev = await addEvidence(w, f);
    expect((await w.deliver(driveEvent(DRIVE_EVENT_TYPES.fileDeleted, f))).status).toBe(200);
    expect(w.rows("SELECT status, withdrawn_reason FROM evidence")).toEqual([{ status: "withdrawn", withdrawn_reason: "file_deleted" }]);
    const t = await admin(w);
    expect((await w.call("PATCH", `/v1/evidence/${ev.id}`, t, { tier: "public" })).body.error).toBe("conflict");
    expect((await w.call("PATCH", `/v1/evidence/${ev.id}`, t, { confirmVersion: true })).body.error).toBe("conflict");
    expect((await preview(w, ev.id)).status).toBe(404);
  });

  it("refuses and withdraws an item whose file Drive reports blocked at read time, before any event arrives", async () => {
    const w = await world();
    const f = w.drive.add({ org: ORG_A });
    const ev = await addEvidence(w, f);
    f.scan = "blocked";
    expect((await preview(w, ev.id)).status).toBe(404);
    expect(w.drive.calls.some((c) => c.op === "read")).toBe(false);
    expect(w.rows("SELECT status, withdrawn_reason FROM evidence")).toEqual([{ status: "withdrawn", withdrawn_reason: "file_blocked" }]);
    expect(outbox(w, EVIDENCE_EVENT_TYPES.withdrawn)).toHaveLength(1);
  });

  it("serves nothing from a trashed file, an unscanned new version, or a file moved out of Candor's space", async () => {
    const w = await world();
    const f1 = w.drive.add({ org: ORG_A });
    const e1 = await addEvidence(w, f1);
    f1.trashed = true;
    expect((await preview(w, e1.id)).status).toBe(404);

    const f2 = w.drive.add({ org: ORG_A });
    const e2 = await addEvidence(w, f2);
    w.drive.version(f2.id, "new bytes", "pending");
    expect((await preview(w, e2.id)).status).toBe(404);

    const f3 = w.drive.add({ org: ORG_A });
    const e3 = await addEvidence(w, f3);
    f3.space = "workspace";
    expect((await preview(w, e3.id)).status).toBe(404);
    expect(w.drive.calls.some((c) => c.op === "read")).toBe(false);
  });

  it("ignores a Drive event naming another workspace in its payload, or not from Drive", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const f = w.drive.add({ org: ORG_A });
    await addEvidence(w, f);
    expect((await w.deliver(driveEvent(DRIVE_EVENT_TYPES.fileBlocked, f, { org: ORG_B }))).status).toBe(200);
    const forged = createEvent({ source: "adm://operate", type: DRIVE_EVENT_TYPES.fileBlocked, subject: `urn:admetos:drive:file:${f.id}`, orgid: ORG_A, actortype: "system", actorid: "operate", data: { org: ORG_A, fileId: f.id, space: "app", by: { type: "app", id: "operate" }, versionId: f.versionId } }) as EventEnvelope;
    expect((await w.deliver(forged)).status).toBe(200);
    expect(w.rows("SELECT status FROM evidence")).toEqual([{ status: "active" }]);
  });
});

describe("a new version needs a person (decision 4)", () => {
  it("file.versioned holds the item until an owner or admin confirms the new version", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const f = w.drive.add({ org: ORG_A, data: "v1" });
    const ev = await addEvidence(w, f);
    w.drive.version(f.id, "v2");
    expect((await w.deliver(driveEvent(DRIVE_EVENT_TYPES.fileVersioned, f))).status).toBe(200);
    expect(w.rows("SELECT status FROM evidence")).toEqual([{ status: "needs_confirmation" }]);
    expect((await preview(w, ev.id)).status).toBe(404);
    expect(outbox(w, EVIDENCE_EVENT_TYPES.updated)).toHaveLength(1);

    expect((await w.call("PATCH", `/v1/evidence/${ev.id}`, await w.personToken(BOB, "member"), { confirmVersion: true })).body.error).toBe("forbidden");
    const ok = await w.call("PATCH", `/v1/evidence/${ev.id}`, await admin(w), { confirmVersion: true });
    expect(ok.body.evidence).toMatchObject({ status: "active", driveVersionId: f.versionId });
    const r = await preview(w, ev.id);
    expect(r).toMatchObject({ status: 200, text: "v2" });
  });

  it("never serves a version other than the confirmed one, even before the event arrives", async () => {
    const w = await world();
    const f = w.drive.add({ org: ORG_A, data: "v1" });
    const ev = await addEvidence(w, f);
    w.drive.version(f.id, "v2");
    expect((await preview(w, ev.id)).status).toBe(404);
  });
});

describe("changing and withdrawing", () => {
  it("changes tier, switches and dates with a compare-and-set, and queues evidence.updated", async () => {
    const w = await world();
    const ev = await addEvidence(w, w.drive.add({ org: ORG_A }));
    const t = await admin(w);
    const r = await w.call("PATCH", `/v1/evidence/${ev.id}`, t, { tier: "approval", allowDownload: true, watermark: false, citations: ["urn:admetos:companyos:document:pol_1"] });
    expect(r.body.evidence).toMatchObject({ tier: "approval", allowDownload: true, watermark: false, citations: ["urn:admetos:companyos:document:pol_1"] });
    expect(outbox(w, EVIDENCE_EVENT_TYPES.updated)).toHaveLength(1);
    expect((await w.call("PATCH", `/v1/evidence/${ev.id}`, t, { driveUrn: "urn:admetos:drive:file:fil_00000000000000000099" })).status).toBe(400);
  });

  it("withdraws for good, once", async () => {
    const w = await world();
    const ev = await addEvidence(w, w.drive.add({ org: ORG_A }));
    const t = await admin(w);
    expect((await w.call("POST", `/v1/evidence/${ev.id}/withdraw`, await w.personToken(BOB, "member"))).body.error).toBe("forbidden");
    const r = await w.call("POST", `/v1/evidence/${ev.id}/withdraw`, t);
    expect(r.body.evidence).toMatchObject({ status: "withdrawn", withdrawnReason: "member" });
    expect((await w.call("POST", `/v1/evidence/${ev.id}/withdraw`, t)).status).toBe(200);
    expect(outbox(w, EVIDENCE_EVENT_TYPES.withdrawn)).toHaveLength(1);
    expect((await preview(w, ev.id)).status).toBe(404);
  });
});

describe("validity (decision 10)", () => {
  it("queues evidence.expiring 30 days ahead, once per date, and again for a new date", async () => {
    const w = await world();
    const until = new Date(Date.now() + 40 * DAY).toISOString();
    const ev = await addEvidence(w, w.drive.add({ org: ORG_A }), { validUntil: until });
    expect(await sweepEvidence(w.d1, Date.now())).toEqual({ expiring: 0, expired: 0 });
    const at = Date.now() + 11 * DAY;
    expect(await sweepEvidence(w.d1, at)).toEqual({ expiring: 1, expired: 0 });
    expect(await sweepEvidence(w.d1, at + 1000)).toEqual({ expiring: 0, expired: 0 });
    const [exp] = outbox(w, EVIDENCE_EVENT_TYPES.expiring);
    expect(exp!.e.data).toMatchObject({ evidenceId: ev.id, validUntil: new Date(until).toISOString() });
    expect(exp!.e.idempotencykey).toBe(`candor.evidence.expiring:${ev.id}:${new Date(until).toISOString()}`);
    // Still served until the date passes.
    expect((await preview(w, ev.id)).status).toBe(200);

    await w.call("PATCH", `/v1/evidence/${ev.id}`, await admin(w), { validUntil: new Date(Date.now() + 50 * DAY).toISOString() });
    expect(await sweepEvidence(w.d1, Date.now() + 21 * DAY)).toEqual({ expiring: 1, expired: 0 });
    expect(outbox(w, EVIDENCE_EVENT_TYPES.expiring)).toHaveLength(2);
  });

  it("expires an item when its date passes, refuses to serve it even before the sweep, and a new date revives it", async () => {
    const w = await world();
    const ev = await addEvidence(w, w.drive.add({ org: ORG_A }), { validUntil: new Date(Date.now() + 2 * DAY).toISOString() });
    w.clock.offsetMs = 3 * DAY;
    expect((await preview(w, ev.id)).status).toBe(404);
    // Past its date it is no longer "expiring": it expires.
    expect(await sweepEvidence(w.d1, w.now())).toEqual({ expiring: 0, expired: 1 });
    expect(outbox(w, EVIDENCE_EVENT_TYPES.updated).map(({ e }) => e.idempotencykey)).toEqual([expect.stringMatching(/^candor\.evidence\.updated:ev_[0-9A-Za-z]{22}:expired:/)]);
    expect(w.rows("SELECT status FROM evidence")).toEqual([{ status: "expired" }]);
    expect(await sweepEvidence(w.d1, w.now())).toEqual({ expiring: 0, expired: 0 });
    const r = await w.call("PATCH", `/v1/evidence/${ev.id}`, await admin(w), { validUntil: new Date(w.now() + 60 * DAY).toISOString() });
    expect(r.body.evidence.status).toBe("active");
    expect((await preview(w, ev.id)).status).toBe(200);
    expect(EXPIRING_NOTICE_MS).toBe(30 * DAY);
  });
});
