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
  type McpAuthorization, type McpPrincipal, type McpRequestOptions, type McpReadBindings, type McpReadHandler,
} from "./mcp.js";

// Identifiers are compared verbatim. Never make a database miss into a
// match by trimming, coercing, decoding, case folding or concatenating.
// Match Python's Unicode whitespace at the boundaries too. In Unicode
// mode the surrogate range rejects lone units while allowing valid pairs.
const id = z.string().min(1).refine(s =>
  s.length <= 256 && s.trim() === s && !/^\u0085|\u0085$|[\u0000-\u001f\u007f\ud800-\udfff]/u.test(s));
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
const floor = z.union([MemberRole, z.literal(AGENT_ROLE)]);
const recordCheck = z.strictObject({ tool: ToolName, recordId: id, minimumRole: floor, granted: z.literal(true) });
const source = z.strictObject({
  ...local, tool: ToolName, granted: z.literal(true),
  recordId: id.optional(), minimumRole: floor.optional(),
});
/** Only the declared string identifier crosses into the joined lookup. */
export type McpRecordTarget = Readonly<{ tool: string; recordId: string }>;
/** Derive all fields from the same live link and object permission. */
export type McpRecordGrant = Readonly<z.infer<typeof recordCheck> & { grant: McpLocalGrant }>;
const joined = recordCheck.extend({ grant: active });
/** Project this from the same authorized read snapshot as the data. */
export type McpReadSource = Readonly<z.infer<typeof source>>;
export type McpLocalContext = Readonly<Omit<McpReadSource, "granted" | "recordId" | "minimumRole"> & { signal: AbortSignal } & (
  { kind: "person"; role: MemberRole } | { kind: "agent"; role: typeof AGENT_ROLE }
)>;

type LocalRead<I extends z.ZodObject, O extends z.ZodObject> = {
  name: string;
  description: string;
  input: I;
  output: O;
  /** Select a required string ID for an exact record lookup. Requires
   * lookupRecord and matching recordId and minimumRole on the final row. */
  recordIdField?: string;
  /** Product-specific object and input check before execution. The query
   * receives the exact same parsed value, including any schema defaults. */
  authorize(context: McpLocalContext, args: Readonly<z.output<I>>): boolean | Promise<boolean>;
  /** Enforce the current link, tool grant and all object ACLs inside the
   * query. Derive source from the joined rows. Return null on denial. */
  query(context: McpLocalContext, args: Readonly<z.output<I>>): Promise<{ source: McpReadSource; value: z.input<O> } | null>;
};

const marker = Symbol("admetos.mcp.local");
export interface McpLocalRead { readonly [marker]: true }
type RecordCheck = Readonly<z.infer<typeof recordCheck>>;
type Authorized = { context: McpLocalContext; args: Readonly<Record<string, unknown>>; check?: RecordCheck };
type Pending = WeakMap<McpPrincipal, Authorized>;
type Impl = {
  name: string;
  recordIdField?: string;
  allow(checked: Authorized): Promise<boolean>;
  compile(map?: Pending): McpReadHandler;
};
const definitions = new WeakMap<McpLocalRead, Impl>();
const denied = () => new Error("Local read unavailable");

export function defineMcpLocalRead<I extends z.ZodObject, O extends z.ZodObject>(
  def: LocalRead<I, O>,
): McpLocalRead {
  const { name, description, input, output, authorize, query, recordIdField } = def;
  ToolName.parse(name);
  if (typeof authorize !== "function" || typeof query !== "function" || "policy" in def || "execute" in def || "supportsIfMatch" in def) {
    throw new TypeError("Expected a local read query without policy or write controls");
  }
  if (recordIdField !== undefined && (typeof recordIdField !== "string" ||
      !/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(recordIdField) ||
      !Object.hasOwn(input.shape, recordIdField) || input.shape[recordIdField]?.type !== "string")) {
    throw new TypeError("Select a required string record ID from the input");
  }
  const key = Object.freeze({ [marker]: true as const });
  definitions.set(key, {
    name, recordIdField,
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
            row.recordId !== item.check?.recordId || row.minimumRole !== item.check?.minimumRole ||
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
  /** Replaces lookup only for reads declaring recordIdField. Never used
   * on a listing. An absent match is final. Keep authorize and query. */
  lookupRecord?(key: McpLocalKey, signal: AbortSignal, target: McpRecordTarget): Promise<McpRecordGrant | null>;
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
    const { manifest, lookup, lookupRecord } = options;
    const include = Object.hasOwn(options, "includeReadTarget") && options.includeReadTarget === true;
    const records = implementations.some(t => t.recordIdField !== undefined);
    if (records ? include || typeof lookupRecord !== "function" : lookupRecord !== undefined) {
      throw new TypeError("Match record ID fields to one dedicated record lookup without includeReadTarget");
    }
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
        const fixed = Object.freeze(key);
        const decide = (row: McpLocalGrant | undefined, check?: RecordCheck) => {
          signal.throwIfAborted();
          if (!row || row.issuer !== key.issuer || row.appId !== key.appId || row.orgId !== key.orgId ||
              row.clientId !== key.clientId || row.kind !== key.kind || row.subject !== key.subject) return null;
          const identity = reduced(principal, row);
          if (!identity || row.tools.some(t => !names.has(t))) return null;
          if (check && (identity.kind === "agent" ? check.minimumRole !== AGENT_ROLE :
              check.minimumRole === AGENT_ROLE || rank[identity.role] < rank[check.minimumRole])) return null;
          const granted = new Set(row.tools);
          return async (action: McpAuthorization) => {
            const tool = action.tool.name;
            if (!declared.has(action.tool) || action.purpose !== purpose || action.signal !== signal || !granted.has(tool) ||
                !admitsTool(action.tool, principal.scopes, identity.kind, identity.role)) return false;
            if (purpose === "call") {
              // The verifier constructs a fresh frozen principal object per
              // request. A second request, even with the same signed claims,
              // cannot select this entry. Consume before entering product code.
              if (!validated || pending.has(principal) || ((include || records) && readTool !== tool)) return false;
              const context = Object.freeze({
                ...identity, tool, workspaceId: row.workspaceId, actorId: row.actorId,
                grantId: row.grantId, revision: row.revision, signal,
              });
              const item = { context, args: validated, check };
              if (!await names.get(tool)!.allow(item)) return false;
              signal.throwIfAborted();
              pending.set(principal, item);
            }
            return true;
          };
        };

        if ((include || records) && purpose === "call") {
          if (!validated || !Object.isFrozen(validated) || !readTool || !names.has(readTool)) return null;
          const field = names.get(readTool)!.recordIdField;
          if (field) {
            if (!lookupRecord || !Object.hasOwn(validated, field)) return null;
            const recordId = id.safeParse(validated[field]).data;
            if (!recordId) return null;
            // Check the exact signed value before a schema default, coercion
            // or normalizer can select another object in the product.
            return async action => {
              if (!declared.has(action.tool) || action.tool.name !== readTool || action.signal !== signal ||
                  action.purpose !== "call" || !action.args || !Object.hasOwn(action.args, field) ||
                  action.args[field] !== recordId || pending.has(principal)) return false;
              signal.throwIfAborted();
              const target = Object.freeze({ tool: readTool, recordId });
              const match = joined.safeParse(await lookupRecord(fixed, signal, target)).data;
              if (!match || match.tool !== readTool || match.recordId !== recordId) return false;
              const { grant, ...evidence } = match;
              const accept = decide(grant, evidence);
              return accept ? accept(action) : false;
            };
          }
          if (include) {
            const match = await lookup(fixed, signal, Object.freeze({ tool: readTool, arguments: validated }));
            return decide(active.safeParse(match).data);
          }
        }
        return decide(active.safeParse(await lookup(fixed, signal)).data);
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
