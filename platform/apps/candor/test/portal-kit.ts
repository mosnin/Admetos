import { expect } from "vitest";
import { ADA, ORG_A, type World } from "./harness.js";
import type { FakeFile } from "./fake-drive.js";

/**
 * Helpers for the portal's tests: a workspace with a slug, an NDA, evidence
 * in each tier and a published trust page; and a guest, a browser with a
 * cookie jar that talks JSON to `/p/<slug>`.
 */
export const NDA_TEXT = "The reviewer keeps everything shown here confidential and uses it only to assess the company's security.";

export interface Portal {
  slug: string;
  org: string;
  nda: { id: string; file: FakeFile };
  approval: { id: string; file: FakeFile };
  pub: { id: string; file: FakeFile };
  publish(evidenceIds?: string[]): Promise<void>;
}

/** A PDF the fake Drive serves: small, valid enough for pdf-lib. */
export async function samplePdf(text = "SECRET-PAYLOAD-123"): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 300]);
  page.drawText(text, { x: 40, y: 150, size: 14, font: await doc.embedFont(StandardFonts.Helvetica) });
  return doc.save();
}

export async function setUpPortal(w: World, opts: { org?: string; slug?: string; settings?: Record<string, unknown>; nda?: boolean; download?: boolean } = {}): Promise<Portal> {
  const org = opts.org ?? ORG_A;
  const slug = opts.slug ?? "acme";
  const owner = await w.personToken(ADA, "owner", org);
  const s = await w.call("PUT", "/v1/settings", owner, { slug, ...(opts.nda === false ? {} : { nda: { text: NDA_TEXT } }), ...(opts.settings ?? {}) });
  expect(s.status, JSON.stringify(s.body)).toBe(200);
  const pdf = await samplePdf();
  const add = async (tier: string, title: string) => {
    const file = w.drive.add({ org, data: pdf, mediaType: "application/pdf" });
    const r = await w.call("POST", "/v1/evidence", owner, { driveUrn: w.drive.urn(file), title, tier, ...(opts.download ? { allowDownload: true } : {}) });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return { id: r.body.evidence.id as string, file };
  };
  const nda = await add("nda", "SOC 2 Type II report");
  const approval = await add("approval", "Penetration test letter");
  const pub = await add("public", "Security overview");
  const portal: Portal = {
    slug,
    org,
    nda,
    approval,
    pub,
    async publish(evidenceIds = [pub.id, nda.id, approval.id]) {
      const page = (await w.call("GET", "/v1/trust_page", owner)).body.trustPage;
      const cs = await w.call("POST", "/v1/trust_page/changesets", owner, { baseVersion: page?.currentVersion ?? 0, content: { company: "Acme Inc", sections: [{ id: "overview", title: "How we keep data safe", body: "Encryption everywhere.\n\nAudited yearly." }], evidence: evidenceIds } });
      expect(cs.status, JSON.stringify(cs.body)).toBe(201);
      const p = await w.call("POST", "/v1/trust_page/publish", owner, { changeset: cs.body.changeset.id });
      expect(p.status, JSON.stringify(p.body)).toBe(200);
    },
  };
  await portal.publish();
  return portal;
}

/** The last code emailed to `email`. */
export function lastCode(w: World, email: string): string | null {
  const mail = [...w.mailer.sent].reverse().find((m) => m.to === email && m.tag === "guest-code");
  return mail ? /code is ([0-9]{6})/.exec(mail.text)![1]! : null;
}

export function guest(w: World, slug: string, ip = "203.0.113.7") {
  let cookie = "";
  async function req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await w.app.request(`https://candor.sh/p/${slug}${path}`, {
      method,
      headers: { accept: "application/json", "cf-connecting-ip": ip, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = /Max-Age=0/.test(set) ? "" : set.split(";")[0]!;
    const type = res.headers.get("content-type") ?? "";
    const raw = new Uint8Array(await res.arrayBuffer());
    const text = new TextDecoder("latin1").decode(raw);
    return { status: res.status, headers: res.headers, body: type.includes("json") ? JSON.parse(text) : text, raw };
  }
  return {
    req,
    get cookie() {
      return cookie;
    },
    set cookie(v: string) {
      cookie = v;
    },
    /** Ask for `evidenceIds`, prove the code and accept the NDA. Answers the last step's response. */
    async reach(email: string, evidenceIds: string[], opts: { accept?: boolean } = {}) {
      const r1 = await req("POST", "/request", { email, evidenceIds });
      expect(r1.status, JSON.stringify(r1.body)).toBe(202);
      const code = lastCode(w, email);
      if (!code) return r1;
      const r2 = await req("POST", "/code", { email, code });
      if (r2.status !== 200 || opts.accept === false) return r2;
      return req("POST", "/nda", { accept: true, revision: r2.body.nda.revision });
    },
  };
}

export type Guest = ReturnType<typeof guest>;

/** The text of every page's content streams, decoded: where a stamp drawn with a standard font sits, as hex. */
export async function pageText(bytes: Uint8Array): Promise<string> {
  const { PDFDocument, PDFArray, PDFRawStream, decodePDFRawStream } = await import("pdf-lib");
  const doc = await PDFDocument.load(bytes);
  let out = "";
  for (const page of doc.getPages()) {
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents];
    for (const st of streams) if (st instanceof PDFRawStream) out += new TextDecoder("latin1").decode(decodePDFRawStream(st).decode());
  }
  return out;
}

/** The hex a standard font draws `s` as. */
export const hexOf = (s: string) => Array.from(new TextEncoder().encode(s), (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
