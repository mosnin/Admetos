import assert from "node:assert/strict";
import { compareObjects } from "../../apps/drive/scripts/files-objects.mjs";
import { options, browserEnvironment } from "./prove-account.mjs";
import { cloudReads, verifySamples } from "./storage-provider.mjs";

export async function proofChecks(state, proof) {
  const env = {
    CLOUDFLARE_API_TOKEN: "local-mock",
    CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
    FILES_D1_ID: "00000000-0000-4000-8000-000000000001",
    FILES_CHECK_PERSON_ID: proof.scope.person,
    FILES_CHECK_WORKSPACE_ID: proof.scope.workspace,
    FILES_STORAGE_JURISDICTION: "eu",
    CLIENT_SECRET: "test-only",
    DISPLAY: ":0",
  };
  const args = ["--production", "--add-private-samples"];
  assert.deepEqual(options(args, env), proof.scope);
  for (const bad of [[], args.slice(0, 1), ["--preview", args[1]], [...args, "--delete"]]) {
    assert.throws(() => options(bad, env), /creates two files/);
  }
  assert.throws(() => options(args, { ...env, FILES_CHECK_PERSON_ID: "" }), /test user/);
  assert.throws(() => options(args, { ...env, NODE_TLS_REJECT_UNAUTHORIZED: "0" }), /TLS/);
  assert.deepEqual(browserEnvironment(env), { DISPLAY: ":0" });
  const bucket = await state.runtime.getR2Bucket("FILES", "drive");
  const prefix = "https://api.cloudflare.com/client/v4/accounts/" + env.CLOUDFLARE_ACCOUNT_ID;
  const objectPath = prefix + "/r2/buckets/admetos-drive/objects/";
  let objects = 0;
  const reads = cloudReads(env, async (url, init) => {
    assert.equal(init.headers.authorization, "Bearer local-mock");
    assert.equal(init.redirect, "error");
    if (init.method === "POST") {
      assert.equal(url, prefix + "/d1/database/" + env.FILES_D1_ID + "/query");
      const { sql, params } = JSON.parse(init.body);
      assert(sql.startsWith("SELECT count(*)"));
      const result = await state.store
        .prepare(sql)
        .bind(...params)
        .all();
      return Response.json({ success: true, result: [result] });
    }
    assert.equal(init.method, "GET");
    assert.equal(init.headers["cf-r2-jurisdiction"], "eu");
    assert(url.startsWith(objectPath));
    const blob = await bucket.get(url.slice(objectPath.length));
    assert(blob);
    objects++;
    return new Response(await blob.arrayBuffer());
  });
  await assert.rejects(verifySamples({ ...proof, scope: { ...proof.scope, person: state.people.member.id } }, reads), /D1/);
  const altered = structuredClone(proof);
  assert.equal(proof.receipts[0].stored, proof.receipts[0].sha256);
  assert.notEqual(proof.receipts[1].stored, proof.receipts[1].sha256);
  altered.receipts[1].stored = altered.receipts[1].sha256;
  await assert.rejects(verifySamples(altered, reads), /D1/);
  altered.receipts[0].id = "../other";
  await assert.rejects(verifySamples(altered, reads), /receipt/);
  assert.equal(objects, 0);
  await assert.rejects(reads.count("SELECT 1", []), /fixed/);
  await assert.rejects(reads.read("unrelated"), /Expected/);
  await assert.rejects(verifySamples(proof, { ...reads, read: () => new Response("wrong bytes") }), /does not match/);
  await verifySamples(proof, reads);
  assert.equal(objects, 2);
  await checkInventory(state.store, bucket);
  console.log("Confirmed private sample identities, D1 records and streamed R2 digests. Rejected tampered evidence.");
}

async function checkInventory(db, bucket) {
  // Read the actual persisted R2 objects, including all private versions
  // across test accounts. Adapt the binding's cursor to the operator API.
  const provider = {
    query: async (sql, after) => (await db.prepare(sql).bind(after).all()).results,
    list: async (cursor) => {
      const page = await bucket.list({ limit: 3, ...(cursor ? { cursor } : {}) });
      return {
        result: page.objects.map((o) => ({ key: o.key, size: o.size, etag: o.etag })),
        result_info: { is_truncated: page.truncated, cursor: page.cursor },
      };
    },
    read: async (key) => {
      const object = await bucket.get(key);
      assert(object);
      return new Response(object.body, { headers: { etag: object.httpEtag, "content-length": String(object.size) } });
    },
  };
  const result = await compareObjects(provider, { budget: 64 * 1024 ** 2 });
  assert(result.ok, JSON.stringify(result.issues));
  const { versions, activeBytes, hashedBytes, hashed, uniqueOriginals } = result.counts;
  const { n, bytes } = await db.prepare("SELECT count(*) AS n,sum(bytes*counted) AS bytes FROM file_version").first();
  assert.equal(versions, n);
  assert.equal(activeBytes, bytes);
  assert.equal(hashedBytes, bytes);
  assert.equal(hashed, uniqueOriginals);
  assert(versions >= 5 && hashed >= 5 && bytes > 8 * 1024 ** 2);
  console.log(
    "Read-only inventory reconciled",
    versions,
    "versions,",
    hashed,
    "unique objects and",
    hashedBytes,
    "bytes in the signed-in test stores.",
  );
}
