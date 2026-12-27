import { describe, expect, it } from "vitest";
import { formatMcpCheck, readToolsFromManifest, runMcpCheck } from "@admetos/mcp-check";
import { ADA, ORG_A, manifest, world } from "./harness.js";
import { CSV } from "./review-kit.js";

/**
 * Candor's MCP endpoint under MCPJam (docs/testing/mcp.md), in process:
 * the real app with Drive, billing and Accounts faked at their ports. The
 * tool surface is committed in `test/mcp-surface.json`;
 * `MCP_CHECK_UPDATE=1` rewrites it, and any other change fails here.
 */

describe("Candor under MCPJam", () => {
  it("passes the MCP check", { timeout: 60_000 }, async () => {
    const w = await world();
    const f = w.drive.add({ org: ORG_A });
    const ev = (await w.call("POST", "/v1/evidence", await w.personToken(ADA, "admin"), { driveUrn: w.drive.urn(f), title: "Pen test letter", tier: "nda" })).body.evidence;
    const q = w.drive.add({ org: ORG_A, data: CSV, mediaType: "text/csv" });
    const review = (await w.call("POST", "/v1/reviews", await w.personToken(ADA, "admin"), { sourceDriveUrn: w.drive.urn(q) })).body.review;
    const handler = ((input: RequestInfo | URL, init?: RequestInit) => w.app.request(new Request(input, init))) as typeof fetch;
    const report = await runMcpCheck({
      name: "candor",
      target: { url: "https://candor.sh/mcp", fetch: handler, token: await w.personToken(ADA, "admin") },
      readTools: readToolsFromManifest(manifest as Parameters<typeof readToolsFromManifest>[0]),
      fixtures: {
        evidence_get: { evidence: ev.urn },
        review_get: { review: review.urn },
        answers_search: { query: "Is customer data encrypted at rest?" },
      },
      snapshot: { path: new URL("./mcp-surface.json", import.meta.url).pathname },
      // Candor's line is the scope: an agent token without drive:app is refused.
      auth: { forbidden: { token: await w.agentToken(undefined, ORG_A, "org:read"), why: "an agent token without drive:app" } },
    });
    expect(report.failures, formatMcpCheck(report)).toEqual([]);
  });
});
