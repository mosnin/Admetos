import {
  IDEMPOTENCY_META, IF_MATCH_META, MCP_IDEMPOTENCY_KEY, RECEIPT_ID_HEADER, ReceiptId,
  MCP_TOOL_SCOPES_META, mcpScopesMatch, admitsTool, admitsReadTicket, mcpReadRow, mcpDefinitionDigest, mcpCallDigest, mcpDigest, mcpOperationId, strongEtag,
  MCP_COMMAND_STATUS, McpCommandEvidence, McpStatusParams, mcpOperationFromReference, mcpStatusDigest,
  mcpListCatalog, type McpListSelection, type McpPermit, type ToolPolicyDeclaration,
} from "@admetos/contracts";
import { d1McpCommands, type McpCommands } from "./mcp-commands.js";
import { d1McpOrgReadRedemptions, d1McpReadRedemptions, type McpReadRedemptions } from "./mcp-redemptions.js";

interface Authority {
  app: string;
  org: string;
  actor: { kind: "agent" | "person"; id: string };
  role: string;
  scopes: string[];
  expires: number;
  ticket?: string;
  permit: McpPermit;
  selection?: McpListSelection;
}

// A request-local handoff from the verifier to the domain adapter. Never
// look up a principal by a caller-supplied identifier or parse unsigned
// claims here. Direct product access has a separate authorization path.
const verified = new WeakMap<Request, Authority>();
export function rememberPermit(request: Request, authority: Authority) {
  verified.set(request, authority);
}

/** Only the product verifier can derive a ticket. A lost acknowledgment
 * consumes the opportunity to dispatch. Never release or repeat it. */
export async function redeemRead(request: Request, store: McpReadRedemptions | undefined) {
  const authority = verified.get(request);
  if (!authority || !authority.ticket || authority.permit.purpose !== "call" ||
      !authority.permit.singleUse || authority.permit.effect !== "read" || !store) return false;
  const active = () => !request.signal.aborted && Date.now() < authority.expires * 1000;
  try {
    return active() && await store.redeem(authority.ticket, authority.expires) === true && active();
  } catch { return false; }
}

/** The signed list extension is authoritative only in the context of
 * the request that passed the product verifier. This SDK requires the
 * issuer upgrade first. The gateway always filters the result again. */
export async function listSelection(request: Request, catalog: ReturnType<typeof mcpListCatalog>) {
  const authority = verified.get(request);
  if (authority?.permit.purpose !== "list" || !authority.selection) throw Error("Expected a signed selection");
  return catalog.open(authority.selection);
}

function object(x: unknown): x is Record<string, unknown> {
  return x !== null && typeof x === "object" && !Array.isArray(x);
}

/** No domain invocation or bearer returned. Derive the lookup identity
 * from the same verified subject and declaration used for execution. */
export async function commandObservation(
  request: Request, params: unknown, app: string, tool: ToolPolicyDeclaration | undefined, commands?: McpCommands,
) {
  const authority = verified.get(request);
  const parsed = McpStatusParams.safeParse(params);
  if (!authority || authority.app !== app || authority.permit.purpose !== "status" || !tool?.access ||
      !parsed.success || tool.name !== parsed.data.name || tool.name !== authority.permit.tool ||
      tool.effect !== authority.permit.effect || !admitsTool(tool, authority.scopes, authority.actor.kind, authority.role) ||
      !commands?.observe || Date.now() >= authority.expires * 1000 || request.signal.aborted) return null;
  const { org, actor } = authority;
  const [operation, requestDigest] = await Promise.all([
    mcpOperationFromReference(org, actor, app, tool.name, parsed.data.reference), mcpStatusDigest(params),
  ]);
  if (requestDigest !== authority.permit.request) return null;
  const found = McpCommandEvidence.safeParse(await commands.observe(operation, org));
  if (!found.success || found.data.operation !== operation || Date.now() >= authority.expires * 1000 || request.signal.aborted) return null;
  return found.data;
}

/** A separate, read-only listing port. Never invoke an unknown legacy
 * callback for inspection. It could close over the pending mutation. */
type Inspect = (message: { jsonrpc: "2.0"; id: 1; method: "tools/list"; params: Record<string, never> },
  names: ReadonlySet<string>) => Promise<unknown>;

async function matchesDefinition(inspect: Inspect, name: string, definition: string): Promise<boolean> {
  const response = await inspect({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, new Set([name]));
  if (!object(response) || response.jsonrpc !== "2.0" || response.id !== 1 ||
      Object.hasOwn(response, "error") || !object(response.result) ||
      Object.hasOwn(response.result, "nextCursor") || !Array.isArray(response.result.tools)) return false;
  const items = response.result.tools.filter(t => object(t) && t.name === name);
  if (items.length !== 1) return false;
  // Reproduce the exact wire representation, including provider fields.
  const item: unknown = JSON.parse(JSON.stringify(items[0]));
  return object(item) && item.name === name && await mcpDefinitionDigest(item) === definition;
}

/** Adapts a pre-existing authenticated MCP product. The application owns
 * authentication for every request, domain ACLs and any provider outbox.
 * For newly built products use createMcpProduct instead. */
export function productAdapter(app: string, tools: readonly ToolPolicyDeclaration[],
  options: boolean | { conditional?: boolean; readLedger: "organization" } = false) {
  const scoped = typeof options !== "boolean";
  if (scoped && (options?.readLedger !== "organization" ||
      (options.conditional !== undefined && typeof options.conditional !== "boolean"))) {
    throw Error("Invalid product read ledger");
  }
  const conditional = scoped ? options.conditional === true : options;
  const declarations = new Map(tools.map(tool => [tool.name, tool]));
  const ticketed = tools.some(t => t.readTicket);
  if (ticketed && tools.some(t => t.readTicket && (!t.access?.principals.length ||
      t.access.principals.some(p => !mcpReadRow(app, t, p))))) throw Error("Invalid read ticket declaration");
  const catalog = mcpListCatalog(app, tools);
  if (!tools.length || declarations.size !== tools.length || tools.some(t => !t.access)) throw Error("Incomplete MCP declarations");
  return {
    name: "admetos-" + app,
    async dispatch(
      request: Request, msg: Record<string, unknown>, database: Parameters<typeof d1McpCommands>[0],
      handle: (listing?: ReadonlySet<string>) => Promise<unknown>,
      inspect?: Inspect,
    ) {
      if (msg.method === MCP_COMMAND_STATUS) {
        const name = object(msg.params) && typeof msg.params.name === "string" ? msg.params.name : "";
        const result = await commandObservation(request, msg.params, app, declarations.get(name), d1McpCommands(database)).catch(() => null);
        return result ? { jsonrpc: "2.0", id: msg.id, result } : {
          jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Status unavailable" },
        };
      }
      const authority = verified.get(request);
      if (ticketed && !authority && (msg.method === "tools/list" || msg.method === "tools/call")) {
        return { jsonrpc: "2.0", id: msg.id, error: { code: -32001, message: "Gateway delegation required" } };
      }
      if (authority && msg.method === "tools/list") {
        // A provider may dynamically shorten a listing. Intersect it with
        // the issuer's exact name selection, live role and scopes.
        const { permit, actor, scopes, expires } = authority;
        const inactive = () => Date.now() >= expires * 1000 || request.signal.aborted;
        const denied = { jsonrpc: "2.0", id: msg.id, error: { code: -32001, message: "Discovery unavailable" } };
        if (authority.app !== app || permit.purpose !== "list" || inactive()) return denied;
        const selected = await listSelection(request, catalog).catch(() => null);
        if (selected === null || inactive()) return denied;
        // This copy is only a work-saving hint to the application. Keep
        // the original selection private and recheck the returned rows.
        const eligible = new Set<string>();
        for (const name of selected) {
          const tool = declarations.get(name);
          if (tool && admitsTool(tool, scopes, actor.kind, authority.role)) eligible.add(name);
        }
        const reply = await handle(eligible);
        if (inactive()) return denied;
        if (!object(reply) || !object(reply.result) || !Array.isArray(reply.result.tools)) return reply;
        const allowed = reply.result.tools.filter(item => {
          if (!object(item) || typeof item.name !== "string" || !object(item._meta)) return false;
          if (!selected.has(item.name)) return false;
          const declared = declarations.get(item.name);
          return !!declared && admitsTool(declared, scopes, actor.kind, authority.role) && mcpScopesMatch(declared, item._meta[MCP_TOOL_SCOPES_META]);
        });
        return { ...reply, result: { ...reply.result, tools: allowed } };
      }
      if (!authority || msg.method !== "tools/call") return handle();
      const { actor, scopes, org, permit, expires } = authority;
      const params = object(msg.params) ? msg.params : {};
      const refuse = (text: string) => ({
        jsonrpc: "2.0", id: msg.id,
        result: { isError: true, content: [{ type: "text", text }] },
      });
      const tool = typeof params.name === "string" ? declarations.get(params.name) : undefined;
      if (authority.app !== app || permit.purpose !== "call" || !tool || permit.tool !== tool.name ||
          !admitsTool(tool, scopes, actor.kind, authority.role) || permit.effect !== tool.effect || expires * 1000 <= Date.now()) {
        return refuse("The product does not accept this delegation. Nothing ran.");
      }
      if (tool.effect === "read") {
        if (!admitsReadTicket(tool.readTicket, !!permit.singleUse, !!permit.fixedInput)) {
          return refuse("This read requires a stronger grant. Nothing ran.");
        }
        if (permit.singleUse && !await redeemRead(request,
          scoped ? d1McpOrgReadRedemptions(database, org) : d1McpReadRedemptions(database))) {
          return refuse("Read grant unavailable. Do not repeat this request.");
        }
        return handle();
      }
      const args = object(params.arguments) ? params.arguments : {};
      const meta = object(params._meta) ? params._meta : {};
      const key = meta[IDEMPOTENCY_META];
      const ifMatch = meta[IF_MATCH_META];
      if (typeof key !== "string" || !MCP_IDEMPOTENCY_KEY.test(key) ||
          (args.idempotencyKey !== undefined && args.idempotencyKey !== key) ||
          !ReceiptId.safeParse(request.headers.get(RECEIPT_ID_HEADER)).success ||
          (ifMatch !== undefined && (!conditional || !strongEtag(ifMatch)))) {
        return refuse("Invalid operation key, policy reference or precondition. Nothing ran.");
      }
      if (permit.definition) {
        const active = () => !request.signal.aborted && Date.now() < expires * 1000;
        const matches = async () => await mcpCallDigest(params, request.headers.get(RECEIPT_ID_HEADER)) === permit.request;
        if (tool.credential || !inspect || !active() || !await matches() || !active() ||
            !await matchesDefinition(inspect, tool.name, permit.definition).catch(() => false) || !await matches() || !active()) {
          return refuse("Cannot confirm the reviewed tool definition. Nothing ran.");
        }
      }
      const commands = d1McpCommands(database);
      const [id, digest] = await Promise.all([mcpOperationId(org, actor, app, tool.name, key), mcpDigest({ args, ifMatch })]);
      if (permit.definition && (request.signal.aborted || Date.now() >= expires * 1000)) {
        return refuse("The review expired before reservation. Nothing ran.");
      }
      const state = await commands.reserve(id, digest, org).catch(() => "unavailable");
      if (state !== "start") {
        if (state === "conflict") return refuse("The key covers different input. Check the original operation.");
        if (state === "complete") return refuse("The operation already completed. Read its current state.");
        return refuse("The operation could not be confirmed. Reconcile it before any further action.");
      }
      if (request.signal.aborted || Date.now() >= expires * 1000) return refuse("The operation expired. Check its status.");
      // After admission a lost response, failure or crash stays unresolved.
      // Never release the key automatically or store the product result.
      const reply = await handle();
      if (object(reply) && object(reply.result) && Array.isArray(reply.result.content) && reply.result.isError !== true) {
        await commands.complete(id, digest, org).catch(() => undefined);
      }
      return reply;
    },
  };
}
