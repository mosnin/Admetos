import { z } from "zod";
import { Slug } from "./ids.js";
import { mcpDigest } from "./mcp-access.js";
import { McpReadTicket, ToolName } from "./policy.js";

/** Additional issuer-signed constraint on a product tools/list token.
 * This claim is issued from the active installation, never accepted as
 * an input to token exchange. The gateway still filters every result. */
export const McpListSelection = z.strictObject({
  v: z.literal(1),
  catalog: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  count: z.number().int().min(1).max(500),
  bits: z.string().regex(/^[A-Za-z0-9_-]{2,84}$/),
});
export type McpListSelection = z.infer<typeof McpListSelection>;

function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function unpack(view: McpListSelection) {
  const { count, bits } = view;
  const size = Math.ceil(count / 8);
  if (bits.length !== Math.ceil(size * 8 / 6)) throw Error("MCP listing size changed");
  const binary = atob(bits.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
  if (bytes.length !== size || encode(bytes) !== bits || (count % 8 && (bytes[size - 1]! >> (count % 8)))) {
    throw Error("MCP listing encoding changed");
  }
  return bytes;
}

/** A gateway can reject an inconsistent issuer response even without
 * the product's complete registration. Only the product can check its
 * local catalog and the exact selection against that catalog. */
export function mcpListSelectionSize(input: unknown) {
  const bytes = unpack(McpListSelection.parse(input));
  let total = 0;
  for (const byte of bytes) for (let v = byte; v; v &= v - 1) total++;
  if (!total) throw Error("Empty MCP listing selection");
  return total;
}

/** Preserve the existing names-only digest for unguarded products. */
export type McpListingName = string | { name: string; readTicket?: McpReadTicket };

/** Compile the complete static registration by exact local name. It is
 * independent of any installation, token, scope subset or live ACL. */
export function mcpListCatalog(app: string, registered: readonly McpListingName[]) {
  const requirements = new Map<string, McpReadTicket>();
  const names = registered.map(item => {
    if (typeof item === "string") return item;
    if (item.readTicket !== undefined) requirements.set(item.name, McpReadTicket.parse(item.readTicket));
    return item.name;
  }).sort();
  const count = names.length;
  if (!Slug.safeParse(app).success || app === "admetos" || count < 1 || count > 500 ||
      names.some((n, i) => !ToolName.safeParse(n).success || n === names[i - 1])) {
    throw Error("Invalid MCP listing catalog");
  }
  const index = new Map(names.map((name, i) => [name, i]));
  const size = Math.ceil(count / 8);
  // Keep only a resolved digest for the immutable namespace. Never hold
  // an in-flight Worker request, a selected set or a permissions decision.
  let digest: string | undefined;
  // The whole namespace must agree, even for a subset. During a
  // rolling upgrade an old names-only issuer cannot list the new service.
  const catalog = async () => digest ??= await mcpDigest(requirements.size ?
    ["admetos.mcp-list/v2", app, names.map(name => [name, requirements.get(name) ?? null])] :
    ["admetos.mcp-list/v1", app, names]);
  return {
    async issue(selected: readonly string[]): Promise<McpListSelection> {
      if (!selected.length || selected.length > count) throw Error("Invalid MCP listing selection");
      const bytes = new Uint8Array(size);
      for (const name of selected) {
        const i = index.get(name);
        if (i === undefined) throw Error("Unregistered MCP tool");
        const bit = 1 << (i & 7);
        const pos = i >> 3;
        if (bytes[pos]! & bit) throw Error("Duplicate MCP tool");
        bytes[pos] = bytes[pos]! | bit;
      }
      return { v: 1, catalog: await catalog(), count, bits: encode(bytes) };
    },
    async open(input: unknown): Promise<ReadonlySet<string>> {
      const view = McpListSelection.parse(input);
      if (view.count !== count) throw Error("MCP listing size changed");
      const bytes = unpack(view);
      if (view.catalog !== await catalog()) throw Error("MCP listing catalog changed");
      const selected = new Set<string>();
      for (let i = 0; i < count; i++) if (bytes[i >> 3]! & (1 << (i & 7))) selected.add(names[i]!);
      if (!selected.size) throw Error("Empty MCP listing selection");
      return selected;
    },
  };
}
