// Private samples only. No cleanup of existing data, deletes, edits,
// shares, received files or reuse of a browser profile.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { media } from "./fixtures.mjs";

const partSize = 8 * 1024 ** 2;
const sampleSize = partSize + 3751;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
// Files stores the SHA-256 of the part digests for multipart
// uploads. Check it independently from each full original download.
export function storageDigest(data) {
  if (data.length <= partSize) return hash(data);
  const parts = createHash("sha256");
  for (let start = 0; start < data.length; start += partSize)
    parts.update(
      createHash("sha256")
        .update(data.subarray(start, start + partSize))
        .digest(),
    );
  return parts.digest("hex");
}
export const APP = "https://app.admetos.org";
export class ProofError extends Error {}
export function check(ok, message) {
  if (!ok) throw new ProofError(message);
}
export function checkScope({ person, workspace }) {
  check(
    /^usr_[0-9a-zA-Z]{32}$/.test(person ?? "") && /^org_[0-9a-zA-Z]{32}$/.test(workspace ?? ""),
    "Select the exact Files test user and disposable team workspace.",
  );
}
export async function signedContext(page, scope) {
  checkScope(scope);
  check(new URL(page.url()).origin === APP, "Expected the Admetos app.");
  const current = await page.evaluate(async (origin) => {
    if (location.origin !== origin || location.pathname !== "/files") return null;
    const r = await fetch("/api/session", { mode: "same-origin", cache: "no-store", redirect: "error" });
    if (!r.ok) return null;
    const s = await r.json();
    return { user: s.person?.id, org: s.workspace?.id, personal: s.workspace?.personal, context: s.filesContext };
  }, APP);
  check(
    current &&
      current.user === scope.person &&
      current.org === scope.workspace &&
      !current.personal &&
      /^[a-zA-Z0-9_-]{43}$/.test(current.context ?? ""),
    "Check the signed-in test user and team workspace. The session must be current.",
  );
  return current.context;
}
function client(page, ctx) {
  async function request(path, body, options = {}) {
    const response = await page.evaluate(
      async ({ path, body, ctx, origin, binary, read, range }) => {
        if (location.origin !== origin || location.pathname !== "/files") return null;
        const headers = new Headers({ "x-files-context": ctx });
        if (body !== undefined) headers.set("content-type", binary ? "application/octet-stream" : "application/json");
        if (range) headers.set("range", "bytes=" + range);
        const r = await fetch("/api/drive/" + path, {
          method: body === undefined ? "GET" : "POST",
          credentials: "same-origin",
          mode: "same-origin",
          cache: "no-store",
          redirect: "error",
          headers,
          signal: AbortSignal.timeout(150_000),
          ...(body === undefined ? {} : { body: binary ? Uint8Array.fromBase64(body) : JSON.stringify(body) }),
        });
        if (!r.ok) return { status: r.status };
        if (!read) return { status: r.status, body: await r.json() };
        const bytes = await r.arrayBuffer();
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
        return {
          status: r.status,
          body: {
            size: bytes.byteLength,
            digest: digest.toHex(),
            range: r.headers.get("content-range"),
            type: r.headers.get("content-type"),
          },
        };
      },
      { path, body, ctx, origin: APP, ...options },
    );
    check(
      response?.status === (options.range ? 206 : 201) || (!options.range && response?.status === 200),
      "Storage request failed. Check session, capacity, scanning and service health.",
    );
    return response.body;
  }
  return request;
}
async function sampleVideo(browser) {
  const temp = await browser.newPage();
  try {
    const sample = (await media(temp))["Motion.webm"];
    check(sample.length + 6 < partSize, "Unexpected sample size.");
    const video = randomBytes(sampleSize);
    sample.copy(video);
    video[sample.length] = 0xec;
    video.writeUIntBE(2 ** 35 + sampleSize - sample.length - 6, sample.length + 1, 5);
    return video;
  } finally {
    await temp.close();
  }
}
async function upload(request, scope, folder, sample, expected) {
  const input = await request("uploads", {
    actor: scope,
    space: "private",
    folder,
    name: sample.name,
    bytes: sample.data.length,
    mediaType: sample.mediaType,
    startIntent: randomUUID(),
  });
  const ticket = "uploads/" + input.handle;
  let created = false;
  try {
    check(input.parts === Math.ceil(sample.data.length / partSize) && input.partBytes === partSize, "Unexpected multipart plan.");
    const reserved = await request("usage");
    check(reserved.reservedBytes === sample.data.length && reserved.bytes === expected, "The new reservation does not match the upload.");
    for (let n = input.parts; n > 0; n--) {
      const bytes = sample.data.subarray((n - 1) * partSize, n * partSize);
      await request(ticket + "/parts/" + n, bytes.toString("base64"), { binary: true });
      if (n > 1) {
        const status = await request(ticket);
        check(status.received.length === 1 && status.received[0] === n, "Could not recover the partial transfer.");
      }
    }
    const file = await request(ticket + "/complete", {});
    created = true;
    const repeated = await request(ticket + "/complete", {});
    check(
      file?.id === repeated?.id &&
        file?.versionId === repeated?.versionId &&
        /^fil_[A-Za-z0-9]{16,40}$/.test(file.id) &&
        /^ver_[A-Za-z0-9]{16,40}$/.test(file.versionId) &&
        file.folder === folder &&
        file.space === "private" &&
        file.name === sample.name &&
        file.sizeBytes === sample.data.length,
      "Unexpected file receipt.",
    );
    const used = await request("usage");
    check(
      used.reservedBytes === 0 && used.bytes === expected + file.sizeBytes && used.peakToday >= used.bytes,
      "Check storage use, daily peak and reserved bytes.",
    );
    return file;
  } finally {
    if (!created && /^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+$/.test(input.handle)) await request(ticket + "/abort", {}).catch(() => {});
  }
}
async function readBack(request, file, data) {
  const target = "files/" + file.id + "/content?v=" + file.versionId;
  const result = await request(target + "&download=1", undefined, { read: true });
  check(result.size === data.length && result.digest === hash(data), "Original bytes changed on download.");
  if (data.length > partSize) {
    const first = partSize - 21,
      last = partSize + 32;
    const range = await request(target, undefined, { read: true, range: first + "-" + last });
    check(
      range.range === "bytes " + first + "-" + last + "/" + data.length &&
        range.type === "video/webm" &&
        range.digest === hash(data.subarray(first, last + 1)),
      "Unexpected bytes when seeking across a video part boundary.",
    );
  }
}
// Both sessions are checked before *any* writes. A stale-context check
// protects every request, including the part uploads and second reads.
export async function proveStorage(first, second, scope, record = () => {}) {
  check(first.context() !== second.context(), "Use two fresh browser contexts.");
  const a = await signedContext(first, scope);
  const b = await signedContext(second, scope);
  check(a !== b, "Sign in separately in each window.");
  const owner = client(first, a),
    other = client(second, b);
  const samples = [
    { name: "Marker.txt", data: Buffer.from("Files verification " + randomUUID() + "\n"), mediaType: "text/plain" },
    { name: "Recording.webm", data: await sampleVideo(first.context().browser()), mediaType: "video/webm" },
  ];
  const size = samples.reduce((n, s) => n + s.data.length, 0);
  const start = await owner("usage");
  check(
    start.reservedBytes === 0 && !start.writesHeld && start.maxFileBytes >= sampleSize && start.quota - start.bytes >= size,
    "Use an idle test workspace with capacity and inspection for both samples.",
  );
  const name = "Files check " + randomUUID();
  record(name);
  const dir = await owner("folders", { name, actor: scope, space: "private" });
  check(
    dir.name === name && dir.space === "private" && !dir.folder && /^fld_[A-Za-z0-9]{16,40}$/.test(dir.id),
    "Unexpected folder destination.",
  );
  const receipts = [];
  let expected = start.bytes;
  for (const sample of samples) {
    const file = await upload(owner, scope, dir.id, sample, expected);
    expected += sample.data.length;
    for (const request of [owner, other]) await readBack(request, file, sample.data);
    receipts.push({
      folder: dir.id,
      id: file.id,
      version: file.versionId,
      name: file.name,
      bytes: sample.data.length,
      sha256: hash(sample.data),
      stored: storageDigest(sample.data),
    });
  }
  const final = await other("usage");
  check(final.reservedBytes === 0 && final.bytes === expected, "The second session has a different storage balance.");
  return { scope, receipts, size, name };
}
