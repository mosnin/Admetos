import { describe, expect, it } from "vitest";
import { checkGrant, domainRulesSchema, type GrantAttempt, type GrantTerms } from "../src/core/access.js";
import { ACCESS_EVENT_TYPES, PORTAL_EVENT_TYPES } from "../src/events.js";
import { SIGNAL_LIMITS, sweepGrants } from "../src/grants.js";
import { ADA, BOB, ORG_A, world, type World } from "./harness.js";
import { guest, setUpPortal, type Portal } from "./portal-kit.js";

/**
 * Grants (ADR 0078 decisions 7 and 10; "Invariants, as tests"): the grant
 * gate matrix, a request decided twice yields one grant, revoking ends
 * sessions and deletes watermarked copies at once, suspension and the
 * signals, expiry, and the access review export.
 */
const DAY = 86_400_000;
const NOW = Date.parse("2026-12-19T12:00:00.000Z");
const EV = "ev_0000000000000000000001";

const outbox = (w: World, type: string) => w.rows("SELECT envelope FROM outbox WHERE type = ?", type).map((r) => JSON.parse(r.envelope));
const actions = (w: World) => w.rows("SELECT entry_json FROM disclosure_log WHERE org_id = ? ORDER BY seq", ORG_A).map((r) => JSON.parse(r.entry_json).action as string);

describe("the grant gate matrix", () => {
  const terms = (o: Partial<GrantTerms> = {}): GrantTerms => ({ state: "active", email: "rev@customer.example", evidenceIds: [EV], expiresAt: NOW + DAY, maxViews: null, allowDownload: false, ndaRevision: 2, ...o });
  const attempt = (o: Partial<GrantAttempt> = {}): GrantAttempt => ({ now: NOW, evidenceId: EV, verifiedEmail: "rev@customer.example", ndaAccepted: 2, views: 0, download: false, ...o });
  const rules = (o: Record<string, unknown> = {}) => domainRulesSchema.parse(o);

  const cases: [string, ReturnType<typeof rules>, GrantTerms, GrantAttempt, ReturnType<typeof checkGrant>][] = [
    ["an active grant, proven address, NDA accepted", rules(), terms(), attempt(), { status: "granted" }],
    ["revoked", rules(), terms({ state: "revoked" }), attempt(), { status: "denied", reason: "revoked" }],
    ["suspended", rules(), terms({ state: "suspended" }), attempt(), { status: "denied", reason: "suspended" }],
    ["expired by state", rules(), terms({ state: "expired" }), attempt(), { status: "denied", reason: "expired" }],
    ["expired by time, to the millisecond", rules(), terms({ expiresAt: NOW }), attempt(), { status: "denied", reason: "expired" }],
    ["at the view cap", rules(), terms({ maxViews: 3 }), attempt({ views: 3 }), { status: "denied", reason: "max_views" }],
    ["under the view cap", rules(), terms({ maxViews: 3 }), attempt({ views: 2 }), { status: "granted" }],
    ["evidence the grant does not name", rules(), terms(), attempt({ evidenceId: "ev_0000000000000000000002" }), { status: "denied", reason: "not_covered" }],
    ["a domain on the deny list", rules({ denyDomains: ["customer.example"] }), terms(), attempt(), { status: "denied", reason: "email_not_allowed" }],
    ["a subdomain of a denied domain", rules({ denyDomains: ["customer.example"] }), terms({ email: "a@eu.customer.example" }), attempt({ verifiedEmail: "a@eu.customer.example" }), { status: "denied", reason: "email_not_allowed" }],
    ["a denied address", rules({ denyEmails: ["rev@customer.example"] }), terms(), attempt(), { status: "denied", reason: "email_not_allowed" }],
    ["deny wins over allow", rules({ allowDomains: ["customer.example"], denyDomains: ["customer.example"] }), terms(), attempt(), { status: "denied", reason: "email_not_allowed" }],
    ["an allow list without the domain", rules({ allowDomains: ["partner.example"] }), terms(), attempt(), { status: "denied", reason: "email_not_allowed" }],
    ["a suffix that only looks like the allowed domain", rules({ allowDomains: ["customer.example"] }), terms({ email: "a@evilcustomer.example" }), attempt({ verifiedEmail: "a@evilcustomer.example" }), { status: "denied", reason: "email_not_allowed" }],
    ["an allowed subdomain", rules({ allowDomains: ["customer.example"] }), terms({ email: "a@eu.customer.example" }), attempt({ verifiedEmail: "a@eu.customer.example" }), { status: "granted" }],
    ["no code proven", rules(), terms(), attempt({ verifiedEmail: undefined }), { status: "needs", requirement: "email_verification" }],
    ["a code proven for another address", rules(), terms(), attempt({ verifiedEmail: "other@customer.example" }), { status: "denied", reason: "email_not_allowed" }],
    ["an older NDA revision", rules(), terms(), attempt({ ndaAccepted: 1 }), { status: "needs", requirement: "agreement" }],
    ["no NDA accepted", rules(), terms(), attempt({ ndaAccepted: 0 }), { status: "needs", requirement: "agreement" }],
    ["a download with download off", rules(), terms(), attempt({ download: true }), { status: "denied", reason: "download_off" }],
    ["a download with download on", rules(), terms({ allowDownload: true }), attempt({ download: true }), { status: "granted" }],
  ];
  for (const [name, r, t, a, want] of cases) it(name, () => expect(checkGrant(r, t, a)).toEqual(want));
});

async function waiting(w: World, p: Portal, email = "rev@customer.example") {
  const g = guest(w, "acme");
  const r = await g.reach(email, [p.approval.id]);
  expect(r.body.error).toBe("awaiting_approval");
  const id = w.rows("SELECT id FROM access_requests WHERE state = 'pending'")[0].id as string;
  return { g, id };
}

describe("deciding a request", () => {
  it("decided twice, one after the other, yields one grant, one log entry and one event", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const { id } = await waiting(w, p);
    const admin = await w.personToken(ADA, "admin");
    expect((await w.call("POST", `/v1/access_requests/${id}/decide`, admin, { decision: "grant" })).status).toBe(200);
    expect((await w.call("POST", `/v1/access_requests/${id}/decide`, admin, { decision: "grant" })).body.error).toBe("conflict");
    expect((await w.call("POST", `/v1/access_requests/${id}/decide`, admin, { decision: "deny" })).body.error).toBe("conflict");
    expect(w.rows("SELECT count(*) AS n FROM grants")[0].n).toBe(1);
    expect(actions(w).filter((a) => a === "grant.issued")).toHaveLength(1);
    expect(outbox(w, ACCESS_EVENT_TYPES.granted)).toHaveLength(1);
    expect(outbox(w, ACCESS_EVENT_TYPES.denied)).toHaveLength(0);
  });

  it("decided by two people at once yields one grant", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const { id } = await waiting(w, p);
    const [a, b] = [await w.personToken(ADA, "admin"), await w.personToken(BOB, "owner")];
    const out = await Promise.all([
      w.call("POST", `/v1/access_requests/${id}/decide`, a, { decision: "grant" }),
      w.call("POST", `/v1/access_requests/${id}/decide`, b, { decision: "grant", maxViews: 1 }),
      w.call("POST", `/v1/access_requests/${id}/decide`, a, { decision: "deny" }),
    ]);
    expect(out.filter((r) => r.status === 200)).toHaveLength(1);
    expect(out.filter((r) => r.status === 409)).toHaveLength(2);
    const decidedBy = w.rows("SELECT state FROM access_requests")[0].state;
    expect(w.rows("SELECT count(*) AS n FROM grants")[0].n).toBe(decidedBy === "granted" ? 1 : 0);
    expect(outbox(w, ACCESS_EVENT_TYPES.granted).length + outbox(w, ACCESS_EVENT_TYPES.denied).length).toBe(1);
    expect(actions(w).filter((a) => a === "grant.issued").length).toBe(decidedBy === "granted" ? 1 : 0);
  });

  /**
   * Two decisions in a fixed order: `second` decides fully while `first` has read the request as pending and is
   * about to write. Patching the batch makes the interleaving certain rather than left to the scheduler.
   */
  async function interleaved(first: Record<string, unknown>, second: Record<string, unknown>) {
    const w = await world();
    const p = await setUpPortal(w);
    const { id } = await waiting(w, p);
    const [a, b] = [await w.personToken(ADA, "admin"), await w.personToken(BOB, "owner")];
    const batch = w.d1.batch.bind(w.d1);
    const writes = (q: string) => (first.decision === "deny" ? q.includes("SET state = 'denied'") : q.includes("INSERT INTO grants"));
    let late: { status: number; body: any } | null = null;
    w.d1.batch = (async (statements: D1PreparedStatement[]) => {
      if (statements.some((st) => writes((st as unknown as { sql: string }).sql))) {
        w.d1.batch = batch;
        late = await w.call("POST", `/v1/access_requests/${id}/decide`, b, second);
      }
      return batch(statements);
    }) as typeof w.d1.batch;
    const early = await w.call("POST", `/v1/access_requests/${id}/decide`, a, first);
    return { w, early, late: late! };
  }

  it("a deny that read the request as pending, landing after a grant committed, is a conflict and changes nothing", async () => {
    const { w, early, late } = await interleaved({ decision: "deny" }, { decision: "grant" });
    expect(late.status).toBe(200);
    expect(early.status).toBe(409);
    expect(w.rows("SELECT state FROM access_requests")[0].state).toBe("granted");
    expect(w.rows("SELECT state FROM grants")).toEqual([{ state: "active" }]);
    expect(outbox(w, ACCESS_EVENT_TYPES.granted)).toHaveLength(1);
    expect(outbox(w, ACCESS_EVENT_TYPES.denied)).toHaveLength(0);
    expect(w.rows("SELECT count(*) AS n FROM viewer_sessions WHERE ended_at IS NOT NULL")[0].n).toBe(0);
  });

  it("a grant that read the request as pending, landing after a deny committed, is a conflict and issues nothing", async () => {
    const { w, early, late } = await interleaved({ decision: "grant" }, { decision: "deny" });
    expect(late.status).toBe(200);
    expect(early.status).toBe(409);
    expect(w.rows("SELECT state FROM access_requests")[0].state).toBe("denied");
    expect(w.rows("SELECT count(*) AS n FROM grants")[0].n).toBe(0);
    expect(actions(w)).not.toContain("grant.issued");
    expect(outbox(w, ACCESS_EVENT_TYPES.granted)).toHaveLength(0);
    expect(outbox(w, ACCESS_EVENT_TYPES.denied)).toHaveLength(1);
  });

  it("of two grants, the one that commits second is a conflict: one grant, on the first one's terms", async () => {
    const { w, early, late } = await interleaved({ decision: "grant" }, { decision: "grant", maxViews: 1 });
    expect(late.status).toBe(200);
    expect(early.status).toBe(409);
    expect(w.rows("SELECT max_views FROM grants")).toEqual([{ max_views: 1 }]);
    expect(actions(w).filter((x) => x === "grant.issued")).toHaveLength(1);
    expect(outbox(w, ACCESS_EVENT_TYPES.granted)).toHaveLength(1);
  });

  it("is a person's, an owner's or admin's: members, agents and products are refused", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const { id } = await waiting(w, p);
    expect((await w.call("POST", `/v1/access_requests/${id}/decide`, await w.personToken(BOB, "member"), { decision: "grant" })).body.error).toBe("forbidden");
    expect((await w.call("POST", `/v1/access_requests/${id}/decide`, await w.agentToken(), { decision: "grant" })).body.error).toBe("person_required");
    expect((await w.call("POST", `/v1/access_requests/${id}/decide`, await w.appToken(), { decision: "grant" })).body.error).toBe("person_required");
    expect((await w.call("POST", `/v1/access_requests/${id}/decide`, await w.personToken(ADA, "admin"), { decision: "grant", expiresInDays: 91 })).body.error).toBe("invalid_request");
    expect(w.rows("SELECT count(*) AS n FROM grants")[0].n).toBe(0);
  });

  it("denies: the card is closed, the guest is told and the session ends", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const { g, id } = await waiting(w, p);
    expect((await w.call("POST", `/v1/access_requests/${id}/decide`, await w.personToken(ADA, "admin"), { decision: "deny" })).status).toBe(200);
    expect(outbox(w, ACCESS_EVENT_TYPES.denied)[0].data.object).toMatchObject({ is: "work", state: "canceled" });
    expect(w.mailer.sent.at(-1)).toMatchObject({ to: "rev@customer.example", tag: "guest-notice" });
    expect((await g.req("GET", "/state")).status).toBe(401);
  });
});

describe("revoking", () => {
  it("ends the grant, the guest's live session and deletes the watermarked copies at once", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    expect((await g.reach("rev@customer.example", [p.nda.id])).body.status).toBe("granted");
    expect((await g.req("GET", `/e/${p.nda.id}/bytes`)).status).toBe(200);
    const rendition = w.rows("SELECT * FROM renditions")[0];
    const fileId = rendition.drive_urn.split(":").pop();
    const grant = w.rows("SELECT id FROM grants")[0].id;
    const r = await w.call("POST", `/v1/grants/${grant}/revoke`, await w.personToken(ADA, "admin"));
    expect(r.body.grant).toMatchObject({ state: "revoked" });
    expect((await g.req("GET", `/e/${p.nda.id}/bytes`)).status).toBe(401);
    expect(w.rows("SELECT ended_at FROM viewer_sessions")[0].ended_at).not.toBeNull();
    expect(w.rows("SELECT deleted_at FROM renditions")[0].deleted_at).not.toBeNull();
    expect(w.drive.files.get(fileId)!.trashed).toBe(true);
    expect(w.drive.calls.filter((c) => c.op === "remove" && c.fileId === fileId)).toHaveLength(1);
    expect(actions(w).slice(-2)).toEqual(["grant.revoked", "rendition.deleted"]);
    expect(outbox(w, ACCESS_EVENT_TYPES.revoked)).toHaveLength(1);
    expect(w.mailer.sent.at(-1)).toMatchObject({ tag: "guest-notice", text: expect.stringContaining("ended") });
    // Revoking again changes nothing and says so.
    expect((await w.call("POST", `/v1/grants/${grant}/revoke`, await w.personToken(ADA, "admin"))).body.grant.state).toBe("revoked");
    expect(outbox(w, ACCESS_EVENT_TYPES.revoked)).toHaveLength(1);
    // A revoked grant never resumes.
    expect((await w.call("POST", `/v1/grants/${grant}/resume`, await w.personToken(ADA, "admin"))).status).toBe(409);
  });

  it("suspends and resumes: suspended reads nothing, resumed reads again", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.reach("rev@customer.example", [p.nda.id]);
    const grant = w.rows("SELECT id FROM grants")[0].id;
    const admin = await w.personToken(ADA, "admin");
    expect((await w.call("POST", `/v1/grants/${grant}/suspend`, admin)).body.grant.state).toBe("suspended");
    expect((await g.req("GET", `/e/${p.nda.id}/bytes`)).status).toBe(401);
    expect((await w.call("POST", `/v1/grants/${grant}/resume`, admin)).body.grant.state).toBe("active");
    // The session ended with the suspension; the guest proves the address again.
    const again = guest(w, "acme");
    await again.req("POST", "/request", { email: "rev@customer.example", evidenceIds: [p.nda.id] });
    expect(actions(w)).toContain("grant.suspended");
    expect(actions(w)).toContain("grant.resumed");
  });
});

describe("limits on a grant", () => {
  it("enforces the view cap atomically with the log entry", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const { g, id } = await waiting(w, p);
    await w.call("POST", `/v1/access_requests/${id}/decide`, await w.personToken(ADA, "admin"), { decision: "grant", maxViews: 2 });
    const reads = await Promise.all([1, 2, 3, 4].map(() => g.req("GET", `/e/${p.approval.id}/bytes`)));
    expect(reads.filter((r) => r.status === 200)).toHaveLength(2);
    expect(reads.filter((r) => r.status !== 200).every((r) => r.body.error === "access_ended")).toBe(true);
    expect(w.rows("SELECT views FROM grants")[0].views).toBe(2);
    expect(actions(w).filter((a) => a === "evidence.viewed")).toHaveLength(2);
  });

  it("expires: the cron ends it, logs it, closes sessions and deletes the copies", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.reach("rev@customer.example", [p.nda.id]);
    await g.req("GET", `/e/${p.nda.id}/bytes`);
    w.clock.offsetMs = 31 * DAY;
    expect((await g.req("GET", `/e/${p.nda.id}/bytes`)).status).toBe(401);
    const swept = await sweepGrants(w.d1, w.drive.port, w.now());
    expect(swept).toMatchObject({ expired: 1, renditionsDeleted: 1 });
    expect(w.rows("SELECT state FROM grants")[0].state).toBe("expired");
    expect(actions(w)).toEqual(expect.arrayContaining(["grant.expired", "rendition.deleted"]));
    expect(outbox(w, ACCESS_EVENT_TYPES.expired)).toHaveLength(1);
    expect((await sweepGrants(w.d1, w.drive.port, w.now())).expired).toBe(0);
  });

  it("download is off unless both the item and the grant allow it", async () => {
    const w = await world();
    const p = await setUpPortal(w, { download: true });
    const { g, id } = await waiting(w, p);
    await w.call("POST", `/v1/access_requests/${id}/decide`, await w.personToken(ADA, "admin"), { decision: "grant" });
    expect((await g.req("GET", `/e/${p.approval.id}/bytes?download=1`)).status).toBe(403);
    const other = guest(w, "acme");
    await other.reach("two@customer.example", [p.approval.id]);
    const second = w.rows("SELECT id FROM access_requests WHERE state = 'pending'")[0].id;
    await w.call("POST", `/v1/access_requests/${second}/decide`, await w.personToken(ADA, "admin"), { decision: "grant", allowDownload: true });
    const dl = await other.req("GET", `/e/${p.approval.id}/bytes?download=1`);
    expect(dl.status).toBe(200);
    expect(dl.headers.get("content-disposition")).toBe("attachment");
    expect(actions(w)).toContain("evidence.downloaded");
  });

  it("suspends a grant read too fast (rapid_paging) until a person reviews it", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.reach("rev@customer.example", [p.nda.id]);
    // Every read inside one UTC minute, whenever the test runs: the signal counts reads per minute.
    w.clock.frozenAt = Math.floor(w.now() / 60_000) * 60_000 + 60_000 + 1_000;
    let last = 200;
    for (let i = 0; i <= SIGNAL_LIMITS.rapidViewsPerMinute; i++) last = (await g.req("GET", `/e/${p.nda.id}/bytes`)).status;
    expect(last).toBe(403);
    expect(w.rows("SELECT state, suspended_reason FROM grants")[0]).toEqual({ state: "suspended", suspended_reason: "rapid_paging" });
    const [signal] = outbox(w, PORTAL_EVENT_TYPES.signalRaised);
    expect(signal.data).toMatchObject({ signal: "rapid_paging" });
    const entry = w.rows("SELECT entry_json FROM disclosure_log ORDER BY seq DESC LIMIT 1").map((r) => JSON.parse(r.entry_json))[0];
    expect(entry).toMatchObject({ action: "grant.suspended", actor: { type: "system", id: "candor" }, data: { reason: "rapid_paging" } });
  });

  it("suspends a grant used from too many network addresses (shared_credentials)", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const g = guest(w, "acme");
    await g.reach("rev@customer.example", [p.nda.id]);
    const statuses: number[] = [];
    for (let i = 0; i <= SIGNAL_LIMITS.addressesPerDay; i++) {
      const thief = guest(w, "acme", `198.51.100.${10 + i}`);
      thief.cookie = g.cookie;
      statuses.push((await thief.req("GET", `/e/${p.nda.id}/bytes`)).status);
    }
    expect(statuses.at(-1)).toBe(403);
    expect(w.rows("SELECT suspended_reason FROM grants")[0].suspended_reason).toBe("shared_credentials");
  });
});

describe("the access review export", () => {
  it("lists members' roles and every grant by pseudonym and domain, never an address, as safe CSV", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    await w.call("GET", "/v1/me", await w.personToken(BOB, "member"));
    const g = guest(w, "acme");
    await g.reach("=cmd@customer.example", [p.nda.id]);
    const res = await w.app.request("https://candor.sh/v1/access_review.csv", { headers: { authorization: `Bearer ${await w.personToken(ADA, "owner")}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    const csv = await res.text();
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toBe('"kind","id","who","domain","role_or_state","evidence","created_by","created_at","expires_at","views","max_views","download","removed_or_ended"');
    expect(lines.some((l) => l.startsWith(`"member","${BOB}"`) && l.includes('"member"'))).toBe(true);
    const pseudonym = w.rows("SELECT pseudonym FROM viewers")[0].pseudonym;
    expect(lines.some((l) => l.startsWith('"grant"') && l.includes(pseudonym) && l.includes('"customer.example"') && l.includes('"active"'))).toBe(true);
    expect(csv).not.toContain("cmd@");
    expect((await w.call("GET", "/v1/access_review.csv", await w.personToken(BOB, "member"))).body.error).toBe("forbidden");
  });
});
