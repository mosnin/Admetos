// Only entries pinned by the local signed-discovery review can ship
// instructions. This module never imports a product file or contacts an app.
import release from "./discovery.lock.json" with { type: "json" };

const sha = value => typeof value === "string" && /^sha256:[0-9a-f]{64}$/.test(value);
const invalid = () => new Error("Review product guides against the signed discovery record");

export async function checksum(value) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, n => n.toString(16).padStart(2, "0")).join("");
}

export function guideRegistry(record) {
  if (record?.format !== "admetos.mcp-discovery" || record.version !== 1 || !Array.isArray(record.products)) throw invalid();
  const pins = new Map();
  let previous = "";
  for (const item of record.products) {
    if (!item || typeof item !== "object" || Array.isArray(item) || item.version !== 1) throw invalid();
    const { app, registeredBinding, listingDigest, tools, guide } = item;
    if (typeof app !== "string" || !/^[a-z][a-z0-9-]{0,38}[a-z0-9]$/.test(app) || app === "admetos" || app <= previous) throw invalid();
    previous = app;
    if (guide === undefined) continue;
    if (app.includes("--") || item.ok !== true || item.approved !== false || item.callsChecked !== false ||
        !sha(registeredBinding) || !sha(listingDigest) || !Number.isInteger(tools) || tools < 1 || tools > 500 ||
        !guide || typeof guide !== "object" || Array.isArray(guide) || Object.keys(guide).length !== 4 || !sha(guide.digest) || !sha(guide.reviewId) ||
        !Number.isInteger(guide.size) || guide.size < 1 || guide.size > 16 * 1024 ||
        !["table", "grouped", "summary"].includes(guide.mode)) throw invalid();
    const { digest, mode, size, reviewId } = guide;
    // The v1 record has scalar fields only, in canonical JSON key order.
    const payload = JSON.stringify(["admetos.mcp-guide/v1", { app, digest, listingDigest, mode, registeredBinding, size, tools }]);
    pins.set(app, { digest, mode, size, reviewId, payload });
  }
  return Object.freeze({
    products: Object.freeze([...pins.keys()]),
    matches(app, reviewId) { return !!reviewId && pins.get(app)?.reviewId === reviewId; },
    async check(app, bytes) {
      const pin = pins.get(app);
      if (!pin || !(bytes instanceof Uint8Array) || bytes.byteLength !== pin.size) throw invalid();
      const [body, review] = await Promise.all([checksum(bytes), checksum(pin.payload)]);
      if ("sha256:" + body !== pin.digest || "sha256:" + review !== pin.reviewId) throw invalid();
      return { mode: pin.mode, size: pin.size, digest: pin.digest };
    },
  });
}

export const registry = guideRegistry(release);
