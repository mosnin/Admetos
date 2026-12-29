/**
 * Bind an existing product's own read functions to a reviewed MCP pilot.
 * The gateway identity selects a live local grant. Only the narrower local
 * context reaches the read. Product storage owns the record checks.
 */
import { z } from "zod";
import {
  AGENT_ROLE, MemberRole, MembershipVersion, McpDestination, Slug, ToolName,
  admitsTool, nativeMcpName,
} from "@admetos/contracts";
import {
  bindMcpReadCatalog, createMcpProduct, defineMcpRead,
  type McpPrincipal, type McpRequestOptions, type McpReadBindings, type McpReadHandler,
} from "./mcp.js";

// Identifiers are compared verbatim. Never make a database miss into a
// match by trimming, coercing, decoding, case folding or concatenating.
const id = z.string().min(1).max(256).refine(s => s.trim() === s && !/[\u0000-\u001f\u007f]/u.test(s));
const coordinates = {
  issuer: McpDestination, appId: Slug, orgId: id, subject: id, clientId: id,
};
const lookupKey = z.strictObject({ ...coordinates, kind: z.enum(["person", "agent"]) });
export type McpLocalKey = Readonly<z.infer<typeof lookupKey>>;
const local = { workspaceId: id, actorId: id, grantId: id, revision: id };
const grant = {
  ...coordinates, ...local, active: z.literal(true),
  tools: z.array(ToolName).min(1).max(500).refine(items => new Set(items).size === items.length),
};
const active = z.discriminatedUnion("kind", [
  z.strictObject({
    ...grant, kind: z.literal("person"), role: MemberRole,
    membershipVersion: MembershipVersion.nullable(),
  }),
  z.strictObject({ ...grant, kind: z.literal("agent"), role: z.literal(AGENT_ROLE) }),
]);
type Immutable<T> = T extends { tools: string[] } ? Readonly<Omit<T, "tools"> & { tools: readonly string[] }> : never;
/** A current, explicit link from the product's authoritative store.
 * Return null for missing, inactive, ambiguous or unreadable links.
 * Revision must change on any principal, grant or policy change. */
export type McpLocalGrant = Immutable<z.infer<typeof active>>;
const source = z.strictObject({ ...local, tool: ToolName, granted: z.literal(true) });
/** Project this from the same authorized read snapshot as the data. */
export type McpReadSource = Readonly<z.infer<typeof source>>;
export type McpLocalContext = Readonly<Omit<McpReadSource, "granted"> & { signal: AbortSignal } & (
  { kind: "person"; role: MemberRole } | { kind: "agent"; role: typeof AGENT_ROLE }
)>;

type LocalRead<I extends z.ZodObject, O extends z.ZodObject> = {
  name: string;
  description: string;
  input: I;
  output: O;
  /** Product-specific object and input check before execution. The query
   * receives the exact same parsed value, including any schema defaults. */
  authorize(context: McpLocalContext, args: Readonly<z.output<I>>): boolean | Promise<boolean>;
  /** Enforce the current link, tool grant and all object ACLs inside the
   * query. Derive source from the joined rows. Return null on denial. */
  query(context: McpLocalContext, args: Readonly<z.output<I>>): Promise<{ source: McpReadSource; value: z.input<O> } | null>;
};

const marker = Symbol("admetos.mcp.local");
export interface McpLocalRead { readonly [marker]: true }
type Authorized = { context: McpLocalContext; args: Readonly<Record<string, unknown>> };
type Pending = WeakMap<McpPrincipal, Authorized>;
type Impl = {
  name: string;
  allow(checked: Authorized): Promise<boolean>;
  compile(map?: Pending): McpReadHandler;
};
const definitions = new WeakMap<McpLocalRead, Impl>();
const denied = () => new Error("Local read unavailable");

export function defineMcpLocalRead<I extends z.ZodObject, O extends z.ZodObject>(
  def: LocalRead<I, O>,
): McpLocalRead {
  const { name, description, input, output, authorize, query } = def;
  ToolName.parse(name);
  if (typeof authorize !== "function" || typeof query !== "function" || "policy" in def || "execute" in def || "supportsIfMatch" in def) {
    throw new TypeError("Expected a local read query without policy or write controls");
  }
  const key = Object.freeze({ [marker]: true as const });
  definitions.set(key, {
    name,
    // The SDK compiles this exact input and definition together. The
    // loader checks declaration identity before forwarding parsed values.
    allow: async ({ context, args }) => await authorize(context, args as z.output<I>) === true,
    compile: map => defineMcpRead({
      description, input, output,
      async execute({ principal, signal }, args) {
        const item = map?.get(principal);
        if (!map || !item || !map.delete(principal)) throw denied();
        const ctx = item.context;
        if (ctx.signal !== signal || ctx.tool !== name || item.args !== args) throw denied();
        signal.throwIfAborted();
        const result = await query(ctx, args);
        signal.throwIfAborted();
        if (!result) throw denied();
        const row = source.safeParse(result.source).data;
        if (!row || row.tool !== name || row.grantId !== ctx.grantId || row.revision !== ctx.revision ||
            row.workspaceId !== ctx.workspaceId || row.actorId !== ctx.actorId) throw denied();
        return result.value;
      },
    }),
  });
  return key;
}

const rank = { member: 0, admin: 1, owner: 2 } as const;
function reduced(p: McpPrincipal, row: McpLocalGrant) {
  if (p.kind !== row.kind) return;
  if (row.kind === "agent") {
    if (p.org.role !== AGENT_ROLE || p.org.membershipVersion !== undefined) return;
    return { kind: row.kind, role: row.role };
  }
  if (row.membershipVersion !== (p.org.membershipVersion ?? null)) return;
  const role = MemberRole.safeParse(p.org.role).data;
  if (role) return { kind: row.kind, role: rank[role] < rank[row.role] ? role : row.role };
}

/** Optional hint for joining an exact object ACL to the grant lookup.
 * This is sensitive input, never an authorization or an audit field.
 * The local tool and parsed argument object are the ones passed to the
 * separate authorize and query methods. Never available on listings. */
export type McpLocalReadTarget = Readonly<{
  tool: string;
  arguments: Readonly<Record<string, unknown>>;
}>;

export interface McpReadAdapterOptions {
  manifest: unknown;
  readonly includeReadTarget?: true;
  lookup(key: McpLocalKey, signal: AbortSignal, target?: McpLocalReadTarget): Promise<McpLocalGrant | null>;
}

/** Build a fixed single-product adapter. Preview bindings can render
 * schemas but cannot execute. Each open service has a private handoff
 * between its permission check and the corresponding typed read. */
export function createMcpReadAdapter(options: { appId: string; url: string; reads: readonly McpLocalRead[] }) {
  const { appId, url, reads } = options;
  Slug.parse(appId);
  McpDestination.parse(url);
  if (!Array.isArray(reads) || !reads.length || reads.length > 500 || appId === "admetos") throw new TypeError("Invalid read adapter");
  const names = new Map<string, Impl>();
  const implementations = Array.from(reads, read => {
    const entry = definitions.get(read);
    if (!entry || !nativeMcpName(appId, entry.name) || names.has(entry.name)) throw new TypeError("Invalid or duplicate local read");
    names.set(entry.name, entry);
    return entry;
  });
  const bind = (map?: Pending): McpReadBindings => Object.freeze(Object.fromEntries(
    implementations.map(t => [t.name, t.compile(map)]),
  ));

  function connect(options: McpReadAdapterOptions): Pick<McpRequestOptions, "catalog" | "loadAuthorization"> & { readonly includeReadContext: true } {
    const { manifest, lookup } = options;
    const include = Object.hasOwn(options, "includeReadTarget") && options.includeReadTarget === true;
    const pending: Pending = new WeakMap();
    const catalog = bindMcpReadCatalog(manifest, bind(pending));
    if (catalog.appId !== appId || catalog.mcp.url !== url || typeof lookup !== "function") {
      throw new Error("Mismatched local service");
    }
    const declared = new Set(catalog.tools.map(t => t.declaration));
    const loadAuthorization: McpRequestOptions["loadAuthorization"] =
      async (principal, { purpose, signal, service, validated, readTool }) => {
        if (!service || service.appId !== appId || service.url !== url ||
            (purpose !== "list" && purpose !== "call") || (purpose === "call" && !validated)) return null;
        const key = lookupKey.safeParse({
          issuer: service.issuer, appId, orgId: principal.org.id, kind: principal.kind,
          subject: principal.id, clientId: principal.clientId,
        }).data;
        if (!key) return null;
        let target: McpLocalReadTarget | undefined;
        if (include && purpose === "call") {
          if (!validated || !Object.isFrozen(validated) || !readTool || !names.has(readTool)) return null;
          target = Object.freeze({ tool: readTool, arguments: validated });
        }
        const fixed = Object.freeze(key);
        const match = target ? await lookup(fixed, signal, target) : await lookup(fixed, signal);
        const row = active.safeParse(match).data;
        signal.throwIfAborted();
        if (!row || row.issuer !== key.issuer || row.appId !== key.appId || row.orgId !== key.orgId ||
            row.clientId !== key.clientId || row.kind !== key.kind || row.subject !== key.subject) return null;
        const identity = reduced(principal, row);
        if (!identity || row.tools.some(t => !names.has(t))) return null;
        const granted = new Set(row.tools);
        return async action => {
          const tool = action.tool.name;
          if (!declared.has(action.tool) || action.purpose !== purpose || action.signal !== signal || !granted.has(tool) ||
              !admitsTool(action.tool, principal.scopes, identity.kind, identity.role)) return false;
          if (purpose === "call") {
            // The verifier constructs a fresh frozen principal object per
            // request. A second request, even with the same signed claims,
            // cannot select this entry. Consume before entering product code.
            if (!validated || pending.has(principal) || (target && target.tool !== tool)) return false;
            const context = Object.freeze({
              ...identity, tool, workspaceId: row.workspaceId, actorId: row.actorId,
              grantId: row.grantId, revision: row.revision, signal,
            });
            const item = { context, args: validated };
            if (!await names.get(tool)!.allow(item)) return false;
            signal.throwIfAborted();
            pending.set(principal, item);
          }
          return true;
        };
      };
    return Object.freeze({ catalog, loadAuthorization, includeReadContext: true });
  }

  function open(options: McpReadAdapterOptions & Pick<McpRequestOptions, "issuer" | "version" | "jwks" | "redemptions">) {
    const { issuer, version, jwks, redemptions } = options;
    const connected = connect(options);
    const product = createMcpProduct({ ...connected, issuer, version, jwks, redemptions });
    return Object.freeze({ catalog: connected.catalog, ...product });
  }
  return Object.freeze({ bindings: bind(), connect, open });
}
