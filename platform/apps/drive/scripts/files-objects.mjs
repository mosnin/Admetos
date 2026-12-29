// A read-only comparison of the current D1 catalog and private R2 bucket.
// This module takes an adapter so the same scan can verify a local restore.
import { createHash } from "node:crypto";
import { catalog, ensure, nonnegative, original } from "./files-catalog.mjs";

const part = 8 * 1024 ** 2;
const sha = () => createHash("sha256");
const record = (hash, value) => hash.update(JSON.stringify(value) + "\n");
const frame = (n, v) => {
  ensure(nonnegative(v) && nonnegative(n + v), "An inventory total is outside the supported range.");
  return n + v;
};

// D1 stores SHA-256 of a single part or SHA-256 of the ordered binary
// part digests. HTTP chunk boundaries and ETags are unrelated to this.
async function hashObject(read, item, file) {
  ensure(original(item.key) && item.digest && item.bytes === file.size, "Refusing to read an unverified object.");
  const response = await read(item.key);
  const headers = response?.headers;
  const length = headers?.get("content-length"),
    etag = headers?.get("etag");
  if (
    response?.status !== 200 ||
    !response.body ||
    (length != null && length !== String(file.size)) ||
    (etag && etag !== '"' + file.etag + '"') ||
    headers.has("content-range") ||
    ![null, "identity"].includes(headers.get("content-encoding"))
  ) {
    await response?.body?.cancel().catch(() => {});
    ensure(false, "R2 returned a changed, partial or unavailable object. Repeat after quiescing writes.");
  }
  const whole = sha(),
    parts = sha();
  let current = sha(),
    used = 0,
    total = 0;
  for await (const chunk of response.body) {
    total = frame(total, chunk.byteLength);
    ensure(total <= item.bytes, "An object exceeded its D1 size. Stopped reading.");
    whole.update(chunk);
    if (file.size <= part) continue;
    for (let at = 0; at < chunk.byteLength;) {
      const n = Math.min(chunk.byteLength - at, part - used);
      current.update(chunk.subarray(at, at + n));
      at += n;
      used += n;
      if (used === part) {
        parts.update(current.digest());
        current = sha();
        used = 0;
      }
    }
  }
  ensure(total === item.bytes, "An R2 transfer ended early. No verification completed.");
  const raw = whole.digest("hex");
  if (used) parts.update(current.digest());
  return { raw, matches: item.digest === (file.size <= part ? raw : parts.digest("hex")) };
}

async function* inventory(list) {
  let cursor, previous;
  for (;;) {
    const { result, result_info: info } = await list(cursor);
    ensure(
      Array.isArray(result) &&
        result.length <= 500 &&
        typeof info?.is_truncated === "boolean" &&
        (info.delimited === undefined || (Array.isArray(info.delimited) && !info.delimited.length)),
      "Cannot confirm R2 pagination.",
    );
    for (const file of result) {
      ensure(
        typeof file?.key === "string" &&
          file.key &&
          Buffer.byteLength(file.key) <= 1024 &&
          nonnegative(file.size) &&
          typeof file.etag === "string" &&
          file.etag.length > 0 &&
          file.etag.length < 256,
        "Incomplete R2 object metadata.",
      );
      const bytes = Buffer.from(file.key);
      ensure(!previous || Buffer.compare(previous, bytes) < 0, "Duplicate or unordered R2 results.");
      previous = bytes;
      yield file;
    }
    if (!info.is_truncated) return;
    ensure(
      result.length && typeof info.cursor === "string" && info.cursor.length && info.cursor.length <= 8192 && cursor !== info.cursor,
      "Incomplete or stalled R2 listing.",
    );
    cursor = info.cursor;
  }
}

async function scan({ query, list, read }, budget) {
  const observed = sha(),
    manifest = sha(),
    content = sha();
  const counts = {
    versions: 0,
    archivedReferences: 0,
    uniqueOriginals: 0,
    activeOriginals: 0,
    heldOnly: 0,
    originalBytes: 0,
    activeBytes: 0,
    heldOnlyBytes: 0,
    transfers: 0,
    pendingMultipart: 0,
    drafts: 0,
    renders: 0,
    previews: 0,
    cleanupKeys: 0,
    bucketObjects: 0,
    bucketBytes: 0,
    awaitingRemoval: 0,
    hashed: 0,
    hashedBytes: 0,
  };
  const issues = {
    missingOriginals: 0,
    missingDrafts: 0,
    missingTransfers: 0,
    missingDerived: 0,
    wrongSizes: 0,
    unexpectedObjects: 0,
    unexpectedBytes: 0,
    wrongDigests: 0,
  };
  const expected = catalog(query);
  const files = inventory(list);
  let a = (await expected.next()).value,
    b = (await files.next()).value;
  const consume = async () => {
    counts.bucketObjects++;
    counts.bucketBytes = frame(counts.bucketBytes, b.size);
    record(observed, ["r2", b.key, b.size, b.etag, b.last_modified ?? null]);
    b = (await files.next()).value;
  };
  while (a || b) {
    if (!a || (b && Buffer.compare(Buffer.from(b.key), Buffer.from(a.key)) < 0)) {
      issues.unexpectedObjects++;
      issues.unexpectedBytes = frame(issues.unexpectedBytes, b.size);
      await consume();
      continue;
    }
    const { key, bytes, required, digest, thumb, rows } = a;
    const { version, hold, draft, stage, render, transfer, preview, cleanup, cleanupPreview } = rows;
    record(observed, [
      "d1",
      key,
      required,
      bytes,
      thumb,
      digest,
      Object.keys(rows),
      version?.refs,
      hold?.refs,
      transfer?.status,
      transfer?.parts,
    ]);
    if (digest) {
      counts.versions = frame(counts.versions, version?.refs ?? 0);
      counts.archivedReferences = frame(counts.archivedReferences, hold?.refs ?? 0);
      counts.uniqueOriginals++;
      counts.originalBytes = frame(counts.originalBytes, bytes);
      if (version) {
        counts.activeOriginals++;
        counts.activeBytes = frame(counts.activeBytes, bytes);
      } else {
        counts.heldOnly++;
        counts.heldOnlyBytes = frame(counts.heldOnlyBytes, bytes);
      }
      record(manifest, [key, bytes, digest, version?.refs ?? 0, hold?.refs ?? 0]);
    }
    if (transfer) {
      counts.transfers++;
      if (transfer.parts > 1 && !required) counts.pendingMultipart++;
    }
    if (draft) counts.drafts++;
    if (preview && required) counts.previews++;
    if (render && required) counts.renders++;
    if (cleanup) counts.cleanupKeys++;
    if (!b || b.key !== key) {
      if (required) {
        const issue = digest ? "missingOriginals" : draft ? "missingDrafts" : transfer ? "missingTransfers" : "missingDerived";
        issues[issue]++;
      }
    } else {
      if ((cleanup || cleanupPreview) && !digest && !draft && !stage && !transfer && !render && !preview) counts.awaitingRemoval++;
      if ((bytes !== undefined && b.size !== bytes) || (thumb && (b.size === 0 || b.size > 512 * 1024))) issues.wrongSizes++;
      else if (digest && budget !== undefined) {
        counts.hashedBytes = frame(counts.hashedBytes, bytes);
        ensure(counts.hashedBytes <= budget, "Aborted because the catalog grew beyond the byte limit.");
        const { raw, matches } = await hashObject(read, a, b);
        counts.hashed++;
        if (!matches) issues.wrongDigests++;
        record(content, [key, bytes, raw]);
      }
      await consume();
    }
    a = (await expected.next()).value;
  }
  return { counts, issues, observed: observed.digest("hex"), manifest: manifest.digest("hex"), content: content.digest("hex") };
}

const clean = (r) => !Object.values(r.issues).some(Boolean);
export async function compareObjects(provider, { budget } = {}) {
  ensure(budget === undefined || nonnegative(budget), "Choose a valid byte limit.");
  const initial = await scan(provider);
  let result = initial;
  // No body is requested until all of the metadata fits the budget and
  // every required key and expected size agrees with a full R2 listing.
  if (budget !== undefined && clean(initial)) {
    ensure(initial.counts.originalBytes <= budget, "The unique originals exceed the approved byte limit. No object bodies read.");
    result = await scan(provider, budget);
    ensure(
      result.observed === initial.observed && result.counts.hashed === initial.counts.uniqueOriginals,
      "The catalog or bucket changed during verification.",
    );
  }
  const end = await scan(provider);
  ensure(end.observed === initial.observed, "The catalog or bucket changed. Pause writers and repeat.");
  const { counts, issues } = result;
  return {
    ok: clean(result),
    counts,
    issues,
    ...(clean(result) ? { catalogSha256: result.manifest, ...(budget !== undefined ? { originalsSha256: result.content } : {}) } : {}),
  };
}
