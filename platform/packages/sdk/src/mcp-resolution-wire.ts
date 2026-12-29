import { base64url } from "jose";
import {
  MCP_DISCOVERY_WIDTH, MCP_READ_RESOLUTION_BYTES, McpReadResolutionEnvelope, McpTicketResolutionEnvelope, type ToolPolicyDeclaration,
} from "@admetos/contracts";

const size = (s: string) => new TextEncoder().encode(s).length;
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const jwt = (t: string) => t.length <= 16384 && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(t);
const invalid = () => new Error("Invalid private MCP read resolution");
export const MAX_RESOLUTION_WIRE = 4 * Math.ceil(MCP_READ_RESOLUTION_BYTES / 3);

/** Intern only exact policy declarations with the name removed. Rows
 * point directly at the first copy in this product. No cross-product,
 * chained, forward, secret or caller-controlled content references. */
function pack(tools: ToolPolicyDeclaration[]) {
  const first = new Map<string, number>();
  return tools.map(({ name, ...declaration }, i) => {
    const key = JSON.stringify(declaration);
    const at = first.get(key);
    if (at !== undefined) return [name, at];
    first.set(key, i);
    return [name, declaration];
  });
}

/** The typed OAuth result is opaque and never accepted for presentation.
 * JWTs already have a URL-safe alphabet. Keep them out of the dictionary
 * and avoid a second base64 expansion. The separator cannot occur in
 * either component. */
export function encodeMcpReadResolution(value: unknown): string {
  return encode(McpReadResolutionEnvelope.parse(value));
}

export function encodeMcpTicketResolution(value: unknown): string {
  return encode(McpTicketResolutionEnvelope.parse(value));
}

function encode(envelope: McpReadResolutionEnvelope | McpTicketResolutionEnvelope) {
  if (size(JSON.stringify(envelope)) > MCP_READ_RESOLUTION_BYTES) throw invalid();
  const tokens: string[] = [];
  const entries = envelope.entries.map(({ product, scope, access_token }) => {
    if (!jwt(access_token)) throw invalid();
    tokens.push(access_token);
    return { product: { ...product, tools: pack(product.tools) }, scope };
  });
  return [base64url.encode(JSON.stringify({ ...envelope, entries })), ...tokens].join("~");
}

export function openResolution(value: string, parse: (s: string) => unknown) {
  return McpReadResolutionEnvelope.parse(unpack(value, parse));
}

export function openTicketResolution(value: string, parse: (s: string) => unknown) {
  return McpTicketResolutionEnvelope.parse(unpack(value, parse));
}

function unpack(value: string, parse: (s: string) => unknown) {
  if (value.length > MAX_RESOLUTION_WIRE) throw invalid();
  const [header, ...tokens] = value.split("~", MCP_DISCOVERY_WIDTH + 2);
  if (!header || !/^[A-Za-z0-9_-]+$/.test(header) || tokens.length > MCP_DISCOVERY_WIDTH || !tokens.every(jwt)) throw invalid();
  const bytes = base64url.decode(header);
  if (bytes.length > MCP_READ_RESOLUTION_BYTES) throw invalid();
  const wire = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const body = parse(wire);
  if (!object(body) || !Array.isArray(body.entries) || body.entries.length !== tokens.length ||
      JSON.stringify(body) !== wire) throw invalid();

  // Charge the exact expanded UTF-8 size before materializing a single
  // repeated subtree in a schema validator. For a nonempty object D,
  // [N,D] becomes {"name":N,...D}, five additional ASCII bytes. A
  // reference replaces its integer with the byte size of the same D.
  let remaining = MCP_READ_RESOLUTION_BYTES - bytes.length;
  const entries = body.entries.map((entry: unknown, i: number) => {
    if (!object(entry) || "access_token" in entry || !object(entry.product)) throw invalid();
    const product = entry.product;
    const raw = product.tools;
    if (!Array.isArray(raw) || !raw.length || raw.length > 500) throw invalid();
    remaining -= ',"access_token":""'.length + tokens[i]!.length;
    const dictionary = new Map<number, { value: Record<string, unknown>; bytes: number }>();
    const tools = raw.map((row: unknown, index: number) => {
      if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== "string") throw invalid();
      const [name, shape] = row;
      remaining -= 5;
      if (Number.isSafeInteger(shape)) {
        const ref = dictionary.get(shape);
        if (!ref) throw invalid();
        remaining -= ref.bytes - String(shape).length;
        if (remaining < 0) throw invalid();
        return { name, ...ref.value };
      }
      if (remaining < 0 || !object(shape) || "name" in shape || !("effect" in shape)) throw invalid();
      dictionary.set(index, { value: shape, bytes: size(JSON.stringify(shape)) });
      return { name, ...shape };
    });
    return { ...entry, product: { ...product, tools }, access_token: tokens[i] };
  });
  return { ...body, entries };
}
