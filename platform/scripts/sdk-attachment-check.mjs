// Use only an installed package. The private service is a counting stand-in.
// It hashes each uploaded part independently and stores no payload bytes.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { resolve, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { getHeapStatistics } from "node:v8";

if (![3, 4].includes(process.argv.length) || (process.argv[3] && process.argv[3] !== "--maximum")) {
  throw new Error("Use an installed project path and optionally --maximum");
}
const root = resolve(process.argv[2]);
const require = createRequire(join(root, "package.json"));
const load = (name) => {
  const path = require.resolve(name);
  assert(path.startsWith(root + sep));
  return import(pathToFileURL(path).href);
};
const { prepareAttachment, attachmentSpace } = await load("@admetos/sdk/attachments");
const { DRIVE_PART_BYTES: width, DRIVE_MAX_FILE_BYTES: max } = await load("@admetos/contracts");
const { SDK_VERSION } = await load("@admetos/sdk/app");
assert.equal(width, 8388608);
assert.equal(max, 5368709120);
const hash = (b) => createHash("sha256").update(b).digest();
const full = process.argv[3] === "--maximum";
const parts = (bytes) => Math.max(1, Math.ceil(bytes / width));
const sizeOf = (bytes, n) => Math.min(width, bytes - width * (n - 1));
const headers = (init) => new Headers(init.headers);
const baseUrl = "https://drive.example.org",
  orgId = "org_local001",
  appId = "reports";
const id = "fil_" + "f".repeat(24),
  versionId = "ver_" + "v".repeat(24),
  urn = "urn:admetos:drive:file:" + id;
const uploadId = "upl_" + "p".repeat(24);
const path = "/v1/uploads/" + uploadId;
const token = "dut_" + "d".repeat(40);
const date = "2026-12-27T00:00:00.000Z";
const expiresAt = "2026-12-28T00:00:00.000Z";

// Clients see one immutable source per size. The simulated service uses an
// independent digest for each part, indexed by position. Creation always
// involves a full pass even if the next transfer needs only a few bytes.
async function sourceOf(bytes) {
  const digests = [];
  let volume = 0,
    largest = 0,
    reads = 0;
  const source = await prepareAttachment({
    bytes,
    read(offset, length) {
      const n = 1 + offset / width;
      assert(Number.isInteger(n) && n >= 1 && n <= parts(bytes));
      assert.equal(length, sizeOf(bytes, n));
      reads++;
      volume += length;
      largest = Math.max(largest, length);
      const data = Buffer.alloc(length, n % 251);
      if (length >= 4) data.writeUInt32BE(n, 0);
      if (!digests[n - 1]) digests[n - 1] = hash(data);
      return data;
    },
  });
  const checksum = (digests.length === 1 ? digests[0] : hash(Buffer.concat(digests))).toString("hex");
  assert.equal(source.checksum, checksum);
  assert.equal(digests.length, parts(bytes));
  assert.equal(volume, bytes);
  assert.equal(reads, parts(bytes));
  return { source, digests, checksum, largest, read: () => ({ reads, volume }) };
}

async function exercise(bytes, prepared, prior, window, loss = "none") {
  const n = parts(bytes);
  const names = Array.from({ length: n }, (_, i) => i + 1);
  const keep = {
    none: () => false,
    first: (i) => i !== 1,
    last: (i) => i !== n,
    alternate: (i) => i % 2 === 1,
    all: () => true,
  }[prior];
  const initial = names.filter(keep);
  const missing = names.filter((i) => !keep(i));
  const held = new Set(initial);
  const sent = [];
  let completed = false,
    opened = false,
    lost = false;
  const counts = { reserve: 0, status: 0, parts: 0, finish: 0, metadata: 0 };
  const metrics = { input: 0, replies: 0, control: 0, checks: 0, machine: 0 };
  const file = {
    id,
    urn,
    orgId,
    space: { kind: "app", appId },
    folderId: null,
    name: "local.bin",
    mediaType: "application/octet-stream",
    bytes,
    sha256: prepared.checksum,
    version: 1,
    versionId,
    scan: "clean",
    trashedAt: null,
    createdBy: { type: "app", id: appId },
    createdAt: date,
    updatedAt: date,
    excerpt: null,
  };
  const response = (body, status = 200) => {
    const text = JSON.stringify(body);
    metrics.replies += Buffer.byteLength(text);
    return new Response(text, { status, headers: { "content-type": "application/json" } });
  };
  const host = {
    appId,
    orgId,
    baseUrl,
    now: () => Date.parse(date),
    installation: {
      grant: { installationId: "local", revision: 1 },
      current: () => {
        metrics.checks++;
        return true;
      },
    },
    token: () => {
      metrics.machine++;
      return "local-test";
    },
    fetch: async (url, init) => {
      const route = new URL(url).pathname;
      const app = route === "/v1/uploads" || route === "/v1/files/" + id;
      assert.equal(new URL(url).origin, baseUrl);
      assert.equal(headers(init).get("authorization"), "Bearer " + (app ? "local-test" : token));
      assert.equal(init.redirect, "manual");
      if (route === "/v1/uploads") {
        assert(!opened);
        opened = true;
        assert.equal(init.method, "POST");
        assert.deepEqual(JSON.parse(init.body), { name: file.name, bytes });
        counts.reserve++;
        metrics.control += Buffer.byteLength(init.body);
        return response({ url: baseUrl + path, token, uploadId, parts: n, partBytes: width, expiresAt }, 201);
      }
      assert(opened);
      if (route === path) {
        counts.status++;
        assert.equal(init.method, "GET");
        return response({
          status: completed ? "completed" : "open",
          parts: n,
          received: completed ? [] : [...held].sort((a, b) => a - b),
          expiresAt,
          ...(completed ? { fileId: id, versionId } : {}),
        });
      }
      if (route === path + "/complete") {
        assert(!completed && held.size === n);
        assert.equal(init.method, "POST");
        completed = true;
        counts.finish++;
        if (loss === "completion") {
          lost = true;
          throw Error("completion reply lost");
        }
        return response(file);
      }
      if (route === "/v1/files/" + id) {
        assert(completed);
        assert.equal(init.method, "GET");
        counts.metadata++;
        return response({ file, versions: [], shares: [] });
      }
      assert(route.startsWith(path + "/parts/"));
      const part = Number(route.split("/").at(-1));
      assert(!completed && !held.has(part));
      assert.equal(init.method, "PUT");
      const size = sizeOf(bytes, part);
      assert.equal(init.body.byteLength, size);
      assert.deepEqual(hash(init.body), prepared.digests[part - 1]);
      metrics.input += size;
      counts.parts++;
      sent.push(part);
      held.add(part);
      if (loss === "part" && !lost) {
        lost = true;
        throw Error("part reply lost");
      }
      return response({ n: part, bytes: size });
    },
  };
  const before = prepared.read();
  const ticket = await attachmentSpace(host).reserve({ name: file.name }, prepared.source);
  const stored = JSON.stringify(ticket);
  // This models a known ticket with the initial service parts already accepted.
  // Every advance uses a new client, the stable local source and the saved record.
  let calls = 0,
    observed = false;
  while (!observed) {
    assert(++calls <= n + 2);
    const client = attachmentSpace(host),
      start = sent.length;
    try {
      const status = await client.advance(JSON.parse(stored), prepared.source, { maxParts: window });
      if (status.state === "open") assert.deepEqual(status.missing, missing.slice(sent.length));
      else {
        assert.deepEqual(status, {
          state: "completed",
          file: { urn, versionId, mediaType: file.mediaType, bytes, scan: "clean", trashed: false },
        });
        observed = true;
      }
    } catch (e) {
      assert(lost && e.sent && e.code === "unavailable");
      if (completed) {
        const status = await attachmentSpace(host).inspect(JSON.parse(stored));
        assert.equal(status.state, "completed");
        assert.equal(status.file.versionId, versionId);
        observed = true;
      }
    }
    assert(sent.length - start <= window);
  }
  const after = prepared.read();
  assert.deepEqual(sent, missing);
  assert.equal(after.volume - before.volume, metrics.input);
  assert.equal(after.reads - before.reads, missing.length);
  assert.equal(counts.reserve, 1);
  assert.equal(counts.finish, 1);
  assert.equal(lost, loss !== "none");
  return {
    bytes,
    n,
    prior,
    window,
    loss,
    held: initial.length,
    calls,
    counts,
    metrics,
    sourceBytes: after.volume - before.volume,
    firstGap: missing[0] ?? null,
    recordBytes: Buffer.byteLength(stored),
  };
}

const sources = [],
  runs = [];
const began = performance.now();
for (const bytes of [0, 1, width - 1, width, width + 1, width * 3 + 7, ...(full ? [width * 16 + 1, max] : [])]) {
  const prepared = await sourceOf(bytes);
  const { reads, volume } = prepared.read();
  sources.push({ bytes, reads, volume, peakRead: prepared.largest, checksum: prepared.checksum });
  for (const prior of ["none", "first", "last", "alternate", "all"]) {
    if (prior !== "none" && bytes < width + 1) continue;
    runs.push(await exercise(bytes, prepared, prior, 16));
  }
  if (bytes === width + 1 || bytes === width * 3 + 7) {
    for (const kind of ["none", "part", "completion"]) runs.push(await exercise(bytes, prepared, "none", 1, kind));
    runs.push(await exercise(bytes, prepared, "none", 2, "part"));
  }
}
console.log(
  JSON.stringify(
    {
      node: process.version,
      platform: process.platform,
      sdk: SDK_VERSION,
      full,
      width,
      max,
      sources,
      runs,
      elapsedMs: Math.round(performance.now() - began),
      heapLimit: getHeapStatistics().heap_size_limit,
      processPeakKiB: process.resourceUsage().maxRSS,
    },
    null,
    2
  )
);
