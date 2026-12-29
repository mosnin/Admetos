import { base64url } from "jose";
import {
  MCP_GROUP_GRANTS_RESPONSE_BYTES, MCP_READ_GROUP_LIMIT, McpGroupGrantsEnvelope, canonicalJson,
} from "@admetos/contracts";

const invalid = () => new Error("Invalid private MCP read grants");
const maxHeader = 12 * 1024;
const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** RFC 8693 private result. Encode only the metadata and preserve one
 * segment per slot. A refused slot has null scope AND an empty segment.
 * Neither JWTs nor base64url metadata can contain the separator. */
export function encodeMcpGroupGrants(value: unknown): string {
  const row = McpGroupGrantsEnvelope.parse(value);
  const entries = row.entries.map(e => e?.scope ?? null);
  const header = base64url.encode(canonicalJson({ ...row, entries }));
  if (header.length > maxHeader) throw invalid();
  return [header, ...row.entries.map(e => e?.access_token ?? "")].join("~");
}

export function openGroupGrants(value: string, parse: (s: string) => unknown): McpGroupGrantsEnvelope {
  if (value.length > MCP_GROUP_GRANTS_RESPONSE_BYTES) throw invalid();
  const [header, ...tokens] = value.split("~", MCP_READ_GROUP_LIMIT + 2);
  if (!header || tokens.length < 2 || tokens.length > MCP_READ_GROUP_LIMIT || header.length > maxHeader ||
      !/^[A-Za-z0-9_-]+$/.test(header)) throw invalid();
  const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(base64url.decode(header));
  const row = parse(raw);
  if (!isRecord(row) || !Array.isArray(row.entries) || row.entries.length !== tokens.length ||
      base64url.encode(canonicalJson(row)) !== header) throw invalid();
  const entries = row.entries.map((scope, i) => {
    const access_token = tokens[i]!;
    if (scope === null && !access_token) return null;
    if (!access_token || typeof scope !== "string") throw invalid();
    return { scope, access_token };
  });
  return McpGroupGrantsEnvelope.parse({ ...row, entries });
}
