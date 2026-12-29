import { z } from "zod";
import { isMcpReadGroupWidth } from "./mcp-read-issuance.js";
import { Slug } from "./ids.js";
import { mcpDigest } from "./mcp-digest.js";
import { federatedToolName, splitFederatedToolName } from "./mcp.js";
import { canonicalJson, Sha256Ref, ToolName } from "./policy.js";
import { hasCredentialPrefix } from "./tokens.js";

/** One exact object for every selected tool. No defaults, predicates,
 * partial matches, wildcards, substitutions, paths or expression language. */
export const MCP_FIXED_INPUT_TOOLS = 12;
export const MCP_FIXED_INPUT_BYTES = 8 * 1024;

const Nonce = z.uuidv4().regex(/^[0-9a-f-]+$/);
export const McpFixedReadInputs = z.strictObject({
  v: z.literal(1),
  nonce: Nonce,
  // The nth hash belongs to the nth lexical federated name on the key.
  // Only the chosen hash enters any product credential.
  hashes: z.array(Sha256Ref).min(1).max(MCP_FIXED_INPUT_TOOLS).refine(a => new Set(a).size === a.length),
  /** Require the entire exact set in one conditional issuer debit. */
  issueTogether: z.literal(true).optional(),
}).refine(value => !value.issueTogether || isMcpReadGroupWidth(value.hashes.length));
export type McpFixedReadInputs = z.infer<typeof McpFixedReadInputs>;
export const McpFixedReadProof = z.strictObject({
  v: z.literal(1), nonce: Nonce, app: Slug, digest: Sha256Ref,
});
export type McpFixedReadProof = z.infer<typeof McpFixedReadProof>;

export function mcpReadInputNames(apps: readonly { app: string; tools: readonly string[] }[]) {
  return apps.flatMap(p => p.tools.map(t => federatedToolName(p.app, t))).sort();
}

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v) &&
  (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

function tool(name: string) {
  const p = splitFederatedToolName(name);
  return p && p.appId !== "admetos" && Slug.safeParse(p.appId).success && ToolName.safeParse(p.tool).success &&
    name === federatedToolName(p.appId, p.tool);
}

const field = /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/;
const forbidden = /^(?:constructor|prototype|authorization|auth|cookie|setcookie|secret|password|passphrase|privatekey|apikey|accesskey|bearer|token|accesstoken|refreshtoken|credentials?|signature|idempotencykey)$/i;

/** Permit compact JSON selectors only. Do not display an arbitrary
 * untrusted document back to the signer. Designated credential fields and
 * known prefixes are rejected. This cannot detect all sensitive data. */
function literal(value: unknown) {
  let nodes = 0;
  function visit(v: unknown, level: number): boolean {
    if (++nodes > 128 || level > 5) return false;
    if (v === null || typeof v === "boolean") return true;
    if (typeof v === "number") return Number.isSafeInteger(v) && !Object.is(v, -0);
    if (typeof v === "string") return v.length <= 512 && v.normalize("NFC") === v &&
      !/[\p{C}\p{Zl}\p{Zp}]/u.test(v) && !hasCredentialPrefix(v) && !/^\s*(?:basic|bearer)\s/i.test(v);
    if (Array.isArray(v)) {
      if (v.length > 32 || Object.keys(v).length !== v.length) return false;
      for (let i = 0; i < v.length; i++) if (!Object.hasOwn(v, i) || !visit(v[i], level + 1)) return false;
      return true;
    }
    if (!object(v)) return false;
    const keys = Object.keys(v);
    return keys.length <= 32 && keys.every(k => field.test(k) && !forbidden.test(k.replace(/[_.-]/g, "")) && visit(v[k], level + 1));
  }
  return object(value) && visit(value, 0) && new TextEncoder().encode(canonicalJson(value)).length <= MCP_FIXED_INPUT_BYTES;
}

/** Strip only JSON whitespace outside quotes. Exact JSON.stringify
 * round-trip also rejects duplicate keys, alternative escapes, exponent
 * notation, rounded numbers and negative zero. Bound nesting before walking. */
function compact(text: string) {
  let depth = 0, quoted = false, out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') quoted = !quoted;
    if (!quoted) {
      if (" \r\n\t".includes(c)) continue;
      if (c === "[" || c === "{") depth++;
      if (c === "]" || c === "}") depth--;
      if (depth < 0 || depth > 7) return;
    }
    out += c;
    if (quoted && c === "\\") out += text[++i] ?? "";
  }
  return quoted || depth ? undefined : out;
}

export type McpReadInputs = Record<string, Record<string, unknown>>;

export function parseMcpReadInputs(text: string, names: readonly string[]): McpReadInputs | undefined {
  if (typeof text !== "string" || text.length < 2 || text.length > MCP_FIXED_INPUT_BYTES ||
      !Array.isArray(names) || !names.length || names.length > MCP_FIXED_INPUT_TOOLS ||
      new TextEncoder().encode(text).length > MCP_FIXED_INPUT_BYTES) return;
  try {
    const packed = compact(text);
    if (!packed) return;
    const data: unknown = JSON.parse(text);
    if (!object(data) || Object.keys(data).length !== names.length || new Set(names).size !== names.length ||
        !names.every(n => typeof n === "string" && tool(n) && Object.hasOwn(data, n) && literal(data[n])) ||
        JSON.stringify(data) !== packed) return;
    return data as McpReadInputs;
  } catch { return; }
}

/** For one product verifier. The signed full call binding still covers
 * transport metadata, the complete arguments and the current receipt. */
export async function mcpFixedReadProof(nonce: string, app: string, name: string, args: unknown): Promise<McpFixedReadProof | undefined> {
  if (!Nonce.safeParse(nonce).success || !Slug.safeParse(app).success ||
      !ToolName.safeParse(name).success || !literal(args)) return;
  const digest = await mcpDigest(["admetos.fixed-read-input/v1", nonce, app, name, args]);
  return { v: 1, nonce, app, digest };
}

export async function mcpFixedReadInputs(text: string, names: readonly string[], nonce: string,
  issueTogether?: true): Promise<McpFixedReadInputs | undefined> {
  if (issueTogether !== undefined && (issueTogether !== true || !isMcpReadGroupWidth(names.length))) return;
  const inputs = parseMcpReadInputs(text, names);
  if (!inputs) return;
  const proofs = await Promise.all([...names].sort().map(n => {
    const { appId, tool } = splitFederatedToolName(n)!;
    return mcpFixedReadProof(nonce, appId, tool, inputs[n]);
  }));
  const result = McpFixedReadInputs.safeParse({ v: 1, nonce, hashes: proofs.map(p => p?.digest), ...(issueTogether && { issueTogether }) });
  return result.success ? result.data : undefined;
}
