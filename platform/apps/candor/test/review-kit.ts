import type { World } from "./harness.js";
import { ADA, ORG_A } from "./harness.js";

/** A small questionnaire: a yes/no, a free-text question and a conditional follow-up. */
export const CSV = [
  "id,section,question,type,when",
  "enc,Encryption,Is customer data encrypted at rest?,yes/no,",
  "rot,Encryption,Describe how encryption keys are rotated,text,",
  'why,Encryption,Why is data not encrypted?,text,"{""op"":""eq"",""path"":""answers.enc"",""value"":""no""}"',
].join("\n");

export const POLICY = "urn:admetos:companyos:document:pol_crypto";

/** Put a questionnaire in Candor's space in Drive and import it as an owner or admin; returns the review and its items. */
export async function importReview(w: World, opts: { csv?: string; org?: string; token?: string; recipientDomain?: string } = {}) {
  const org = opts.org ?? ORG_A;
  const f = w.drive.add({ org, data: opts.csv ?? CSV, mediaType: "text/csv" });
  const token = opts.token ?? (await w.personToken(ADA, "admin", org));
  const r = await w.call("POST", "/v1/reviews", token, { sourceDriveUrn: w.drive.urn(f), ...(opts.recipientDomain ? { recipientDomain: opts.recipientDomain } : {}) });
  return { res: r, file: f };
}

export async function getReview(w: World, id: string, org = ORG_A) {
  const r = await w.call("GET", `/v1/reviews/${id}`, await w.personToken(ADA, "admin", org));
  return r.body as { review: { id: string; urn: string; state: string; itemCount: number; recipientDomain: string | null }; items: { id: string; urn: string; rowId: string; state: string; draft: string | null; citations: string[]; reason: string | null; applies: boolean; draftedBy: string | null; answerId: string | null }[] };
}

export const outbox = (w: World, type?: string) =>
  w.rows(`SELECT type, envelope FROM outbox${type ? " WHERE type = ?" : ""} ORDER BY created_at, rowid`, ...(type ? [type] : [])).map((r) => ({ type: r.type as string, e: JSON.parse(r.envelope) }));
