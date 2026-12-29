import { createHash } from "node:crypto";
const sum = data => "sha256:" + createHash("sha256").update(data).digest("hex");

// Independent frames for the offline parser. The conformance suite also
// exercises the real product factory against signed listings.
export function example(app) {
  const text = "---\nname: admetos-app-" + app + "\ndescription: Check a project record.\n---\n\n" +
    "# One authorized record\n\nCheck the approval first. Café.\n\n## Release reference\n\nCheck the live schema.\n";
  const guide = { app, digest: sum(text), listingDigest: sum("list"), mode: "table",
    registeredBinding: sum("binding"), size: Buffer.byteLength(text), tools: 2 };
  const reviewId = sum(JSON.stringify(["admetos.mcp-guide/v1", guide]));
  return {
    format: "admetos.client-guide/v1", record: {
      ok: true, version: 1, app, registeredBinding: guide.registeredBinding, listingDigest: guide.listingDigest,
      tools: 2, pairs: 2, probes: 3, discoveryDigest: sum("observations"), callsChecked: false, approved: false,
      guide: { mode: guide.mode, size: guide.size, digest: guide.digest, reviewId },
    }, text,
  };
}
