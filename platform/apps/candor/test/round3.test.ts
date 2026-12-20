import type { EventEnvelope } from "@admetos/contracts";
import { createEvent } from "@admetos/sdk/events";
import type { RateLimiter } from "@admetos/sdk/ratelimit";
import { describe, expect, it } from "vitest";
import type { Drafter } from "../src/drafting.js";
import { sweepEvidence } from "../src/evidence.js";
import { METERS, recordTrustPageDays } from "../src/meter.js";
import { COMPANY_OS_EVENT_TYPES } from "../src/reviews.js";
import { testD1 } from "./d1.js";
import { ADA, ORG_A, ORG_B, world, type World } from "./harness.js";
import { guest, samplePdf, setUpPortal } from "./portal-kit.js";
import { getReview, importReview, outbox, POLICY } from "./review-kit.js";

/**
 * Review round 3: each finding that was a behaviour defect, as the behaviour it should have had.
 */
const DAY = 86_400_000;
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const actions = (w: World) => w.rows("SELECT entry_json FROM disclosure_log WHERE org_id = ? ORDER BY seq", ORG_A).map((r) => JSON.parse(r.entry_json).action as string);

async function addListed(w: World, p: Awaited<ReturnType<typeof setUpPortal>>, body: Record<string, unknown>, file = w.drive.add({ org: ORG_A, data: "PK\u0003\u0004 a word file", mediaType: DOCX })) {
  const owner = await w.personToken(ADA, "owner");
  const r = await w.call("POST", "/v1/evidence", owner, { driveUrn: w.drive.urn(file), title: "Vendor questionnaire", ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const id = r.body.evidence.id as string;
  await p.publish([p.pub.id, p.nda.id, p.approval.id, id]);
  return id;
}

describe("a type the browser cannot show is a download (finding: download switch bypass)", () => {
  it("a public item with downloads off is refused, not sent as an attachment; with downloads on it is sent", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const id = await addListed(w, p, { tier: "public" });
    const anyone = guest(w, "acme");
    const r = await anyone.req("GET", `/e/${id}/bytes`);
    expect(r.status).toBe(403);
    expect(r.headers.get("content-disposition")).toBeNull();
    expect((await w.call("PATCH", `/v1/evidence/${id}`, await w.personToken(ADA, "owner"), { allowDownload: true })).status).toBe(200);
    const ok = await anyone.req("GET", `/e/${id}/bytes`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-disposition")).toBe("attachment");
    // A PDF is still shown inline with downloads off.
    expect((await anyone.req("GET", `/e/${p.pub.id}/bytes`)).headers.get("content-disposition")).toBe("inline");
  });

  it("under a grant without downloads it is refused and nothing is logged; with them it counts as a download", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const id = await addListed(w, p, { tier: "nda", allowDownload: true, watermark: false });
    const g = guest(w, "acme");
    await g.reach("rev@customer.example", [id]);
    expect(w.rows("SELECT allow_download FROM grants")).toEqual([{ allow_download: 0 }]);
    const refused = await g.req("GET", `/e/${id}/bytes`);
    expect(refused.status).toBe(403);
    expect(actions(w).filter((a) => a.startsWith("evidence."))).toEqual([]);
    expect(w.rows("SELECT count(*) AS n FROM disclosures")[0].n).toBe(0);
    w.raw.prepare("UPDATE grants SET allow_download = 1").run();
    const got = await g.req("GET", `/e/${id}/bytes`);
    expect(got.status).toBe(200);
    expect(got.headers.get("content-disposition")).toBe("attachment");
    expect(actions(w).filter((a) => a.startsWith("evidence."))).toEqual(["evidence.downloaded"]);
    expect(w.rows("SELECT views, downloads FROM disclosures")).toEqual([{ views: 0, downloads: 1 }]);
  });
});

describe("the per-network code limit is one counter across workspaces (finding: limiter scope)", () => {
  it("takes the network's key under a scope of its own, the same whichever workspace is asked", async () => {
    const calls: { scope: string; keys: string[] }[] = [];
    const limiter: RateLimiter = {
      async take(scope, limits) {
        calls.push({ scope, keys: limits.map((l) => l.key) });
        return { ok: true };
      },
    };
    const w = await world({ limiter });
    await setUpPortal(w);
    const b = await setUpPortal(w, { org: ORG_B, slug: "globex" });
    await guest(w, "acme").req("POST", "/request", { email: "rev@customer.example", evidenceIds: [(w.rows("SELECT id FROM evidence WHERE org_id = ? AND tier = 'nda'", ORG_A)[0].id as string)] });
    await guest(w, "globex").req("POST", "/request", { email: "rev@customer.example", evidenceIds: [b.nda.id] });
    const network = calls.filter((c) => c.keys.some((k) => k.startsWith("candor:code:ip60:")));
    expect(network).toHaveLength(2);
    for (const c of network) {
      expect(c.keys).toHaveLength(1);
      expect(c.scope).not.toContain(ORG_A);
      expect(c.scope).not.toContain(ORG_B);
    }
    expect(network[0]!.scope).toBe(network[1]!.scope);
    // The address and workspace keys stay under the workspace's scope.
    const perOrg = calls.filter((c) => c.keys.some((k) => k.startsWith("candor:code:addr1:")));
    expect(perOrg.map((c) => c.scope)).toEqual([`portal:code:${ORG_A}`, `portal:code:${ORG_B}`]);
  });
});

describe("an approval signs off on the draft the person saw (finding: approval not bound to the draft)", () => {
  it("approving the draft as it stands needs its version; a draft replaced since is a conflict", async () => {
    const w = await world();
    const admin = await w.personToken(ADA, "admin");
    const r = (await importReview(w)).res.body.review;
    const item = (await getReview(w, r.id)).items.find((i) => i.rowId === "rot")!;
    expect((await w.call("POST", "/v1/answers", admin, { review: r.urn, item: item.urn, text: "Every 90 days.", citations: [POLICY] })).status).toBeLessThan(300);
    const seen = (await getReview(w, r.id)).items.find((i) => i.id === item.id)! as unknown as { version: string; draft: string };
    expect(seen.draft).toBe("Every 90 days.");
    w.clock.offsetMs += 1000;
    // Someone else replaces the draft after the person opened the item.
    expect((await w.call("POST", "/v1/answers", admin, { review: r.urn, item: item.urn, text: "Never.", citations: [POLICY] })).status).toBeLessThan(300);
    const path = `/v1/reviews/${r.id}/items/${item.id}/approve`;
    expect((await w.call("POST", path, admin, {})).status).toBe(400);
    const stale = await w.call("POST", path, admin, { seen: seen.version });
    expect(stale.status).toBe(409);
    expect((await getReview(w, r.id)).items.find((i) => i.id === item.id)!.state).not.toBe("approved");
    const now = (await getReview(w, r.id)).items.find((i) => i.id === item.id)! as unknown as { version: string };
    const ok = await w.call("POST", path, admin, { seen: now.version });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.item.draft).toBe("Never.");
    // A person's own text and citations need no version: that is what they approve.
    const enc = (await getReview(w, r.id)).items.find((i) => i.rowId === "enc")!;
    expect((await w.call("POST", `/v1/reviews/${r.id}/items/${enc.id}/approve`, admin, { text: "Yes.", citations: [POLICY] })).status).toBe(200);
  });
});

describe("a renewed item is served only at a confirmed version (finding: expiry drops needs_confirmation)", () => {
  it("a version that arrived while the item was expired must be confirmed after renewal", async () => {
    const w = await world();
    const admin = await w.personToken(ADA, "admin");
    const f = w.drive.add({ org: ORG_A, data: await samplePdf(), mediaType: "application/pdf" });
    const ev = (await w.call("POST", "/v1/evidence", admin, { driveUrn: w.drive.urn(f), title: "SOC 2", tier: "nda", validUntil: new Date(w.now() + DAY).toISOString() })).body.evidence;
    w.clock.offsetMs = 2 * DAY;
    expect((await sweepEvidence(w.d1, w.now())).expired).toBe(1);
    w.drive.version(f.id, "%PDF-1.7 new version");
    const renewed = await w.call("PATCH", `/v1/evidence/${ev.id}`, admin, { validUntil: new Date(w.now() + 365 * DAY).toISOString() });
    expect(renewed.status, JSON.stringify(renewed.body)).toBe(200);
    expect(renewed.body.evidence.status).toBe("needs_confirmation");
    const confirmed = await w.call("PATCH", `/v1/evidence/${ev.id}`, admin, { confirmVersion: true });
    expect(confirmed.body.evidence).toMatchObject({ status: "active", driveVersionId: f.versionId });
  });

  it("renewal with no new version makes it active again", async () => {
    const w = await world();
    const admin = await w.personToken(ADA, "admin");
    const f = w.drive.add({ org: ORG_A });
    const ev = (await w.call("POST", "/v1/evidence", admin, { driveUrn: w.drive.urn(f), title: "SOC 2", tier: "nda", validUntil: new Date(w.now() + DAY).toISOString() })).body.evidence;
    w.clock.offsetMs = 2 * DAY;
    await sweepEvidence(w.d1, w.now());
    const renewed = await w.call("PATCH", `/v1/evidence/${ev.id}`, admin, { validUntil: new Date(w.now() + 365 * DAY).toISOString() });
    expect(renewed.body.evidence.status).toBe("active");
  });
});

describe("evidence not valid yet is withheld (finding: validFrom untested)", () => {
  it("is absent from the trust page, unreadable in preview and the portal, and servable once its date comes", async () => {
    const w = await world();
    const p = await setUpPortal(w);
    const f = w.drive.add({ org: ORG_A, data: await samplePdf(), mediaType: "application/pdf" });
    const id = await addListed(w, p, { tier: "public", validFrom: new Date(w.now() + 3 * DAY).toISOString() }, f);
    const anyone = guest(w, "acme");
    const listed = async () => ((await anyone.req("GET", "")).body.evidence as { id: string }[]).map((e) => e.id);
    const preview = async () => (await w.app.request(`https://candor.sh/v1/evidence/${id}/content`, { headers: { authorization: `Bearer ${await w.personToken(ADA, "admin")}` } })).status;
    expect(await listed()).not.toContain(id);
    expect(await preview()).toBe(404);
    expect((await anyone.req("GET", `/e/${id}/bytes`)).status).toBe(404);
    w.clock.offsetMs = 4 * DAY;
    expect(await listed()).toContain(id);
    expect(await preview()).toBe(200);
    expect((await anyone.req("GET", `/e/${id}/bytes`)).status).toBe(200);
  });
});

describe("a drafting run respects what happened to the review meanwhile (findings: claim release, archive mid-run)", () => {
  const optIn = async (w: World) => expect((await w.call("PUT", "/v1/settings", await w.personToken(ADA, "admin"), { llmOptIn: true })).status).toBe(200);
  const committed = (org: string) =>
    createEvent({ source: "adm://companyos", type: COMPANY_OS_EVENT_TYPES.documentCommitted, subject: POLICY, orgid: org, actortype: "system", actorid: "companyos", data: { org, documentId: "pol_crypto", version: 2 } }) as EventEnvelope;

  async function approvedReview(w: World) {
    const admin = await w.personToken(ADA, "admin");
    const r = (await importReview(w)).res.body.review;
    for (const i of (await getReview(w, r.id)).items.filter((x) => x.applies)) {
      expect((await w.call("POST", `/v1/reviews/${r.id}/items/${i.id}/approve`, admin, { text: i.rowId === "enc" ? "Yes." : "Every 90 days.", citations: [POLICY] })).status).toBe(200);
    }
    expect((await getReview(w, r.id)).review.state).toBe("approved");
    return r;
  }

  it("a Company OS commit during the run leaves an approved review in review, not approved", async () => {
    let during: (() => Promise<void>) | null = null;
    const drafter: Drafter = {
      async draft(req) {
        await during?.();
        return { ok: true, drafts: req.questions.map((q) => ({ itemId: q.itemId, text: "Because.", citations: [POLICY] })), receipt: "rcp_0123456789" };
      },
    };
    const w = await world({ drafter });
    await w.subscribe(ORG_A);
    await optIn(w);
    const r = await approvedReview(w);
    during = async () => {
      expect((await w.deliver(committed(ORG_A))).status).toBeLessThan(300);
    };
    const d = await w.call("POST", `/v1/reviews/${r.id}/draft`, await w.personToken(ADA, "admin"), { useDrafter: true });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    const after = await getReview(w, r.id);
    expect(after.items.filter((i) => i.applies).some((i) => i.state === "needs_human")).toBe(true);
    expect(after.review.state).toBe("in_review");
  });

  it("an archive during the run: no item is rewritten, no card reopened, nothing charged", async () => {
    let during: (() => Promise<void>) | null = null;
    const drafter: Drafter = {
      async draft(req) {
        await during?.();
        return { ok: true, drafts: req.questions.map((q) => ({ itemId: q.itemId, text: q.answerType === "yes_no" ? "Yes." : "Quarterly.", citations: [POLICY] })), receipt: "rcp_0123456789" };
      },
    };
    const w = await world({ drafter });
    await optIn(w);
    const admin = await w.personToken(ADA, "admin");
    const r = (await importReview(w)).res.body.review;
    let proposedBefore = 0;
    during = async () => {
      expect((await w.call("POST", `/v1/reviews/${r.id}/archive`, admin)).status).toBe(200);
      proposedBefore = outbox(w).filter((e) => e.type.endsWith("review_item.proposed")).length;
    };
    const before = w.rows("SELECT item_id, state, draft, updated_at FROM review_items ORDER BY item_id");
    await w.call("POST", `/v1/reviews/${r.id}/draft`, admin, { useDrafter: true });
    expect(w.rows("SELECT item_id, state, draft, updated_at FROM review_items ORDER BY item_id")).toEqual(before);
    expect((await getReview(w, r.id)).review.state).toBe("archived");
    expect(outbox(w).filter((e) => e.type.endsWith("review_item.proposed"))).toHaveLength(proposedBefore);
    expect(w.rows("SELECT count(*) AS n FROM meter_outbox WHERE meter = ?", METERS.answerDraft)[0].n).toBe(0);
    expect([...w.wallet.holds.values()].every((h) => h.captured === 0)).toBe(true);
  });

  it("a draft a person replaced during the run is not charged", async () => {
    let during: (() => Promise<void>) | null = null;
    const drafter: Drafter = {
      async draft(req) {
        await during?.();
        return { ok: true, drafts: req.questions.map((q) => ({ itemId: q.itemId, text: q.answerType === "yes_no" ? "Yes." : "Quarterly.", citations: [POLICY] })), receipt: "rcp_0123456789" };
      },
    };
    const w = await world({ drafter });
    await optIn(w);
    const admin = await w.personToken(ADA, "admin");
    const r = (await importReview(w)).res.body.review;
    const items = (await getReview(w, r.id)).items;
    const enc = items.find((i) => i.rowId === "enc")!;
    during = async () => {
      w.clock.offsetMs += 1000;
      expect((await w.call("POST", `/v1/reviews/${r.id}/items/${enc.id}/approve`, admin, { text: "No.", citations: [POLICY] })).status).toBe(200);
      w.clock.offsetMs += 1000;
    };
    const d = await w.call("POST", `/v1/reviews/${r.id}/draft`, admin, { useDrafter: true });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    const asked = [...w.wallet.holds.values()][0]!;
    const row = w.rows("SELECT quantity FROM meter_outbox WHERE meter = ?", METERS.answerDraft)[0];
    expect(row.quantity).toBe(items.length - 1);
    expect(asked.captured).toBe(row.quantity * (asked.micros / items.length));
  });
});

describe("every published trust page is charged its day (finding: LIMIT 1000 without paging)", () => {
  it("reaches the workspaces past the first page", async () => {
    const { d1, raw } = testD1();
    const page = raw.prepare("INSERT INTO trust_pages (org_id, id, current_version, published_version, state, created_at) VALUES (?, ?, 1, 1, 'published', ?)");
    for (let i = 0; i < 5; i++) page.run(`org_page000${i}`, `tp_${i}`, "2026-12-01T00:00:00Z");
    const NOW = Date.parse("2026-12-19T12:00:00Z");
    expect(await recordTrustPageDays(d1, NOW, { batch: 2 })).toBe(5);
    expect(await recordTrustPageDays(d1, NOW, { batch: 2 })).toBe(0);
    expect(raw.prepare("SELECT count(*) AS n FROM meter_outbox").get()).toEqual({ n: 5 });
  });
});

describe("declared object URLs open (finding: /o/* not served)", () => {
  it("answers a member with where the record lives, in their workspace only", async () => {
    const w = await world();
    const r = (await importReview(w)).res.body.review;
    const item = (await getReview(w, r.id)).items[0]!;
    const admin = await w.personToken(ADA, "admin");
    const got = await w.call("GET", `/o/review/${r.id}`, admin);
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ object: { kind: "review", id: r.id, urn: r.urn }, href: `/v1/reviews/${r.id}` });
    expect((await w.call("GET", `/o/review_item/${item.id}`, admin)).body.href).toBe(`/v1/reviews/${r.id}`);
    expect((await w.call("GET", `/o/review/${r.id}`, await w.personToken(ADA, "admin", ORG_B))).status).toBe(404);
    expect((await w.call("GET", `/o/grant/${r.id}`, admin)).status).toBe(404);
    expect((await w.call("GET", `/o/evidence/${r.id}`, admin)).status).toBe(404);
    expect((await w.call("GET", `/o/review/${r.id}`, null)).status).toBe(401);
  });

  it("every kind the manifest declares has a route", async () => {
    const w = await world();
    const admin = await w.personToken(ADA, "admin");
    const { manifest } = await import("./harness.js");
    for (const o of (manifest as unknown as { objects: { kind: string; url: string }[] }).objects) {
      const path = new URL(o.url.replace("{id}", "x")).pathname;
      const res = await w.call("GET", path, admin);
      // An unknown id is not_found from the route itself, not a fall-through.
      expect(res.status, path).toBe(404);
      expect(res.body.message, path).toBe("no such record");
    }
  });
});
