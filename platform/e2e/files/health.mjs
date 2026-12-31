// Fixed, offline responses with the shape of the Cloudflare account API.
// Validate the release gate without access to any network or real tenant.
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { inventoryChecks, operatorChecks } from "./object-inventory.mjs";
import { verifyStore } from "../../apps/drive/scripts/files-verify-store.mjs";
import { isCatalogQuery } from "../../apps/drive/scripts/files-catalog.mjs";
import { bucketPolicyIssues, verifyTarget, reconcile } from "../../apps/drive/scripts/files-health.mjs";
import { receiptChecks } from "./receipt-checks.mjs";

const db = new DatabaseSync(":memory:");
const dir = new URL("../../apps/drive/migrations/", import.meta.url);
db.exec("CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY,name TEXT NOT NULL)");
for (const name of readdirSync(dir)
  .filter((s) => s.endsWith(".sql"))
  .sort()) {
  db.exec(readFileSync(new URL(name, dir), "utf8"));
  db.prepare("INSERT INTO d1_migrations(name) VALUES(?)").run(name);
}
const query = async (sql) => db.prepare(sql).all();
const env = {
  CLOUDFLARE_ACCOUNT_ID: "1".repeat(32),
  CLOUDFLARE_API_TOKEN: "test-only",
  FILES_D1_ID: "00000000-0000-4000-8000-000000000001",
  ACCOUNTS_D1_ID: "00000000-0000-4000-8000-000000000002",
  FILES_PREVIEW_D1_ID: "00000000-0000-4000-8000-000000000003",
  FILES_VISITOR_MAIL_SERVICE:"private-visitor-mail",
  FILES_SCANNER_SERVICE: "private-scanner",
  FILES_VISION_SERVICE: "private-vision",
  FILES_OCR_SERVICE: "private-reader",
  FILES_RENDERER_SERVICE: "private-reader",
  FILES_SPEECH_SERVICE: "private-speech",
  FILES_PREVIEW_VISION_SERVICE: "private-vision-preview",
  FILES_WEB_CLIENT_ID: "web-account",
};
const service = (name, service, entrypoint) => ({ name, type: "service", service, entrypoint });
const secret = (name) => ({ name, type: "secret_text" });
const plain = (name, text) => ({ name, type: "plain_text", text });
const database = (id) => ({ name: "DB", type: "d1", id });
const home = service("DRIVE", "admetos-drive", "DriveStore");
async function check(fault = "", stage = "production", inspect, receipts) {
  const prod = stage === "production",
    selected = prod ? env.FILES_D1_ID : env.FILES_PREVIEW_D1_ID;
  const suffix = prod ? "" : "-preview",
    store = "admetos-drive" + suffix;
  const settings = {
    [store]: [
      database(fault === "id" ? env.ACCOUNTS_D1_ID : selected),
      { name: "FILES", type: "r2_bucket", bucket_name: fault === "bucket" ? "another" : store },
      { name: "RATE_LIMITER", type: "durable_object_namespace", class_name: "RateLimitCounter" },
      { name: "LIVE_TEXT", type: "durable_object_namespace", class_name: "FilesTextRoom" },
      secret("DRIVE_URL_SECRET"),
      service("FILES_ACCOUNTS", "admetos-accounts" + suffix, "FilesAuthority"),
      ...(fault==="vision-missing" ? [] : [service("FILES_VISION", fault==="vision" ? "wrong" : "private-vision" + suffix)]),
      ...(prod
        ? [
            service("FILES_SCANNER", "private-scanner"),
            service("FILES_OCR", fault==="ocr" ? "wrong" : "private-reader"),
            service("FILES_RENDERER", fault==="renderer" ? "wrong" : "private-reader"),
            service("FILES_SPEECH", fault==="speech" ? "wrong" : "private-speech"),
            service("FILES_VISITOR_MAIL", fault==="mail"?"another":env.FILES_VISITOR_MAIL_SERVICE),
            ...(fault==="guest"?[]:[secret("FILES_VISITOR_SECRET")]),
            plain("FILES_REQUIRE_SCANNER", fault === "scanner" ? "0" : "1"),
            plain("FILES_SCAN_LIMIT_MIB", "512"),
            ...["DRIVE_CLIENT_ID", "DRIVE_CLIENT_SECRET", "EVENTS_URL", "BILLING_URL"].map(secret),
          ]
        : []),
    ],
    "admetos-web": [
      home,
      service("FILES_IDENTITY", "admetos-accounts", fault === "identity" ? "Other" : "FilesIdentity"),
      service("COLLAB", "admetos-collab", "CollabService"),
      plain("APP_ORIGIN", "https://app.admetos.org"),
      plain("CLIENT_ID", env.FILES_WEB_CLIENT_ID),
      secret("CLIENT_SECRET"),
      secret("SESSION_KEY"),
      ...(fault === "push-off" || fault === "push-required" ? [] : [
        secret("FILES_PUSH_PUBLIC_KEY"),
        ...(fault === "push-missing" ? [] : [secret("FILES_PUSH_SUBJECT")]),
        fault === "push-plain" ? plain("FILES_PUSH_PRIVATE_KEY", "invalid") : secret("FILES_PUSH_PRIVATE_KEY")
      ]),
    ],
    "admetos-accounts": [fault === "routing" ? service("DRIVE", "admetos-drive-preview", "DriveStore") : home, database(env.ACCOUNTS_D1_ID)],
  };
  const read = async (path, options) => {
    if (path === "/d1/database/" + selected + "/query") {
      assert.equal(options.method, "POST");
      const { sql, params } = JSON.parse(options.body);
      if (inspect && isCatalogQuery(sql)) {
        assert.equal(params.length, 1);
        assert.equal(typeof params[0], "string");
        assert.doesNotMatch(sql, /\b(?:update|insert|delete|drop|pragma)\b/i);
        return [{ success: true, results: db.prepare(sql).all(...params), meta: { rows_written: 0 } }];
      }
      assert.match(sql, /^(?:SELECT name FROM d1_migrations|WITH\n)/);
      assert.doesNotMatch(sql, /\b(?:update|insert|delete|drop|pragma)\b/i);
      const rows = await query(sql);
      return [{ success: true, results: fault === "schema" ? rows.slice(1) : rows }];
    }
    assert.equal(options.method, "GET");
    if (path.endsWith("/settings")) return { bindings: settings[path.split("/")[3]] };
    if (path === "/workers/scripts/" + store + "/schedules") return { schedules: fault === "cron" ? [] : [{ cron: "*/5 * * * *" }] };
    if (path === "/d1/database/" + selected) return { uuid: selected, name: store };
    if (path === "/r2/buckets/" + store) return { name: store };
    if (path === "/r2/buckets/" + store + "/domains/managed") return { enabled: fault === "public" };
    if (path === "/r2/buckets/" + store + "/domains/custom") return { domains: fault === "domain" ? [{ enabled: true }] : [] };
    if (path === "/r2/buckets/" + store + "/lifecycle")
      return {
        rules: [
          {
            id: "private-rule",
            enabled: fault !== "uncovered",
            conditions: { prefix: "" },
            abortMultipartUploadsTransition: { condition: { type: "Age", maxAge: fault === "early" ? 3600 : 604800 } },
          },
          {
            id: "private-expiry",
            enabled: fault === "expire",
            conditions: { prefix: "o/org_private" },
            deleteObjectsTransition: { condition: { type: "Age", maxAge: 86400 * 30 } },
          },
        ],
      };
    if (path === "/r2/buckets/" + store + "/lock")
      return fault === "no-lock-data"
        ? {}
        : { rules: fault === "lock" ? [{ id: "private-lock", enabled: true, prefix: "drafts/", condition: { type: "Indefinite" } }] : [] };
    throw Error("Unexpected URL");
  };
  const transport = async (url, options) => {
    const prefix = "https://api.cloudflare.com/client/v4/accounts/" + env.CLOUDFLARE_ACCOUNT_ID;
    assert.ok(url.startsWith(prefix + "/"));
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.authorization, "Bearer " + env.CLOUDFLARE_API_TOKEN);
    const objects = prefix + "/r2/buckets/" + store + "/objects";
    if (inspect && url.startsWith(objects)) {
      assert.equal(options.method, "GET");
      assert(!options.body);
      if (url.startsWith(objects + "/")) {
        assert.equal(options.headers["accept-encoding"], "identity");
        return inspect.read(url.slice(objects.length + 1));
      }
      const args = new URL(url).searchParams;
      assert.equal(args.get("per_page"), "500");
      return Response.json({ success: true, ...(await inspect.list(args.get("cursor"))) });
    }
    if (fault === "access") return new Response("test-only", { status: 403 });
    return Response.json({ success: true, result: await read(url.slice(prefix.length), options) });
  };
  const target = { ...env };
  if (fault==="tls") target.NODE_TLS_REJECT_UNAUTHORIZED="0";
  if (fault==="push-required") target.FILES_VERIFY_PUSH="1";
  if (fault==="vision-unreviewed") delete target.FILES_VISION_SERVICE;
  if (fault==="vision-mixed") target.FILES_PREVIEW_VISION_SERVICE=target.FILES_VISION_SERVICE;
  if (receipts) return receipts({ env:target, transport });
  if (inspect) return verifyStore({ stage, budget: inspect.budget }, { env: target, transport });
  return verifyTarget({ stage, env: target, deep: true, transport });
}
for (const stage of ["production", "preview"]) assert.deepEqual((await check("", stage)).issues, []);
for (const stage of ["preview", "production"]) {
  for (const [scenario, issue] of [
    ["lock", "r2_cleanup_lock"],
    ["early", "r2_short_upload_window"],
    ["uncovered", "r2_no_multipart_expiry"],
    ["expire", "r2_expires_files"],
  ]) {
    const result = await check(scenario, stage);
    assert.deepEqual(result.issues, [issue]);
    assert.deepEqual(result.policyIssues, [issue]);
    assert.doesNotMatch(JSON.stringify(result), /private/);
  }
  await assert.rejects(check("no-lock-data", stage), /Verify the R2 rules/);
  await assert.rejects(check("tls", stage), /TLS verification/);
}
const rules = (...rules) => ({ rules });
const abort = (maxAge, prefix) => ({
  enabled: true,
  conditions: { prefix },
  abortMultipartUploadsTransition: { condition: { type: "Age", maxAge } },
});
const expiry = (prefix) => ({
  enabled: true,
  conditions: { prefix },
  deleteObjectsTransition: { condition: { type: "Date", date: "2099-01-01T00:00:00Z" } },
});
for (const prefix of ["", "o/", "o/org_hidden/fil_hidden", "p", "p/org_hidden", "drafts/", "renders/"]) {
  assert.deepEqual(bucketPolicyIssues(rules(abort(604800), expiry(prefix), expiry(prefix)), rules({ enabled: true, prefix })), [
    "r2_cleanup_lock",
    "r2_expires_files",
  ]);
}
assert.deepEqual(
  bucketPolicyIssues(
    rules(
      abort(86400),
      abort(10, "p/"),
      expiry("other/"),
      { ...expiry("o/"), enabled: false },
      { enabled: true, storageClassTransitions: [{}] },
    ),
    rules({ enabled: false }, { enabled: true, prefix: "objects/" }),
  ),
  [],
);
for (const maxAge of [86399, 0, "604800", undefined])
  assert.deepEqual(bucketPolicyIssues(rules(abort(maxAge, "o")), rules()), ["r2_short_upload_window"]);
for (const prefix of ["o/org_one", "drafts/", "other/", "p/"])
  assert.deepEqual(bucketPolicyIssues(rules(abort(604800, prefix)), rules()), ["r2_no_multipart_expiry"]);
for (const prefix of ["", "o", "o/"])
  assert.deepEqual(bucketPolicyIssues(rules(abort(604800, prefix)), rules()), []);
assert.deepEqual(bucketPolicyIssues(rules(abort(604800), abort(30, "o/org_one/")), rules()), ["r2_short_upload_window"]);
assert.throws(
  () => bucketPolicyIssues(rules({ enabled: true, conditions: { prefix: 5 }, deleteObjectsTransition: {} }), rules()),
  /prefix/,
);
assert.throws(() => bucketPolicyIssues(rules(), rules({ enabled: 1 })), /R2 rules/);
assert.deepEqual((await check("push-off")).issues, []);
for (const fault of ["vision-missing", "vision-unreviewed", "vision-mixed", "vision", "ocr", "renderer", "speech"])
  await assert.rejects(check(fault), /FILES_(VISION|OCR|RENDERER|SPEECH)/, fault);
for (const fault of ["push-missing","push-required","push-plain","id", "identity", "bucket", "scanner", "cron", "routing", "schema", "guest", "mail", "public", "domain", "access"])
  await assert.rejects(check(fault), (e) => !e.message.includes(env.CLOUDFLARE_API_TOKEN), fault);
await check("", "production", undefined, (options)=>receiptChecks(db,options));
await operatorChecks(db,check);
await inventoryChecks(db);
// Work in flight and the first few backoffs are ordinary. Delayed jobs,
// repeated failures and mismatched ownership deserve separate attention.
db.exec("SAVEPOINT pending");
db.exec(`INSERT INTO file_cleanup(kind,ref,org_id,attempts,retry_at) VALUES
  ('object','o/private-name','org_private',0,0),
  ('index','fil_private','org_private',1,unixepoch()*1000+300000);
  INSERT INTO files_multipart_cleanup(ticket,object_key,handle,phase,retry_at) VALUES
  ('upl_private1','o/private1','secret-one','starting',unixepoch()*1000+300000),
  ('upl_private2','o/private2','secret-two','release',0)`);
const pending = await reconcile(query);
assert.deepEqual(pending.issues, []);
assert.equal(pending.counts.cleanup_queue, 2);
assert.equal(pending.counts.cleanup_retries, 1);
assert.equal(pending.counts.multipart_starts, 1);
assert.equal(pending.counts.multipart_queue, 1);
assert.equal(pending.counts.multipart_retries, 0);
db.exec(`UPDATE file_cleanup SET attempts=5 WHERE kind='index';
  UPDATE files_multipart_cleanup SET retry_at=(unixepoch()-1900)*1000 WHERE phase='starting';
  UPDATE files_multipart_cleanup SET attempts=1,retry_at=(unixepoch()-1900)*1000 WHERE phase='release'`);
const stalled = await reconcile(async sql => (await query(sql)).map(row => ({ ...row, extra: "private-name" })));
assert.deepEqual(stalled.issues, ["stalled_cleanup", "stalled_multipart"]);
assert.equal(stalled.counts.stalled_cleanup, 1);
assert.equal(stalled.counts.stalled_multipart, 2);
assert.equal(stalled.counts.multipart_retries, 1);
assert.doesNotMatch(JSON.stringify(stalled), /private|secret/);
db.exec("ROLLBACK TO pending");
db.exec("RELEASE pending");
// A paused scheduler leaves work that never had a retry clock. Keep this
// distinct from a worker actively checking a file or awaiting a decision.
db.exec("SAVEPOINT reservations");
db.exec(`INSERT INTO upload(id,org_id,token_hash,space_kind,space_ref,name,bytes,parts,
    file_id,version_id,object_key,status,completing_at,scan_wait,by_type,by_id,created_at,expires_at)
  SELECT 'upl_'||column1,'org_private','secret-'||column1,'workspace','','private-name',0,1,
    'fil_'||column1,'ver_'||column1,'o/private'||column1,'completing',
    (unixepoch()-column2)*1000,column3,'user','usr_private',(unixepoch()-7200)*1000,(unixepoch()+3600)*1000
  FROM (VALUES(1,60,0),(2,6500,1),(3,120,2))`);
const waiting = await reconcile(query);
assert.deepEqual(waiting.issues, []);
assert.equal(waiting.counts.inspection_holds, 1);
assert.equal(waiting.counts.stalled_completions, 0);
db.exec(`UPDATE upload SET completing_at=(unixepoch()-1900)*1000 WHERE scan_wait<>1;
  UPDATE upload SET expires_at=(unixepoch()-1900)*1000 WHERE scan_wait=1`);
const stranded = await reconcile(query);
assert.deepEqual(stranded.issues, ["expired_transfers", "stalled_completions"]);
assert.equal(stranded.counts.expired_transfers, 1);
assert.equal(stranded.counts.stalled_completions, 2);
assert.doesNotMatch(JSON.stringify(stranded), /private|secret/);
db.exec("ROLLBACK TO reservations");
db.exec("RELEASE reservations");
db.exec("SAVEPOINT unclaimed");
db.exec(`INSERT INTO file_cleanup(kind,ref,org_id) VALUES('object','o/private','org_private');
  INSERT INTO files_multipart_cleanup(ticket,object_key,handle,phase,retry_at)
  VALUES('upl_private','o/private','secret','release',0)`);
for (const table of ["file_cleanup", "files_multipart_cleanup"]) {
  assert.equal(db.prepare(`SELECT count(*) n FROM ${table} WHERE queued_at>(unixepoch()-60)*1000`).get().n, 1);
  db.exec(`UPDATE ${table} SET queued_at=(unixepoch()-1900)*1000`);
}
assert.deepEqual((await reconcile(query)).issues, ["stalled_cleanup", "stalled_multipart"]);
db.exec(`UPDATE file_cleanup SET retry_at=(unixepoch()+3600)*1000`);
const latePut = await reconcile(query);
assert.deepEqual(latePut.issues, ["stalled_multipart"]);
assert.equal(latePut.counts.deferred_put_checks, 1);
assert.equal(latePut.counts.cleanup_retries, 0);
// The age of a job does not override a valid backoff.
db.exec(`UPDATE file_cleanup SET attempts=3,retry_at=(unixepoch()+60)*1000;
  UPDATE files_multipart_cleanup SET attempts=4,retry_at=(unixepoch()+60)*1000`);
assert.deepEqual((await reconcile(query)).issues, []);
db.exec("ROLLBACK TO unclaimed");
db.exec("RELEASE unclaimed");
db.exec("INSERT INTO org_usage(org_id,personal,quota_bytes,used_bytes,reserved_bytes) VALUES('org_only',1,1024,100,75)");
const issues = await reconcile(query);
assert.deepEqual(issues.issues, ["usage_mismatches", "reservation_mismatches"]);
assert.ok(!JSON.stringify(issues).includes("org_only"));
db.close();
console.log(
  "Offline Cloudflare checks flagged expiration, locks, short recovery, public access, wrong routes, wrong resources, migration drift, missing schedules and unreconciled totals",
);
