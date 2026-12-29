import { MCP_ACCESS_VERSION, MCP_CATALOG_PAGE_BYTES, MCP_CATALOG_PAGE_SIZE, MCP_STATELESS_VERSION } from "@admetos/contracts";
import { packDeclarations, unpackDeclarations } from "./mcp-declaration-wire.js";

/** Private Accounts binding only. An old issuer may choose ordinary
 * JSON from the same Accept header. Never issue a retry for a bad frame. */
export const MCP_DIRECTORY_TYPE = "application/vnd.admetos.mcp-directory.v1+json";
export const MCP_DIRECTORY_ACCEPT = MCP_DIRECTORY_TYPE + ", application/json;q=0.9";
const version = 1;
const framing = 4; // [1,B] adds four ASCII bytes to the inner body B.
const minimum = 128;
const encoder = new TextEncoder();
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const invalid = () => new Error("Invalid private MCP directory");

function table(body: unknown) {
  if (!object(body) || body.accessVersion !== MCP_ACCESS_VERSION ||
      Object.hasOwn(body, "apps") === Object.hasOwn(body, "entries") || body.view === "browse") return;
  const key = Object.hasOwn(body, "apps") ? "apps" : "entries";
  const rows = body[key];
  if (!Array.isArray(rows) || !rows.length || rows.length > MCP_CATALOG_PAGE_SIZE) return;
  return { body, key, rows };
}

/** The source is an already authorized issuer response. No request
 * fields or mutable dictionary survive this call. The ordinary size is
 * checked separately so packing cannot turn an oversized grant into a
 * usable one. Preserve sparse positions, order and grant fields in full. */
export function encodeMcpDirectory(value: unknown) {
  const original = encoder.encode(JSON.stringify(value));
  const plain = { bytes: original, contentType: "application/json", expanded: original.length };
  if (original.length < 512 || original.length > MCP_CATALOG_PAGE_BYTES) return plain;
  const source = table(value);
  if (!source) return plain;
  const { rows, body, key } = source;
  const result = [];
  for (const row of rows) {
    if (!object(row)) return plain;
    if (key === "entries" && Object.keys(row).length === 1 && typeof row.id === "string") {
      result.push(row);
      continue;
    }
    if (row.protocolVersion !== MCP_STATELESS_VERSION || !Array.isArray(row.tools) ||
        !row.tools.length || row.tools.length > 500 || !row.tools.every(t => object(t) &&
          typeof t.name === "string" && typeof t.effect === "string" && object(t.access) &&
          Array.isArray(t.access.principals) && t.access.principals.length)) return plain;
    result.push({ ...row, tools: packDeclarations(row.tools) });
  }
  const bytes = encoder.encode(JSON.stringify([version, { ...body, [key]: result }]));
  return bytes.length + minimum <= original.length ? { bytes, contentType: MCP_DIRECTORY_TYPE, expanded: original.length } : plain;
}

/** Decode transport only. The gateway still validates the workspace,
 * request binding, pages, scopes, policy declarations and route. */
export function openDirectory(text: string, length: number, parse: (s: string) => unknown) {
  if (!Number.isSafeInteger(length) || length > MCP_CATALOG_PAGE_BYTES || length < framing ||
      text.length > length || encoder.encode(text).length !== length) throw invalid();
  const frame = parse(text);
  if (!Array.isArray(frame) || frame.length !== 2 || frame[0] !== version || JSON.stringify(frame) !== text) throw invalid();
  const source = table(frame[1]);
  if (!source) throw invalid();
  const { rows, body, key } = source;
  const budget = { remaining: MCP_CATALOG_PAGE_BYTES - length + framing };
  const entries = rows.map((row: unknown) => {
    if (!object(row)) throw invalid();
    if (key === "entries" && Object.keys(row).length === 1 && typeof row.id === "string") return row;
    if (row.protocolVersion !== MCP_STATELESS_VERSION) throw invalid();
    const tools = unpackDeclarations(row.tools, budget, invalid);
    return { ...row, tools };
  });
  const expanded = MCP_CATALOG_PAGE_BYTES - budget.remaining;
  if (expanded < 512 || length + minimum > expanded) throw invalid();
  return { body: { ...body, [key]: entries }, expanded };
}
