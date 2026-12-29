// Files storage scope only. Neither a location hint nor a database UUID
// proves a jurisdiction. Never infer processing coverage from storage.
import { readFileSync } from "node:fs";

function requireFact(value, message) {
  if (!value) throw new Error(message);
}
const validDate = (value) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value;
const readJson = (text, label) => {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Expected JSON from " + label);
  }
};
export const coverage = [
  ["Originals and derivatives", "R2", "Revisions, multipart uploads, retained objects, text, previews, thumbnails, OCR and playback media"],
  ["Metadata and search", "D1", "Ownership, grants, labels, audit, indexes, transfer state, retention and recovery records"],
  [
    "Live editing and counters",
    "Durable Objects",
    "Files text rooms and rate limits in the selected namespace. Provider diagnostic identifiers can leave it.",
  ],
  [
    "Backups and export",
    "Provider and operator",
    "D1 recovery, exported snapshots, copies, preservation releases and disaster recovery require review",
  ],
  [
    "Request processing",
    "Workers and Web",
    "Traffic, edge request processing, cookie sessions, sharing routes, downloads and service bindings require independent coverage",
  ],
  [
    "Private processors",
    "Inspection and conversion",
    "Scanner, OCR, office and media conversion, object recognition, speech, temporary storage, Images, vector and model services",
  ],
  ["Shared services", "Admetos", "Accounts, collaboration, comments, Work, Inbox, audit, billing, push and connected products"],
  ["Logs", "Provider and operator", "Tracing, analytics, billing IDs, observability, logs, incident evidence and support access"],
  [
    "Other copies",
    "Endpoints and recipients",
    "Devices, drafts, downloads, local sync, offline data, exports, links and recipient-controlled copies",
  ],
];
export function locationReview({ preview, store, env, stage, now = new Date(), load = (path) => readFileSync(path, "utf8") }) {
  const prefix = preview ? "FILES_PREVIEW_" : "FILES_";
  const jurisdiction = env[prefix + "STORAGE_JURISDICTION"];
  const path = env[prefix + "LOCATION_REVIEW"];
  if (!jurisdiction && !path) return;
  requireFact(jurisdiction === "eu", "Only an explicitly reviewed EU Files storage scope is supported.");
  requireFact(path, prefix + "LOCATION_REVIEW must point at the storage review record.");
  requireFact(/^[a-f0-9]{32}$/i.test(env.CLOUDFLARE_ACCOUNT_ID ?? ""), "Set CLOUDFLARE_ACCOUNT_ID for this jurisdiction.");
  let raw;
  try {
    raw = load(path);
  } catch {
    throw Error("Cannot read the Files location review record.");
  }
  const r = readJson(raw, "the Files location review record");
  requireFact(
    r && r.stage === stage && r.accountId === env.CLOUDFLARE_ACCOUNT_ID && r.bucket === store && r.jurisdiction === jurisdiction,
    "The location review does not match the selected environment, account and bucket.",
  );
  requireFact(
    typeof r.contractRef === "string" && r.contractRef.trim().length > 0 && r.coverage === "files-core-storage" && r.reviewed === true,
    "Supply the approved contract reference for Files core storage.",
  );
  const today = now.toISOString().slice(0, 10);
  requireFact(
    validDate(r.validThrough) && r.validThrough >= today,
    "The storage review must include a current validThrough date in YYYY-MM-DD.",
  );
  requireFact(
    typeof r.databaseId === "string" && typeof r.bucketCreated === "string" && Number.isFinite(Date.parse(r.bucketCreated)),
    "Bind the storage review to the database ID and R2 creation time.",
  );
  return { jurisdiction, validThrough: r.validThrough, databaseId: r.databaseId, bucketCreated: r.bucketCreated };
}
export function verifyLocation({ review, store, filesId, inventory, wrangler }) {
  requireFact(inventory && review.databaseId === filesId, "Location verification requires --discover and the reviewed database ID.");
  const db = inventory.find((row) => row.uuid === filesId && row.name === store);
  requireFact(db, "The reviewed Files database is missing.");
  const info = db.jurisdiction === undefined ? readJson(wrangler(["d1", "info", filesId, "--json"]), "D1 info") : db;
  requireFact(
    info.uuid === filesId && info.name === store && info.jurisdiction === review.jurisdiction,
    "Cloudflare did not confirm the reviewed D1 jurisdiction. Location hints do not qualify.",
  );
  // Wrangler sets the cf-r2-jurisdiction header. R2 limits this lookup to
  // the requested jurisdiction. Its 'location' field alone is insufficient.
  const object = readJson(wrangler(["r2", "bucket", "info", store, "--jurisdiction", review.jurisdiction, "--json"]), "R2 bucket info");
  requireFact(
    object.name === store &&
      Date.parse(object.created) === Date.parse(review.bucketCreated) &&
      (object.jurisdiction === undefined || object.jurisdiction === review.jurisdiction),
    "The reviewed R2 bucket was not found in the selected jurisdiction or its creation time changed.",
  );
}

export function withLocation(template, store, preview, review) {
  if (!review) return template;
  const insert = (before, after) => {
    requireFact(
      template.indexOf(before) >= 0 && template.indexOf(before) === template.lastIndexOf(before),
      "Unexpected location binding in Wrangler template",
    );
    template = template.replace(before, after);
  };
  for (const key of ["database_name", "bucket_name"]) {
    const match = key + " = " + JSON.stringify(store);
    insert(match, match + (preview ? ", " : "\n") + "jurisdiction = " + JSON.stringify(review.jurisdiction));
  }
  const prefix = preview ? "vars = { " : "[vars]\n";
  const separator = preview ? ", " : "\n";
  insert(
    prefix,
    prefix +
      "FILES_STORAGE_JURISDICTION = " +
      JSON.stringify(review.jurisdiction) +
      separator +
      "FILES_LOCATION_VALID_THROUGH = " +
      JSON.stringify(review.validThrough) +
      separator,
  );
  return template;
}
export function checkLocation(conf, db, bucket, review) {
  requireFact(
    conf.vars.FILES_STORAGE_JURISDICTION === review?.jurisdiction &&
      conf.vars.FILES_LOCATION_VALID_THROUGH === review?.validThrough &&
      db.jurisdiction === review?.jurisdiction &&
      bucket.jurisdiction === review?.jurisdiction,
    "The prepared R2, D1 and Durable Object locations must all match the verified scope.",
  );
  if (review)
    for (const binding of ["LIVE_TEXT", "RATE_LIMITER"]) {
      requireFact(
        conf.durable_objects.bindings.some((b) => b.name === binding),
        "Expected a Files " + binding + " binding.",
      );
    }
}
