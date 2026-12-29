import { mcpDigest } from "@admetos/contracts";
import { type McpDiscoveryFixture, verifyMcpDiscovery } from "./mcp-discovery.js";
import { prepareMcpGuide } from "./mcp-guide.js";

/** Product owner's isolated test environment only. Only the static file
 * goes to the client build. No factory, source, fixture or token travels
 * with it. Treat the instructions as trusted human editorial material. */
export async function prepareMcpClientGuide(fixture: McpDiscoveryFixture, options: { instructions: string }) {
  const fail = (phase: "guide" | "discovery" | "mismatch") =>
    ({ ok: false as const, approved: false as const, phase });
  try {
    // Copy everything except the trusted test factory before the first
    // await. Neither operation observes a later edit of the input object.
    const { manifest, listing, cases, timeoutMs, create } = fixture;
    const data = structuredClone({ manifest, listing, cases, timeoutMs });
    if (!Array.isArray(data.listing) && (!data.listing || typeof data.listing !== "object" ||
        Object.keys(data.listing).length !== 1 || !Object.hasOwn(data.listing, "tools"))) return fail("guide");
    const guide = await prepareMcpGuide(data.manifest, { listing: data.listing, instructions: options.instructions });
    if (!guide.ok) return fail("guide");
    const proof = await verifyMcpDiscovery({ ...data, create });
    if (!proof.ok) return fail("discovery");
    const { app, registeredBinding, listingDigest, tools, mode, size, digest } = guide.entry;
    if (app !== proof.app || registeredBinding !== proof.registeredBinding ||
        listingDigest !== proof.listingDigest || tools !== proof.tools) return fail("mismatch");
    const record = {
      ok: true, version: 1, app, registeredBinding, listingDigest, tools, pairs: proof.pairs,
      probes: proof.observations.length, discoveryDigest: await mcpDigest(["admetos.guide-discovery/v1", proof]),
      callsChecked: false, approved: false, guide: { mode, size, digest, reviewId: guide.reviewId },
    } as const;
    const serialized = JSON.stringify({ format: "admetos.client-guide/v1", record, text: guide.text }) + "\n";
    const bytes = new TextEncoder().encode(serialized);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const fileDigest = "sha256:" + Array.from(hash, b => b.toString(16).padStart(2, "0")).join("");
    return { ok: true as const, approved: false as const, record, fileDigest, bytes };
  } catch {
    return fail("guide");
  }
}
