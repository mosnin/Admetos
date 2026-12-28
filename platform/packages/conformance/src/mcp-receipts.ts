import { z } from "zod";
import {
  MCP_SELECTION_FORMAT, McpBoundary, Sha256Ref, canonicalJson, compareMcpBoundaries, mcpGraphSelection,
  mcpBoundaryApplies, mcpBoundaryBytes,
} from "@admetos/contracts";
import { parseJson } from "@admetos/sdk/mcp-wire";

// Room for the canonical envelope, two opaque ids and a client URL.
export const MCP_RECEIPT_BYTES = 544 * 1024;
const opaque = z.string().min(1).max(8192).regex(/^[^\u0000-\u001f\u007f]+$/);
const Receipt = z.strictObject({
  format: z.literal(MCP_SELECTION_FORMAT),
  organizationId: opaque,
  target: z.union([
    z.tuple([z.literal("workspace")]),
    z.tuple([z.enum(["team", "agent", "person"]), opaque]),
    z.tuple([z.enum(["key", "client"]), opaque, opaque]),
  ]),
  revision: z.int().positive(),
  updatedAt: z.int().nonnegative(),
  nonce: z.uuidv4(),
  boundary: McpBoundary,
});
export interface McpReceiptFile {
  bytes: Uint8Array;
  /** From the independent audit entry, never from the supplied file. */
  expected: string;
}

async function verify({ bytes, expected }: McpReceiptFile) {
  if (bytes.byteLength < 2 || bytes.byteLength > MCP_RECEIPT_BYTES || !Sha256Ref.safeParse(expected).success) return;
  const copy = new Uint8Array(bytes);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", copy));
  if ("sha256:" + Array.from(digest, b => b.toString(16).padStart(2, "0")).join("") !== expected) return;
  // Preserve a BOM so it fails the exact text check. Canonical equality
  // also excludes duplicate fields, suffixes and alternate encodings.
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(copy);
  const file = Receipt.parse(parseJson(text));
  const kind = file.target[0];
  if (canonicalJson(file) !== text || !mcpBoundaryApplies(kind, file.boundary) ||
      new TextEncoder().encode(JSON.stringify(file.boundary)).length > mcpBoundaryBytes(kind)) return;
  return file;
}

function counts(b: McpBoundary) {
  const apps = b.mode === "custom" ? b.apps : [];
  return {
    mode: b.mode,
    selectedApps: apps.length,
    graphReads: mcpGraphSelection(b).length,
    selectedTools: apps.reduce((n, a) => n + a.tools.length, 0),
    selectedScopes: apps.reduce((n, a) => n + a.scopes.length, 0),
    ...(b.mode === "custom" && b.readGrantLimit !== undefined ? { readGrantLimit: b.readGrantLimit } : {}),
    savedReviews: b.clients?.approved.length ?? 0,
  };
}

/** Offline comparison. Keep identifiers, timestamps, fingerprints, nonces,
 * names and file contents out of BOTH successful and failed results. */
export async function compareMcpReceipts(earlier: McpReceiptFile, later: McpReceiptFile) {
  const before = await verify(earlier).catch(() => undefined);
  if (!before) return { ok: false, problem: "invalid_earlier" } as const;
  const after = await verify(later).catch(() => undefined);
  if (!after) return { ok: false, problem: "invalid_later" } as const;
  if (before.organizationId !== after.organizationId || !before.target.every((v, i) => v === after.target[i])) {
    return { ok: false, problem: "different_target" } as const;
  }
  if (before.revision >= after.revision || before.nonce === after.nonce) {
    return { ok: false, problem: "revision_order" } as const;
  }
  const kind = after.target[0];
  return {
    ok: true,
    format: "admetos.mcp.comparison/v1",
    kind,
    before: { revision: before.revision, ...counts(before.boundary) },
    after: { revision: after.revision, ...counts(after.boundary) },
    skippedRevisions: after.revision - before.revision - 1,
    ...compareMcpBoundaries(kind, before.boundary, after.boundary),
  } as const;
}
