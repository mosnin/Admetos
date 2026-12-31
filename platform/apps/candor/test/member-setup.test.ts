import { describe, expect, it } from "vitest";
import { DRIVE_EVENT_TYPES, type EventEnvelope } from "@admetos/contracts";
import { createEvent } from "@admetos/sdk/events";
import { EVIDENCE_EVENT_TYPES, MAX_PAGE_UPLOAD_BYTES } from "../src/evidence.js";
import { browser, type Browser } from "./browser-kit.js";
import type { Person } from "./fake-accounts.js";
import { ADA, BOB, ORG_A, ORG_B, world, type World } from "./harness.js";
import { guest, NDA_TEXT, samplePdf } from "./portal-kit.js";

/**
 * Setting a workspace up from the member pages alone, with nothing but a browser signed in with Accounts (no
 * bearer token at Candor's audience, which no client hands a person): the portal address and the NDA text at
 * `/app/settings`, evidence uploaded, added, changed, confirmed after a new Drive version and withdrawn at
 * `/app/evidence`, its ids and URNs listed for the trust page and for citations. The ADR's solo account path
 * (upload a report, mark it nda, send the portal link) runs end to end here.
 */
const OWNER: Person = { sub: ADA, org: ORG_A, role: "owner", name: "Ada Lovelace" };
const MEMBER: Person = { sub: BOB, org: ORG_A, role: "member", name: "Bob Member" };

async function signedIn(w: World, person: Person = OWNER): Promise<Browser> {
  const b = browser(w);
  expect((await b.signIn(person)).status).toBe(303);
  return b;
}

function versioned(org: string, fileId: string, versionId: string): EventEnvelope {
  return createEvent({
    source: "adm://drive",
    type: DRIVE_EVENT_TYPES.fileVersioned,
    subject: `urn:admetos:drive:file:${fileId}`,
    orgid: org,
    actortype: "system",
    actorid: "drive",
    data: { org, fileId, space: "app", by: { type: "app", id: "candor" }, versionId, version: 2 },
  }) as EventEnvelope;
}

describe("the solo account path, in a browser", () => {
  it("sets the portal address and NDA, uploads a report as nda, lists it on the trust page, and the portal takes requests", async () => {
    const w = await world();
    const b = await signedIn(w);

    // Before anything: the overview says what is missing.
    const home = await b.get("/app");
    expect(home.text).toContain("Choose a portal address");
    expect(home.text).toContain("Set the NDA text");

    // Settings: the address and the NDA text, from the page.
    expect((await b.get("/app/settings")).status).toBe(200);
    const saved = await b.post("/app/settings", { slug: "acme", ndaText: NDA_TEXT, retentionDays: "365", domainAllow: "", domainDeny: "" });
    expect(saved.status).toBe(303);
    expect(saved.location).toBe("/app/settings?done=settings");
    expect(w.rows("SELECT slug, nda_revision FROM org_settings WHERE org_id = ?", ORG_A)).toEqual([{ slug: "acme", nda_revision: 1 }]);
    const settings = await b.get("/app/settings");
    expect(settings.text).toContain("https://candor.sh/p/acme");
    expect(settings.text).toContain("revision 1");
    // Saving the same text again is not a new revision.
    expect((await b.post("/app/settings", { slug: "acme", ndaText: NDA_TEXT, retentionDays: "365" })).status).toBe(303);
    expect(w.rows("SELECT nda_revision FROM org_settings WHERE org_id = ?", ORG_A)).toEqual([{ nda_revision: 1 }]);
    expect((await b.get("/app")).text).toContain("https://candor.sh/p/acme");

    // Evidence: upload a report and add it as nda in one form.
    await b.get("/app/evidence");
    const pdf = await samplePdf();
    const up = await b.upload("/app/evidence/upload", { title: "SOC 2 Type II report", tier: "nda", watermark: "on" }, { name: "soc2.pdf", type: "application/pdf", data: pdf });
    expect(up.status, up.text).toBe(303);
    const ev = w.rows("SELECT id, tier, status, drive_urn, watermark FROM evidence WHERE org_id = ?", ORG_A);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ tier: "nda", status: "active", watermark: 1 });
    const id = ev[0].id as string;
    expect(up.location).toBe(`/app/evidence/${id}?done=evidence_added`);
    const file = w.drive.files.get(String(ev[0].drive_urn).split(":").pop()!)!;
    expect(file).toMatchObject({ org: ORG_A, space: "candor", mediaType: "application/pdf" });
    expect([...file.data]).toEqual([...pdf]);
    expect(w.rows("SELECT type FROM outbox WHERE type = ?", EVIDENCE_EVENT_TYPES.added)).toHaveLength(1);

    // Its id and URN are on the list and on its page, for trust page content and citations.
    const list = await b.get("/app/evidence");
    expect(list.text).toContain(`<code>${id}</code>`);
    expect(list.text).toContain(`urn:admetos:candor:evidence:${id}`);
    const item = await b.get(`/app/evidence/${id}`);
    expect(item.status).toBe(200);
    expect(item.text).toContain(`urn:admetos:candor:evidence:${id}`);
    const content = await b.get(`/app/evidence/${id}/content`);
    expect(content.status).toBe(200);
    expect(content.headers.get("content-type")).toBe("application/pdf");
    expect(content.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");

    // The trust page lists the id to use, and publishing it puts the item on the portal.
    expect((await b.get("/app/trust-page")).text).toContain(`<code>${id}</code>`);
    const content1 = JSON.stringify({ company: "Acme Inc", sections: [{ id: "overview", title: "Security", body: "Audited yearly." }], evidence: [id] });
    expect((await b.post("/app/trust-page/changesets", { baseVersion: "0", content: content1 })).status).toBe(303);
    const cs = w.rows("SELECT id FROM changesets WHERE org_id = ? AND state = 'proposed'", ORG_A)[0].id as string;
    expect((await b.post("/app/trust-page/publish", { changeset: cs })).status).toBe(303);

    const g = guest(w, "acme");
    const portal = await g.req("GET", "", undefined, { accept: "text/html" });
    expect(portal.status).toBe(200);
    expect(portal.body).toContain("SOC 2 Type II report");
    // The portal is open for requests: a reviewer proves their address and accepts the NDA, and is let in.
    const reached = await g.reach("rev@customer.example", [id]);
    expect(reached.status, JSON.stringify(reached.body)).toBe(200);
  });

  it("an upload Drive has not scanned yet waits, and is added from the page once the scan is done", async () => {
    const w = await world();
    const b = await signedIn(w);
    await b.get("/app/evidence");
    w.drive.state.uploadScan = "pending";
    const up = await b.upload("/app/evidence/upload", { title: "Pen test letter", tier: "approval" }, { name: "pentest.pdf", type: "application/pdf", data: "%PDF-1.7 letter" });
    expect(up.status).toBe(202);
    expect(up.text).toContain("has not finished scanning");
    expect(w.rows("SELECT count(*) AS n FROM evidence")).toEqual([{ n: 0 }]);
    const urn = /name="driveUrn" value="([^"]+)"/.exec(up.text)![1]!;
    const file = w.drive.files.get(urn.split(":").pop()!)!;
    expect(file.scan).toBe("pending");
    // The form comes back filled in.
    expect(up.text).toContain('value="Pen test letter"');
    expect(up.text).toMatch(/<option value="approval" selected>/);

    file.scan = "clean";
    const add = await b.post("/app/evidence/add", { driveUrn: urn, title: "Pen test letter", tier: "approval", watermark: "on" });
    expect(add.status).toBe(303);
    expect(w.rows("SELECT title, tier, status FROM evidence")).toEqual([{ title: "Pen test letter", tier: "approval", status: "active" }]);
  });

  it("changes an item, confirms a new Drive version, and withdraws it", async () => {
    const w = await world();
    await w.subscribe(ORG_A);
    const b = await signedIn(w);
    await b.get("/app/evidence");
    const up = await b.upload("/app/evidence/upload", { title: "Report", tier: "nda", watermark: "on" }, { name: "r.pdf", type: "application/pdf", data: "v1" });
    expect(up.status).toBe(303);
    const { id, drive_urn } = w.rows("SELECT id, drive_urn FROM evidence")[0];
    const fileId = String(drive_urn).split(":").pop()!;

    await b.get(`/app/evidence/${id}`);
    const edit = await b.post(`/app/evidence/${id}/edit`, { title: "SOC 2 report", tier: "approval", validUntil: "2099-01-31", allowDownload: "on" });
    expect(edit.status).toBe(303);
    expect(w.rows("SELECT title, tier, valid_until, allow_download, watermark FROM evidence")).toEqual([{ title: "SOC 2 report", tier: "approval", valid_until: "2099-01-31T00:00:00.000Z", allow_download: 1, watermark: 0 }]);
    expect((await b.post(`/app/evidence/${id}/edit`, { title: "SOC 2 report", tier: "approval", validUntil: "not a date" })).status).toBe(400);

    // Drive reports a new version: the item waits for a person, and the page offers the confirmation.
    const f = w.drive.version(fileId, "v2");
    expect((await w.deliver(versioned(ORG_A, fileId, f.versionId))).status).toBe(200);
    expect(w.rows("SELECT status FROM evidence")).toEqual([{ status: "needs_confirmation" }]);
    expect((await b.get("/app")).text).toContain("1 evidence item</a> with a new version from Admetos Files to confirm");
    const waiting = await b.get(`/app/evidence/${id}`);
    expect(waiting.text).toContain("This file changed in Admetos Files.");
    expect(waiting.text).toContain("Confirm current version");
    expect(waiting.text).not.toMatch(/\bDrive\b/);
    expect((await b.get(`/app/evidence/${id}/content`)).status).toBe(404);
    expect((await b.post(`/app/evidence/${id}/confirm`)).status).toBe(303);
    expect(w.rows("SELECT status, drive_version_id FROM evidence")).toEqual([{ status: "active", drive_version_id: f.versionId }]);
    expect((await b.get(`/app/evidence/${id}/content`)).text).toBe("v2");

    expect((await b.post(`/app/evidence/${id}/withdraw`)).status).toBe(303);
    expect(w.rows("SELECT status, withdrawn_reason FROM evidence")).toEqual([{ status: "withdrawn", withdrawn_reason: "member" }]);
    expect((await b.get(`/app/evidence/${id}`)).text).not.toContain("/withdraw");
  });
});

describe("who may set up", () => {
  it("a member sees evidence and settings but cannot upload, add, change, confirm, withdraw or save settings", async () => {
    const w = await world();
    const owner = await signedIn(w);
    await owner.get("/app/evidence");
    await owner.upload("/app/evidence/upload", { title: "Report", tier: "nda" }, { name: "r.pdf", type: "application/pdf", data: "v1" });
    const id = w.rows("SELECT id FROM evidence")[0].id as string;

    const bob = await signedIn(w, MEMBER);
    const list = await bob.get("/app/evidence");
    expect(list.status).toBe(200);
    expect(list.text).toContain(id);
    expect(list.text).not.toContain('action="/app/evidence/upload"');
    expect((await bob.get(`/app/evidence/${id}`)).text).not.toContain(`/app/evidence/${id}/edit`);
    expect((await bob.get("/app/settings")).text).not.toContain('action="/app/settings"');

    const files = w.drive.files.size;
    expect((await bob.upload("/app/evidence/upload", { title: "Mine", tier: "public" }, { name: "x.pdf", type: "application/pdf", data: "x" })).status).toBe(403);
    expect(w.drive.files.size).toBe(files);
    expect((await bob.post("/app/evidence/add", { driveUrn: `urn:admetos:drive:file:${[...w.drive.files.keys()][0]}`, title: "Mine", tier: "public" })).status).toBe(403);
    expect((await bob.post(`/app/evidence/${id}/edit`, { title: "Mine", tier: "public" })).status).toBe(403);
    expect((await bob.post(`/app/evidence/${id}/confirm`)).status).toBe(403);
    expect((await bob.post(`/app/evidence/${id}/withdraw`)).status).toBe(403);
    expect((await bob.post("/app/settings", { slug: "bobs", ndaText: NDA_TEXT })).status).toBe(403);
    expect(w.rows("SELECT title, tier, status FROM evidence")).toEqual([{ title: "Report", tier: "nda", status: "active" }]);
    expect(w.rows("SELECT count(*) AS n FROM org_settings")).toEqual([{ n: 0 }]);
  });

  it("an upload needs the session's CSRF token and Candor's origin, and a form within the size limit", async () => {
    const w = await world();
    const b = await signedIn(w);
    await b.get("/app/evidence");
    const file = { name: "r.pdf", type: "application/pdf", data: "v1" };
    expect((await b.upload("/app/evidence/upload", { title: "R", tier: "nda", csrf: "f".repeat(64) }, file)).status).toBe(403);
    expect((await b.upload("/app/evidence/upload", { title: "R", tier: "nda" }, file, { origin: "https://evil.example" })).status).toBe(403);
    const big = await b.upload("/app/evidence/upload", { title: "R", tier: "nda" }, { ...file, data: new Uint8Array(MAX_PAGE_UPLOAD_BYTES + 128 * 1024) });
    expect(big.status).toBe(400);
    expect(w.drive.files.size).toBe(0);
    expect(w.rows("SELECT count(*) AS n FROM evidence")).toEqual([{ n: 0 }]);
  });

  it("shows only the signed-in workspace's evidence", async () => {
    const w = await world();
    const a = await signedIn(w);
    await a.get("/app/evidence");
    await a.upload("/app/evidence/upload", { title: "Acme report", tier: "nda" }, { name: "r.pdf", type: "application/pdf", data: "v1" });
    const id = w.rows("SELECT id FROM evidence")[0].id as string;
    const other = await signedIn(w, { sub: "usr_globex01", org: ORG_B, role: "owner" });
    expect((await other.get("/app/evidence")).text).not.toContain(id);
    expect((await other.get(`/app/evidence/${id}`)).status).toBe(404);
    expect((await other.get(`/app/evidence/${id}/content`)).status).toBe(404);
    expect((await other.post(`/app/evidence/${id}/withdraw`)).status).toBe(404);
    expect(w.rows("SELECT status FROM evidence")).toEqual([{ status: "active" }]);
  });

  it("a taken portal address is refused with the reason, and an address cannot be removed", async () => {
    const w = await world();
    const a = await signedIn(w);
    await a.get("/app/settings");
    expect((await a.post("/app/settings", { slug: "acme" })).status).toBe(303);
    const other = await signedIn(w, { sub: "usr_globex01", org: ORG_B, role: "owner" });
    await other.get("/app/settings");
    const taken = await other.post("/app/settings", { slug: "acme" });
    expect(taken.status).toBe(409);
    expect(taken.text).toContain("that portal address is taken");
    expect((await a.post("/app/settings", { slug: "" })).status).toBe(400);
    expect(w.rows("SELECT org_id, slug FROM org_settings")).toEqual([{ org_id: ORG_A, slug: "acme" }]);
  });
});

describe("Admetos Files handoff",()=>{
 it("opens a copy from Files only in its sending account and does not publish on GET",async()=>{
   const w=await world(),b=await signedIn(w),member=await signedIn(w,MEMBER);
   const receipt="fcr_"+"a".repeat(24);
   const copy=w.drive.add({org:ORG_A});
   const path="/app/evidence/copied?admetosCopy="+receipt;
   const resolved:string[]=[];
   w.drive.port.receivedCopy=async (workspace,person,input)=>{
     resolved.push(input);
     expect(workspace).toBe(ORG_A);
     expect(person).toBe(ADA);
     return w.drive.port.file(workspace,copy.id);
   };
   expect((await member.get(path)).status).toBe(403);
   expect((await b.get(path+"&person=BOB")).status).toBe(409);
   expect((await b.get(path+"x")).status).toBe(409);
   expect(resolved).toEqual([]);
   const ready=await b.get(path);
   expect(ready.status).toBe(200);
   expect(resolved).toEqual([receipt]);
   expect(ready.text).toContain("Review the title");
   expect(ready.text).toContain(w.drive.urn(copy));
   expect(ready.text).not.toContain(receipt);
   expect(w.rows("SELECT id FROM evidence")).toHaveLength(0);
   const form={title:"Meeting overview",tier:"nda",driveUrn:w.drive.urn(copy),selectedVersion:copy.versionId};
   w.drive.version(copy.id,"changed");
   expect((await b.post("/app/evidence/add",form)).status).toBe(409);
   expect(w.rows("SELECT id FROM evidence")).toHaveLength(0);
   copy.trashed=true;
   expect((await b.get(path)).status).toBe(409);
 });

 it("takes a session-bound, single-use return, then asks the owner to review the copy before publishing",async()=>{
  const w=await world(),b=await signedIn(w);
  const page=await b.get("/app/evidence");
  expect(page.text).toContain("Choose from Files");
  expect(page.text).not.toMatch(/<script/i);
  expect((await b.post("/app/evidence/choose",{csrf:"bad"})).status).toBe(403);
  const start=await b.post("/app/evidence/choose");
  expect(start.status).toBe(303);
  const url=new URL(start.location!);
  expect(url.origin).toBe("https://app.admetos.org");
  expect(Object.fromEntries(url.searchParams)).toMatchObject({origin:"https://candor.sh",pick:"copy",app:"candor",workspace:ORG_A,handoff:"candor-evidence"});
  const file=w.drive.add({org:ORG_A});
  const target="/app/evidence/from-files?"+new URLSearchParams({state:url.searchParams.get("request")!,id:file.id,version:file.versionId});
  expect((await b.get(target+"x")).status).toBe(409);
  expect((await b.get(target)).status).toBe(403);
  const next=await b.post("/app/evidence/choose");
  const state=new URL(next.location!).searchParams.get("request")!;
  const response="/app/evidence/from-files?"+new URLSearchParams({state,id:file.id,version:file.versionId});
  expect((await (await signedIn(w)).get(response)).status).toBe(403);
  const result=await b.get(response);
  expect(result.status).toBe(200);
  expect(result.text).toContain(w.drive.urn(file));
  expect(result.text).toContain("Review the title");
  expect(result.text).not.toContain("<script");
  expect((await b.get(response)).status).toBe(403);
  expect(w.rows("SELECT id FROM evidence")).toHaveLength(0);
  const body={title:"Copy of security review",tier:"nda",driveUrn:w.drive.urn(file),selectedVersion:file.versionId};
  expect((await b.post("/app/evidence/add",body)).status).toBe(303);
  expect(w.rows("SELECT drive_version_id FROM evidence")).toMatchObject([{drive_version_id:file.versionId}]);
 });
 it("declines members, unavailable originals, other app spaces and changed copies",async()=>{
  const w=await world(),b=await signedIn(w),member=await signedIn(w,MEMBER);
  await member.get("/app/evidence");
  expect((await member.post("/app/evidence/choose")).status).toBe(403);
  await b.get("/app/evidence");
  for(const file of [w.drive.add({org:ORG_B}),w.drive.add({org:ORG_A,scan:"pending"}),w.drive.add({org:ORG_A,space:"other-app"})]){
   const start=await b.post("/app/evidence/choose");
   const state=new URL(start.location!).searchParams.get("request")!;
   expect((await b.get("/app/evidence/from-files?"+new URLSearchParams({state,id:file.id,version:file.versionId}))).status).toBe(409);
  }
  const file=w.drive.add({org:ORG_A});
  const current=file.versionId;
  w.drive.version(file.id,"changed");
  expect((await b.post("/app/evidence/add",{driveUrn:w.drive.urn(file),selectedVersion:current,title:"Changed",tier:"nda"})).status).toBe(409);
  expect(w.rows("SELECT id FROM evidence")).toHaveLength(0);
 });
});
