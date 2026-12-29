import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { compareObjects } from "../../apps/drive/scripts/files-objects.mjs";
import { options } from "../../apps/drive/scripts/files-verify-store.mjs";
import { isCatalogQuery } from "../../apps/drive/scripts/files-catalog.mjs";

const org = "org_" + "A".repeat(32);
const key = (i) => "o/" + org + "/fil_" + String(i).padStart(24, "0") + "/ver_" + "B".repeat(24);
const temp = "00000000-0000-4000-8000-00000000000";
const hash = (b) => createHash("sha256").update(b).digest();
const hex = (b) => hash(b).toString("hex");
const page = (result, cursor) => ({ result, result_info: { is_truncated: !!cursor, cursor } });
const item = (k, size) => ({ key: k, size, etag: "fixture-tag" });
const table = (db, name) => db.exec(`CREATE TEMP TABLE ${name} AS SELECT * FROM main.${name} WHERE 0`);

export async function operatorChecks(db, check) {
  assert.deepEqual(options(["--production"]), { stage: "production" });
  assert.deepEqual(options(["--verify-bytes", "--preview", "--max-gib=11"]), { stage: "preview", budget: 11 * 1024 ** 3 });
  for (const args of [
    [],
    ["--production", "--preview"],
    ["--preview", "--verify-bytes"],
    ["--preview", "--max-gib=20"],
    ...["", "0", "-1", "1.4", "3e9", "1--", "1000000", "Infinity"].map((n) => ["--preview", "--verify-bytes", "--max-gib=" + n]),
    ["--preview", "--preview"],
    ["--production", "--delete"],
    ["--production", "--key=" + key(0)],
  ]) {
    assert.throws(() => options(args), /Choose/);
  }
  // One held-only original and an opaque cursor with reserved URL characters.
  // No customer identifiers or object names should appear in the report.
  const body = Buffer.from("Private fixture");
  table(db, "files_hold_archive");
  db.prepare("INSERT INTO files_hold_archive(org_id,object_key,bytes,sha256) VALUES(?,?,?,?)").run(org, key(12), body.length, hex(body));
  db.prepare("INSERT INTO files_hold_archive(org_id,object_key,bytes,sha256) VALUES(?,?,?,?)").run(org, key(13), 0, hex(""));
  let lists = 0,
    reads = 0;
  const adapter = {
    list: async (c) => {
      lists++;
      if (!c) return page([item(key(12), body.length)], "a/+=%&");
      assert.equal(c, "a/+=%&");
      return page([item(key(13), 0)]);
    },
    read: async (k) => {
      assert([key(12), key(13)].includes(k));
      reads++;
      return new Response(k === key(12) ? body : new Uint8Array(), { headers: { etag: '"fixture-tag"' } });
    },
  };
  for (const fault of ["id", "routing", "schema", "bucket", "public", "domain", "access", "identity"])
    await assert.rejects(check(fault, "production", adapter), /confirm the Files environment/);
  assert.equal(lists, 0);
  const metadata = await check("", "preview", adapter);
  assert(metadata.ok && metadata.catalogSha256 && !metadata.originalsSha256);
  assert.equal(reads, 0);
  assert.equal(lists, 4);
  const risk = await check("expire", "preview", adapter);
  assert.equal(risk.ok, false);
  assert.deepEqual(risk.policyIssues, ["r2_expires_files"]);
  assert.equal(risk.catalogSha256, metadata.catalogSha256);
  assert.equal(reads, 0);
  assert.equal(lists, 8);
  await assert.rejects(check("", "production", { ...adapter, budget: body.length - 1 }), /approved byte limit/);
  assert.equal(reads, 0);
  const full = await check("", "production", { ...adapter, budget: body.length });
  assert.equal(full.ok, true);
  assert.equal(full.catalogSha256, metadata.catalogSha256);
  assert.equal(full.counts.heldOnly, 2);
  assert.equal(full.counts.heldOnlyBytes, body.length);
  assert.equal(full.counts.activeBytes, 0);
  assert.equal(reads, 2);
  assert.equal(full.originalsSha256.length, 64);
  const out = JSON.stringify(full);
  for (const s of [org, key(12), hex(body), "Private fixture", "test-only", "fixture-tag"]) assert(!out.includes(s));
  db.exec("DROP TABLE temp.files_hold_archive");
  console.log(
    "Read-only operator command confirmed preview and production fixture selection, privacy, pagination, hold-only objects and budget refusal.",
  );
}

export async function inventoryChecks(db) {
  // Use the migrated column definitions. Temporary copies allow simulated
  // corrupt records without disabling triggers on the real schema.
  const tables = [
    "file_version",
    "files_hold_archive",
    "files_draft",
    "files_draft_stage",
    "files_rendition",
    "upload",
    "upload_part",
    "preview",
    "file_cleanup",
  ];
  for (const t of tables) table(db, t);
  const part = 8 * 1024 ** 2;
  const multipart = Buffer.alloc(part + 391, 65);
  const joined = hex(Buffer.concat([hash(multipart.subarray(0, part)), hash(multipart.subarray(part))]));
  assert.notEqual(joined, hex(multipart));
  const file = db.prepare("INSERT INTO file_version(org_id,object_key,bytes,sha256,counted) VALUES(?,?,?,?,?)");
  const hold = db.prepare("INSERT INTO files_hold_archive(org_id,object_key,bytes,sha256) VALUES(?,?,?,?)");
  const objects = new Map();
  const samples = new Map();
  const add = (k, bytes) => objects.set(k, item(k, bytes));
  for (let i = 1; i <= 818; i++) {
    const value = i === 417 ? multipart : Buffer.from("File " + i);
    const digest = i === 417 ? joined : hex(value);
    const params = [org, key(i), value.length, digest];
    if (i <= 804) {
      file.run(...params, 1);
      if (i % 5 === 0 || i === 417) file.run(...params, 0);
    }
    if (i === 417 || i > 804) hold.run(...params);
    if (i === 417 || i === 808) hold.run(...params);
    add(key(i), value.length);
    samples.set(key(i), value);
  }
  const extra = (prefix, i) => [prefix, org, temp + i].join("/");
  const draft = extra("drafts", 1),
    stage = extra("drafts", 2),
    render = extra("renders", 3);
  db.prepare("INSERT INTO files_draft(org_id,object_key,bytes) VALUES(?,?,?)").run(org, draft, 23);
  db.prepare("INSERT INTO files_draft_stage(org_id,object_key) VALUES(?,?)").run(org, stage);
  db.prepare("INSERT INTO files_rendition(org_id,object_key,bytes) VALUES(?,?,?)").run(org, render, 42000);
  add(draft, 23);
  add(stage, 24);
  add(render, 42000);
  const reserve = db.prepare("INSERT INTO upload(id,org_id,object_key,bytes,parts,status,scan_wait) VALUES(?,?,?,?,?,?,?)");
  reserve.run("a", org, key(900), 100, 1, "open", 0);
  reserve.run("b", org, key(901), part + 78, 2, "open", 0);
  reserve.run("c", org, key(902), part + 65, 2, "completing", 1);
  reserve.run("d", org, key(903), 0, 1, "open", 0);
  db.exec("INSERT INTO upload_part(upload_id,n) VALUES('a',1)");
  add(key(900), 100);
  add(key(902), part + 65);
  const preview = (i, kind) => "p/" + key(i).slice(2) + "/" + kind;
  const thumb = preview(416, "thumbnail"),
    text = preview(416, "text");
  db.prepare("INSERT INTO preview(org_id,object_key,state,text_bytes,thumbnail) VALUES(?,?,?,?,?)").run(org, key(416), "done", 87, 1);
  add(thumb, 112);
  add(text, 87);
  const cleanup = db.prepare("INSERT INTO file_cleanup(kind,org_id,ref) VALUES('object',?,?)");
  cleanup.run(org, key(808)); // still under hold
  cleanup.run(org, key(904));
  cleanup.run(org, extra("renders", 5));
  add(key(904), 1);
  add(extra("renders", 5), 1234);
  add(preview(904, "thumbnail"), 42);
  const listing = Array.from(objects.values()).sort((a, b) => Buffer.compare(Buffer.from(a.key), Buffer.from(b.key)));
  const listOf = (values) => async (cursor) => {
    const first = Number(cursor ?? 0);
    const rows = values.slice(first, first + 173);
    return page(rows, first + 173 < values.length ? String(first + 173) : undefined);
  };
  const query = async (sql, after) => {
    assert(isCatalogQuery(sql));
    return db.prepare(sql).all(after);
  };
  const readKeys = new Set();
  const response = (data) =>
    new Response(
      new ReadableStream({
        start(c) {
          // Deliberately split at neither the 8 MiB boundary nor HTTP boundaries.
          for (let i = 0; i < data.length; i += 65521) c.enqueue(data.subarray(i, i + 65521));
          c.close();
        },
      }),
    );
  const provider = {
    query,
    list: listOf(listing),
    read: async (k) => {
      assert(!readKeys.has(k) && samples.has(k));
      readKeys.add(k);
      return response(samples.get(k));
    },
  };
  const budget = Array.from(samples.values()).reduce((s, v) => s + v.length, 0);
  const scan = (changes = {}, limit) => compareObjects({ ...provider, ...changes }, { budget: limit });
  const baseline = await scan();
  assert(baseline.ok && !baseline.originalsSha256);
  assert.equal(readKeys.size, 0);
  const full = await scan({}, budget);
  assert.equal(full.ok, true);
  assert.equal(full.catalogSha256, baseline.catalogSha256);
  assert.equal(readKeys.size, 818);
  const c = full.counts;
  for (const [field, n] of Object.entries({
    versions: 965,
    archivedReferences: 17,
    uniqueOriginals: 818,
    activeOriginals: 804,
    heldOnly: 14,
    originalBytes: budget,
    transfers: 4,
    pendingMultipart: 1,
    drafts: 1,
    renders: 1,
    previews: 2,
    cleanupKeys: 3,
    awaitingRemoval: 3,
    hashed: 818,
    hashedBytes: budget,
    bucketObjects: listing.length,
  }))
    assert.equal(c[field], n, field);
  assert.equal(c.activeBytes + c.heldOnlyBytes, budget);
  assert.equal(
    c.bucketBytes,
    listing.reduce((n, v) => n + v.size, 0),
  );
  readKeys.clear();
  const altered = listing
    .filter((v) => ![key(2), key(810), draft, thumb, key(902)].includes(v.key))
    .map((v) => (v.key === text || v.key === key(417) ? { ...v, size: v.size - 1 } : v));
  altered.push(item("unknown/private", 29));
  const bad = await scan({ list: listOf(altered) }, budget);
  assert(!bad.ok && !bad.catalogSha256 && !bad.originalsSha256);
  assert.deepEqual(bad.issues, {
    missingOriginals: 2,
    missingDrafts: 1,
    missingTransfers: 1,
    missingDerived: 1,
    wrongSizes: 2,
    unexpectedObjects: 1,
    unexpectedBytes: 29,
    wrongDigests: 0,
  });
  assert.equal(readKeys.size, 0);
  const corrupt = await scan(
    {
      read: async (k) => {
        const data = Buffer.from(samples.get(k));
        if (k === key(417) || k === key(808)) data[data.length - 1] ^= 1;
        return response(data);
      },
    },
    budget,
  );
  assert.equal(corrupt.issues.wrongDigests, 2);
  assert(!corrupt.ok && !corrupt.originalsSha256);
  for (const data of [
    new Response(null, { status: 404 }),
    new Response("File 1", { status: 206 }),
    new Response("File 1", { headers: { etag: '"new"' } }),
    new Response("File"),
    new Response("File 1 plus extra"),
  ]) {
    await assert.rejects(scan({ read: async () => data }, budget), /object|early/);
  }
  let pass = 0;
  await assert.rejects(
    scan({
      list: (cursor) => {
        if (!cursor) pass++;
        return listOf(pass === 1 ? listing : listing.slice(1))(cursor);
      },
    }),
    /changed/,
  );
  for (const result of [
    { result: [] },
    page([], "next"),
    page(listing.slice(0, 3).reverse()),
    page([{ key: key(0), size: -1, etag: "tag" }]),
    { ...page([]), result_info: { delimited: ["other/"], is_truncated: false } },
  ]) {
    await assert.rejects(scan({ list: () => result }), /R2/);
  }
  file.run(org, key(1), 6, hex("File 1"), 1);
  await assert.rejects(scan(), /ownership/);
  db.exec("DELETE FROM file_version WHERE rowid=(SELECT max(rowid) FROM file_version)");
  hold.run(org, key(3), 6, hex("File 4"));
  await assert.rejects(scan(), /disagree/);
  db.exec("DELETE FROM files_hold_archive WHERE rowid=(SELECT max(rowid) FROM files_hold_archive)");
  file.run("org_" + "Z".repeat(32), key(0), 1, hex("a"), 1);
  await assert.rejects(scan(), /organization/);
  db.exec("DELETE FROM file_version WHERE rowid=(SELECT max(rowid) FROM file_version)");
  file.run(org, "o/" + org + "/../foreign", 1, hex("b"), 1);
  await assert.rejects(scan(), /key/);
  for (const t of tables) db.exec("DROP TABLE temp." + t);
  console.log(
    "Checked",
    c.versions,
    "versions and",
    c.archivedReferences,
    "held references against",
    c.uniqueOriginals,
    "unique originals, including cross-page copies and multipart digests. Inventory drift and damaged data rejected.",
  );
}
