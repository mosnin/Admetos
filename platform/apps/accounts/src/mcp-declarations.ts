import {
  MCP_STATELESS_VERSION, McpDestination, effectiveTools, prepareMcpBindingTools, type McpListingName, type Scope, type ToolPolicyDeclaration,
} from "@admetos/contracts";
import { clientAppMetadata } from "./apps.js";
import { machineScopes, pinned } from "./installations.js";

/** Only the public registration and an identical declaration pin. No
 * workspace identifier, installation grant, credential or subject input. */
type Source = { appId: string; metadata: string | null; tools: string | null };
type Compiled = {
  mcpUrl: string;
  mcpProtocolVersion?: typeof MCP_STATELESS_VERSION;
  agentScopes: Scope[];
  tools: ToolPolicyDeclaration[];
  registeredNames: readonly McpListingName[];
};
type Entry = { registration: string; declarations: string; bytes: number; value: Compiled };

function freeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) freeze(v);
  }
  return value;
}

/** Memoize a pure compilation for large first-party registrations.
 * Cache keys are generated from validated fields. Both on admission and
 * lookup they must equal the strings just read from the database. Never
 * retain unknown metadata, a partial pin or a previous installation.
 * Keep at most 32 products, 2,048 tools and 1 MiB of comparison text.
 * The optional, lazy binding text costs at most another half budget
 * charged at two bytes per UTF-16 code unit per isolate. */
export function declarationReader(budget = 1024 * 1024, prepareBindings = true) {
  const entries = new Map<string, Entry>();
  let bytes = 0;
  let count = 0;
  function drop(id: string) {
    const entry = entries.get(id)!;
    bytes -= entry.bytes;
    count -= entry.value.tools.length;
    entries.delete(id);
  }
  return ({ appId, metadata, tools }: Source): Compiled | undefined => {
    const cached = entries.get(appId);
    if (cached && cached.registration === metadata && cached.declarations === tools) return cached.value;
    const meta = clientAppMetadata(metadata);
    if (!meta || meta.appId !== appId || !meta.mcpUrl) return;
    const current = meta.mcpTools ?? [];
    const charge = typeof metadata === "string" && typeof tools === "string"
      ? 2 * (metadata.length + tools.length) : Infinity;
    const eligible = charge <= budget && meta.firstParty && meta.mcpProtocolVersion === MCP_STATELESS_VERSION &&
      current.length >= 8 && current.length <= 500 && McpDestination.safeParse(meta.mcpUrl).success;
    const declarations = eligible ? JSON.stringify(current) : undefined;
    // Re-parsing the same JSON with the same declaration schema is
    // redundant. The policy intersection still runs, even on equality.
    const matches = declarations !== undefined && declarations === tools;
    let selected = current;
    if (!matches) {
      const registered = new Set(current.map(t => t.name));
      selected = (pinned(tools) ?? []).filter(t => registered.has(t.name));
    }
    const value: Compiled = {
      mcpUrl: meta.mcpUrl, mcpProtocolVersion: meta.mcpProtocolVersion,
      agentScopes: machineScopes(meta.agentScopes ?? []), tools: effectiveTools(selected, current),
      registeredNames: current.map(t => t.readTicket ? { name: t.name, readTicket: t.readTicket } : t.name),
    };
    if (!matches) return value;
    const registration = JSON.stringify({ admetos: meta });
    if (registration !== metadata) return value;
    if (prepareBindings) value.tools = prepareMcpBindingTools(value.tools, charge / 2);
    if (cached) drop(appId);
    while (entries.size >= 32 || bytes + charge > budget || count + current.length > 2048) {
      drop(entries.keys().next().value!);
    }
    entries.set(appId, { registration, declarations, bytes: charge, value: freeze(value) });
    bytes += charge;
    count += current.length;
    return value;
  };
}
