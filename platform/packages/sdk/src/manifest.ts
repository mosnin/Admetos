import { AppManifest, MANIFEST_WELL_KNOWN_PATH, manifestProblems } from "@admetos/contracts";
import { privateAddress, privateJson } from "./private-json.js";
import { checkWebhookEndpoint } from "./ssrf.js";
import { parseJson } from "./wire-json.js";

/** The same body limit as Accounts' operator import. */
export const MANIFEST_DOCUMENT_BYTES = 64 * 1024;

export type ManifestResult = { ok: true; manifest: AppManifest } | { ok: false; problems: string[] };

export function checkManifest(input: unknown): ManifestResult {
  const parsed = AppManifest.safeParse(input);
  if (!parsed.success) {
    return { ok: false, problems: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`) };
  }
  const problems = manifestProblems(parsed.data);
  return problems.length ? { ok: false, problems } : { ok: true, manifest: parsed.data };
}

/** Decode JSON with the same size, depth and duplicate member limits at all import paths. */
export function parseManifestDocument(text: string): unknown {
  if (typeof text !== "string" || text.length > MANIFEST_DOCUMENT_BYTES ||
      new TextEncoder().encode(text).length > MANIFEST_DOCUMENT_BYTES) throw new TypeError("Manifest exceeds 64 KiB");
  return parseJson(text);
}

/** Validate a UTF-8 manifest without accepting ambiguous duplicate fields. */
export function readManifest(text: string): ManifestResult {
  return checkManifest(parseManifestDocument(text));
}

function address(input: string): URL {
  const check = checkWebhookEndpoint(input);
  if (!check.ok || check.url.port || input.includes("?")) throw new TypeError("Expected a public HTTPS manifest URL");
  return privateAddress(input);
}

/**
 * Fetch one explicit manifest document. Use a trusted service address or
 * inject a transport that connects to a checked public address. A hostname
 * check alone cannot constrain DNS. The Node CLI supplies a pinned transport.
 */
export async function fetchManifestAt(target: string, doFetch: typeof fetch = fetch): Promise<ManifestResult> {
  const { status, data } = await privateJson(doFetch, address(target).href, {
    headers: { accept: "application/json" }, redirect: "error",
  }, MANIFEST_DOCUMENT_BYTES, 5_000);
  if (status !== 200) return { ok: false, problems: [`Manifest request returned ${status}`] };
  return checkManifest(data);
}

/** Discover the well-known document at a trusted app origin. See `fetchManifestAt` for DNS requirements. */
export async function fetchManifest(origin: string, doFetch: typeof fetch = fetch): Promise<ManifestResult> {
  return fetchManifestAt(new URL(MANIFEST_WELL_KNOWN_PATH, address(origin)).href, doFetch);
}
