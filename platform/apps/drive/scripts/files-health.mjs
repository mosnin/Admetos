// Read-only audit. This module never accepts SQL, object names, origins or
// user identifiers from a caller. No responses, tokens or account ids printed.
import { readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { locationReview } from "./files-location.mjs";

const releases = readdirSync(new URL("../migrations/", import.meta.url))
  .filter((n) => n.endsWith(".sql"))
  .sort();
const migrations = "SELECT name FROM d1_migrations ORDER BY id";
const balance = `WITH
  sizes AS (SELECT org_id,object_key,max(bytes) bytes,sum(counted) owners,min(bytes) low,count(DISTINCT sha256) digests
    FROM file_version GROUP BY org_id,object_key),
  stored AS (SELECT org_id,sum(bytes) bytes FROM sizes GROUP BY org_id),
  uploads AS (SELECT org_id,sum(bytes) bytes FROM upload WHERE status IN ('open','completing') GROUP BY org_id),
  drafts AS (SELECT org_id,sum(bytes) bytes FROM files_draft GROUP BY org_id),
  areas AS (SELECT org_id,sum(attributed) stored,sum(reserved) reserved FROM files_space_usage GROUP BY org_id),
  accounts AS (SELECT u.org_id,u.used_bytes,u.reserved_bytes,u.quota_bytes,
      coalesce(s.bytes,0) actual,coalesce(x.bytes,0) pending,coalesce(d.bytes,0) drafts,
      coalesce(a.stored,0) attributed,coalesce(a.reserved,0) library_reserved
    FROM org_usage u LEFT JOIN stored s USING(org_id) LEFT JOIN uploads x USING(org_id)
    LEFT JOIN drafts d USING(org_id) LEFT JOIN areas a USING(org_id) WHERE u.deleting=0)
 SELECT
  (SELECT count(*) FROM accounts) accounts,
  (SELECT count(*) FROM sizes) unique_objects,
  (SELECT count(*) FROM sizes WHERE owners<>1 OR low<>bytes OR digests>1) object_conflicts,
  (SELECT count(*) FROM accounts WHERE used_bytes<>actual OR attributed<>actual) usage_mismatches,
  (SELECT count(*) FROM accounts WHERE reserved_bytes<>pending+drafts OR library_reserved<>pending) reservation_mismatches,
  (SELECT count(*) FROM accounts WHERE reserved_bytes>0 AND used_bytes+reserved_bytes>quota_bytes) quota_conflicts,
  (SELECT count(*) FROM file f WHERE NOT EXISTS(SELECT 1 FROM file_version v WHERE v.id=f.version_id AND v.file_id=f.id AND v.org_id=f.org_id AND v.bytes=f.bytes AND v.sha256=f.sha256)) broken_versions,
  (SELECT count(*) FROM sizes s WHERE NOT EXISTS(SELECT 1 FROM org_usage u WHERE u.org_id=s.org_id)) missing_accounts,
  (SELECT count(*) FROM accounts a JOIN storage_day d ON d.org_id=a.org_id AND d.day=date('now') WHERE d.peak_bytes<a.used_bytes) understated_peaks,
  (SELECT count(*) FROM storage_day WHERE day>=date('now') AND billed IS NOT NULL) premature_bills,
  (SELECT count(*) FROM storage_day WHERE (statement_version=1 AND billed='charged' AND (ledger_id IS NULL OR micros IS NULL OR micros<=0))
   OR (ledger_id IS NOT NULL AND billed IS NOT 'charged') OR (refusal IS NOT NULL AND billed IS NOT 'refused')) receipt_conflicts,
  (SELECT count(*) FROM upload WHERE status IN ('open','completing') AND expires_at<(unixepoch()-1800)*1000) expired_transfers,
  (SELECT count(*) FROM upload WHERE status='completing' AND scan_wait=1) inspection_holds,
  (SELECT count(*) FROM upload WHERE status='completing' AND scan_wait<>1
   AND (completing_at IS NULL OR completing_at<(unixepoch()-1800)*1000)) stalled_completions,
  (SELECT count(*) FROM files_draft WHERE expires_at<(unixepoch()-1800)*1000) expired_drafts,
  (SELECT count(*) FROM storage_day WHERE billed IS NULL AND day<date('now','-1 day')) delayed_charges,
  (SELECT count(*) FROM outbox WHERE sent_at IS NULL AND created_at<(unixepoch()-1800)*1000) delayed_events,
  (SELECT count(*) FROM file_cleanup) cleanup_queue,
  (SELECT count(*) FROM file_cleanup WHERE attempts>0) cleanup_retries,
  (SELECT count(*) FROM file_cleanup WHERE kind='object' AND retry_at>0 AND attempts=0) deferred_put_checks,
  (SELECT count(*) FROM files_multipart_cleanup WHERE phase='starting') multipart_starts,
  (SELECT count(*) FROM files_multipart_cleanup WHERE phase='release') multipart_queue,
  (SELECT count(*) FROM files_multipart_cleanup WHERE attempts>0) multipart_retries,
  (SELECT count(*) FROM file_cleanup
   WHERE attempts>=5 OR coalesce(nullif(retry_at,0),queued_at)<(unixepoch()-1800)*1000) stalled_cleanup,
  (SELECT count(*) FROM files_multipart_cleanup
   WHERE attempts>=5 OR coalesce(nullif(retry_at,0),queued_at)<(unixepoch()-1800)*1000) stalled_multipart`;
// A queue snapshot can include a normal start, an active claim or work
// waiting for its next backoff window. Only delayed or persistent work fails
// the release check. Restrict output to the expected numeric aggregates.
const activity = new Set([
  "accounts",
  "unique_objects",
  "inspection_holds",
  "cleanup_queue",
  "cleanup_retries",
  "deferred_put_checks",
  "multipart_starts",
  "multipart_queue",
  "multipart_retries",
]);
const assert = (ok, what) => {
  if (!ok) throw new Error(what);
};
export async function reconcile(query) {
  const applied = await query(migrations);
  assert(
    applied.length === releases.length && releases.every((name, i) => applied[i]?.name === name),
    "Review the deployed D1 migration sequence against this checkout.",
  );
  const [row] = await query(balance);
  const counts = {};
  const issues = [];
  for (const key of [
    ...activity,
    "object_conflicts",
    "usage_mismatches",
    "reservation_mismatches",
    "quota_conflicts",
    "broken_versions",
    "missing_accounts",
    "understated_peaks",
    "premature_bills",
    "receipt_conflicts",
    "expired_transfers",
    "stalled_completions",
    "expired_drafts",
    "delayed_charges",
    "delayed_events",
    "stalled_cleanup",
    "stalled_multipart",
  ]) {
    assert(Number.isSafeInteger(row?.[key]) && row[key] >= 0, "Invalid aggregate D1 results.");
    counts[key] = row[key];
    if (counts[key] > 0 && !activity.has(key)) issues.push(key);
  }
  return { migrations: applied.length, counts, issues };
}

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const safeService = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,62}$/;
const one = (settings, name, type) => {
  const rows = settings?.bindings?.filter((b) => b.name === name);
  assert(rows?.length === 1 && rows[0].type === type, "Verify deployed " + name + " binding (" + type + ").");
  return rows[0];
};
function service(settings, name, worker, entrypoint) {
  const row = one(settings, name, "service");
  assert(
    row.service === worker && (!entrypoint || row.entrypoint === entrypoint) && !row.cross_account_grant,
    "Check target and entry point of " + name + ".",
  );
}
function databaseBinding(settings, uuid) {
  const row = one(settings, "DB", "d1");
  assert((row.id ?? row.database_id) === uuid, "Binding DB does not target the selected D1 id.");
}
function plain(settings, key, value) {
  assert(one(settings, key, "plain_text").text === value, "Check the deployed value of " + key + ".");
}
const secret = (config, name) => {
  const row = config?.bindings?.find((b) => b.name === name);
  assert(["secret_text", "secrets_store_secret"].includes(row?.type), "Verify the deployed " + name + " secret.");
};
const enabled = (config, key) => config?.bindings?.some((b) => b.name === key && b.type === "plain_text" && b.text === "1");

// Only compare prefixes. Neither rule identifiers nor organization and
// object names should appear in a release report. A rule aimed at a
// single workspace matters as much as one covering the entire bucket.
export function bucketPolicyIssues(lifecycle, locks) {
  const prefixes = ["o/", "p/", "renders/", "drafts/"];
  const issues = new Set();
  const overlaps = (prefix, roots) => {
    assert(prefix == null || typeof prefix === "string", "Verify the R2 policy prefixes.");
    return !prefix || roots.some((root) => root.startsWith(prefix) || prefix.startsWith(root));
  };
  const active = (data) => {
    assert(Array.isArray(data?.rules) && data.rules.every((r) => typeof r?.enabled === "boolean"), "Verify the R2 rules.");
    return data.rules.filter((r) => r.enabled);
  };
  let coversOriginals = false;
  for (const rule of active(lifecycle)) {
    const prefix = rule.conditions?.prefix;
    if (rule.deleteObjectsTransition != null && overlaps(prefix, prefixes)) issues.add("r2_expires_files");
    if (rule.abortMultipartUploadsTransition != null && overlaps(prefix, ["o/"])) {
      if (!prefix || "o/".startsWith(prefix)) coversOriginals = true;
      const when = rule.abortMultipartUploadsTransition.condition;
      // The R2 account API uses seconds. Keep the entire 24-hour
      // DRIVE_UPLOAD_TTL_SECONDS window available for transfer recovery.
      if (when?.type !== "Age" || !Number.isSafeInteger(when.maxAge) || when.maxAge < 24 * 3600) issues.add("r2_short_upload_window");
    }
  }
  // A Worker may stop after R2 allocates a handle but before the first
  // D1 write. Only an R2 abort rule can cover this narrow failure window.
  if (!coversOriginals) issues.add("r2_no_multipart_expiry");
  for (const rule of active(locks)) {
    if (overlaps(rule.prefix, prefixes)) issues.add("r2_cleanup_lock");
  }
  return [...issues].sort();
}

export async function verifyTarget({ stage, deep = false, env = process.env, transport = fetch }) {
  assert(stage === "preview" || stage === "production", "Select --preview or --production.");
  assert(env.NODE_TLS_REJECT_UNAUTHORIZED !== "0", "Enable TLS verification.");
  const prod = stage === "production",
    suffix = prod ? "" : "-preview",
    store = "admetos-drive" + suffix;
  const id = prod ? env.FILES_D1_ID : env.FILES_PREVIEW_D1_ID;
  const account = env.CLOUDFLARE_ACCOUNT_ID;
  const prefixKey = prod ? "FILES_" : "FILES_PREVIEW_";
  const review = locationReview({ preview: !prod, store, env, stage });
  const jur = review?.jurisdiction;
  assert(/^[0-9a-f]{32}$/i.test(account ?? ""), "Select CLOUDFLARE_ACCOUNT_ID.");
  assert(uuid.test(id ?? ""), "Select a Files D1 database for this environment.");
  assert(
    !env.FILES_D1_ID || !env.FILES_PREVIEW_D1_ID || env.FILES_D1_ID.toLowerCase() !== env.FILES_PREVIEW_D1_ID.toLowerCase(),
    "Separate preview from production.",
  );
  if (prod) {
    assert(
      uuid.test(env.ACCOUNTS_D1_ID ?? "") && env.ACCOUNTS_D1_ID.toLowerCase() !== id.toLowerCase(),
      "Choose a separate Accounts D1 database.",
    );
    assert(safeService.test(env.FILES_SCANNER_SERVICE ?? ""), "Identify the private scanner service.");
    assert(!!env.FILES_WEB_CLIENT_ID && env.FILES_WEB_CLIENT_ID !== "REPLACE_WITH_CLIENT_ID", "Select FILES_WEB_CLIENT_ID.");
  }
  assert(!!env.CLOUDFLARE_API_TOKEN, "Supply a scoped CLOUDFLARE_API_TOKEN through a secure operator environment.");
  const prefix = "https://api.cloudflare.com/client/v4/accounts/" + account;
  async function api(path, label, sql) {
    // All paths are selected here. The optional POST is a fixed SELECT.
    let response;
    try {
      response = await transport(prefix + path, {
        method: sql ? "POST" : "GET",
        headers: {
          authorization: "Bearer " + env.CLOUDFLARE_API_TOKEN,
          accept: "application/json",
          ...(sql ? { "content-type": "application/json" } : {}),
          ...(jur && path.startsWith("/r2/") ? { "cf-r2-jurisdiction": jur } : {}),
        },
        ...(sql ? { body: JSON.stringify({ sql }) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(60000),
      });
    } catch {
      throw new Error("Cannot read " + label + ". Check access to the Cloudflare API.");
    }
    assert(response.ok, "Cannot read " + label + " (HTTP " + response.status + ").");
    const data = await response.json().catch(() => null);
    assert(data?.success === true && data?.result, "No verified " + label + " result.");
    return data.result;
  }
  const settings = (name) => api("/workers/scripts/" + name + "/settings", "Worker configuration");
  const drive = await settings(store);
  databaseBinding(drive, id);
  const bucket = one(drive, "FILES", "r2_bucket");
  assert(bucket.bucket_name === store && (bucket.jurisdiction || "default") === (jur || "default"), "Review R2 binding and jurisdiction.");
  assert(!drive.bindings.some((b) => b.name === "DRIVE_ALLOW_MEMORY"), "Remove the local memory storage switch.");
  service(drive, "FILES_ACCOUNTS", "admetos-accounts" + suffix, "FilesAuthority");
  for (const [key, cls] of [
    ["RATE_LIMITER", "RateLimitCounter"],
    ["LIVE_TEXT", "FilesTextRoom"],
  ]) {
    assert(one(drive, key, "durable_object_namespace").class_name === cls, "Check " + key + " class.");
  }
  secret(drive, "DRIVE_URL_SECRET");
  const visitorMail = env[prefixKey + "VISITOR_MAIL_SERVICE"];
  if (visitorMail || drive.bindings.some(b => b.name.startsWith("FILES_VISITOR_"))) {
    assert(!jur, "Keep guest mail off on jurisdiction-specific targets.");
    secret(drive, "FILES_VISITOR_SECRET");
    const mail = drive.bindings.some(b => b.name === "FILES_VISITOR_MAIL");
    if (mail || visitorMail) {
      assert(visitorMail, "Supply the expected visitor mail service.");
      service(drive, "FILES_VISITOR_MAIL", visitorMail);
      assert(!drive.bindings.some(b=>b.name==="FILES_VISITOR_POSTMARK_TOKEN"), "Use a single visitor mail provider.");
    } else {
      secret(drive, "FILES_VISITOR_POSTMARK_TOKEN");
      secret(drive, "FILES_VISITOR_FROM");
    }
  }
  const cron = await api("/workers/scripts/" + store + "/schedules", "Files schedule");
  assert(
    cron.schedules?.some((item) => item.cron === "*/5 * * * *"),
    "Check the five-minute cleanup and billing schedule.",
  );
  if (review) {
    assert(review.databaseId === id, "Review must be for this D1 database.");
    plain(drive, "FILES_STORAGE_JURISDICTION", review.jurisdiction);
    plain(drive, "FILES_LOCATION_VALID_THROUGH", review.validThrough);
  }
  if (prod) {
    for (const name of ["DRIVE_CLIENT_ID", "DRIVE_CLIENT_SECRET", "EVENTS_URL", "BILLING_URL"]) secret(drive, name);
    assert(enabled(drive, "FILES_REQUIRE_SCANNER"), "Require full-object scanning before release.");
    const web = await settings("admetos-web"),
      accounts = await settings("admetos-accounts");
    for (const client of [web, accounts]) service(client, "DRIVE", store, "DriveStore");
    databaseBinding(accounts, env.ACCOUNTS_D1_ID);
    service(web, "FILES_IDENTITY", "admetos-accounts", "FilesIdentity");
    service(web, "COLLAB", "admetos-collab", "CollabService");
    plain(web, "CLIENT_ID", env.FILES_WEB_CLIENT_ID);
    plain(web, "APP_ORIGIN", "https://admetos.si");
    plain(web, "DASHBOARD_BASE", "/dashboard");
    for (const worker of [web, accounts, drive]) plain(worker, "ISSUER", "https://admetos.si");
    secret(web, "CLIENT_SECRET");
    secret(web, "SESSION_KEY");
    if (env.FILES_VERIFY_PUSH === "1" || web.bindings.some((b) => b.name.startsWith("FILES_PUSH_"))) {
      for (const part of ["PUBLIC_KEY", "PRIVATE_KEY", "SUBJECT"]) secret(web, "FILES_PUSH_" + part);
    }
  }
  for (const key of ["SCANNER", "OCR", "RENDERER", "SPEECH", "VISION"]) {
    const configured = env[prefixKey + key + "_SERVICE"];
    const binding = "FILES_" + key;
    if (!configured && !drive.bindings.some((b) => b.name === binding)) continue;
    assert(safeService.test(configured ?? ""), "Identify the expected private " + binding + " service.");
    const other = (prod ? "FILES_PREVIEW_" : "FILES_") + key + "_SERVICE";
    assert(env[other] !== configured, "Separate preview and production for " + binding + ".");
    assert(!["admetos-drive", "admetos-drive-preview"].includes(configured), "Check the " + binding + " target.");
    service(drive, binding, configured);
    if (key === "SCANNER") plain(drive, "FILES_SCAN_LIMIT_MIB", env[prefixKey + "SCAN_LIMIT_MIB"] || "512");
  }
  const info = await api("/d1/database/" + id, "database identity");
  assert(info.uuid === id && info.name === store, "Check D1 database identity.");
  if (jur) assert(info.jurisdiction === jur, "Check D1 storage jurisdiction.");
  const bucketPath = "/r2/buckets/" + store;
  const target = await api(bucketPath, "R2 bucket identity");
  assert(target.name === store && (!target.jurisdiction || target.jurisdiction === (jur || "default")), "Check R2 bucket identity.");
  if (review)
    assert(Date.parse(target.creation_date ?? target.creationDate) === Date.parse(review.bucketCreated), "Review the R2 creation time.");
  const managed = await api(bucketPath + "/domains/managed", "R2 public access");
  const custom = await api(bucketPath + "/domains/custom", "R2 domain list");
  assert(
    managed.enabled === false && Array.isArray(custom.domains) && custom.domains.length === 0,
    "Require r2.dev disabled and no custom bucket domains.",
  );
  const policyIssues = bucketPolicyIssues(
    await api(bucketPath + "/lifecycle", "R2 lifecycle rules"),
    await api(bucketPath + "/lock", "R2 bucket locks"),
  );
  const query = async (sql) => {
    assert(sql === migrations || sql === balance, "Unsupported health query.");
    const result = await api("/d1/database/" + id + "/query", "Files database checks", sql);
    assert(result.length === 1 && result[0]?.success === true && Array.isArray(result[0].results), "Cannot verify database checks.");
    return result[0].results;
  };
  if (deep) {
    const result = await reconcile(query);
    return { ...result, issues: [...result.issues, ...policyIssues], policyIssues };
  }
  const applied = await query(migrations);
  assert(
    applied.length === releases.length && releases.every((name, i) => applied[i]?.name === name),
    "Review the deployed D1 migration sequence against this checkout.",
  );
  return { migrations: applied.length, issues: policyIssues, policyIssues };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2).filter((a) => a !== "--");
    assert(
      args.every((a) => ["--production", "--preview", "--reconcile"].includes(a)) &&
        args.includes("--preview") !== args.includes("--production"),
      "Choose --preview or --production. Add --reconcile for aggregate D1 checks.",
    );
    const stage = args.includes("--production") ? "production" : "preview";
    const status = await verifyTarget({ stage, deep: args.includes("--reconcile") });
    console.log(
      "Verified " + stage + " Files bindings, schedule, database and private bucket settings. " + status.migrations + " migrations applied.",
    );
    if (status.counts) console.log(JSON.stringify(status.counts));
    if (status.policyIssues.includes("r2_expires_files")) console.error("A lifecycle rule can delete saved Files data outside Admetos.");
    if (status.policyIssues.includes("r2_short_upload_window")) console.error("An abort rule can cut short the 24-hour upload window.");
    if (status.policyIssues.includes("r2_no_multipart_expiry")) console.error("Verify an incomplete upload cleanup rule covering all original files.");
    if (status.policyIssues.includes("r2_cleanup_lock")) console.error("Check bucket locks with the retention owner. Keep required holds intact.");
    if (status.issues.length) throw new Error("Review " + status.issues.join(", ") + ".");
    console.log("Separate checks still apply to sign-in, object contents, private routes, billing, retention and backup recovery.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
