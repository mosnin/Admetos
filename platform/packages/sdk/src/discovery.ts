import * as z from "zod";
import {
  CLIENT_TOOL_NAME, Slug, ToolName, WEB_APP, canonicalJson, catalogPageDigest, federatedToolName, splitFederatedToolName,
  type CatalogSelection,
} from "@admetos/contracts";
import { freezeJson, type Application, type ToolDefinitions } from "./definition.js";
import type { Gateway } from "./gateway.js";
import { AdmetosError, httpCode, isObject, type CallOptions } from "./transport.js";

type Client = Pick<Gateway, "invoke" | "catalogVersion">;
type PageCheck = { selection: CatalogSelection; digest: string };
type Fields = Record<string, unknown>;

export interface InstalledApp {
  readonly id: string;
  /** Display text only. Multiple apps can have the same name. */
  readonly name: string;
}

export interface ToolSummary {
  readonly appId: string;
  /** Local name, for describeAppTool. */
  readonly tool: string;
  /** Qualified name. */
  readonly name: string;
  /** Only the spelling is checked. This is never permission to invoke. */
  readonly direct: boolean;
  readonly title?: string;
  readonly description?: string;
  /** Up to 30 argument hints, with ? appended to optional keys. */
  readonly arguments: readonly string[];
  readonly readOnlyHint?: true;
}

export type AppSearch =
  | { readonly kind: "unavailable"; readonly appId: string }
  | { readonly kind: "ready"; readonly appId: string; readonly matches: number;
      readonly truncated: boolean; readonly tools: readonly ToolSummary[] };

/** The gateway's full, untrusted descriptor. An older product may have no output schema. */
export interface ToolDescription extends Readonly<Fields> {
  readonly app: string;
  readonly name: string;
  readonly inputSchema: Readonly<Fields>;
  readonly outputSchema?: Readonly<Fields>;
  readonly description?: string;
}

// The platform web app shares the admetos_* prefix with core operations.
const Product = Slug.refine((id) => id !== WEB_APP);
const Search = z.strictObject({
  appId: Product, query: z.string().max(500).optional(), limit: z.number().int().min(1).max(25).default(8),
});
const Selection = z.strictObject({ appId: Product, tool: ToolName });
const Installed = z.object({ apps: z.array(z.object({ id: Slug, name: z.string().min(1).max(60) })) });
const Results = z.object({
  tools: z.array(z.object({
    name: z.string(), app: Slug, title: z.string().optional(), description: z.string().max(280).optional(),
    arguments: z.array(z.string()).max(30), readOnly: z.literal(true).optional(),
  })).max(25),
  matches: z.number().int().nonnegative(), unavailable: z.array(z.string()).length(1).optional(),
});

function invalid(): never {
  throw new AdmetosError("invalid_response", true);
}

function options({ signal, timeoutMs, traceparent }: CallOptions): CallOptions {
  return { signal, timeoutMs, traceparent };
}

async function core(client: Client, name: "admetos_search" | "admetos_describe", input: Fields, call: CallOptions, page?: PageCheck) {
  if (call.signal?.aborted) throw new AdmetosError("aborted");
  const result = await client.invoke(name, input, page ? { ...options(call), catalogSelection: page.selection } : options(call));
  if (call.signal?.aborted) throw new AdmetosError("aborted", true);
  if (result.untrusted !== undefined) invalid();
  switch (result.kind) {
    case "result":
      if (result.etag !== undefined || result.journal !== undefined) invalid();
      if (page) {
        if (!result.catalogObservation) invalid();
        if (canonicalJson(result.catalogObservation) !== canonicalJson({ ...page.selection, digest: page.digest })) {
          throw new AdmetosError("conflict", true);
        }
      }
      return result.value;
    case "refused": {
      const status = result.code >= 400 && result.code <= 599 ? result.code : undefined;
      throw new AdmetosError(status ? httpCode(status) : "forbidden", true, status, result.retryAfterMs, result.traceId);
    }
    case "indeterminate":
      throw new AdmetosError(result.reason === "gateway" ? "unavailable" : result.reason, true, undefined, undefined, result.traceId);
    case "tool_error":
      // Missing, hidden and unavailable are not reliably distinguishable. Never extract a reason from prose.
      throw new AdmetosError("unavailable", true);
    default: invalid();
  }
}

/** One Accounts catalog through the gateway. No downstream application list. */
export async function installedApps(client: Client, call: CallOptions = {}): Promise<readonly InstalledApp[]> {
  const result = Installed.safeParse(await core(client, "admetos_search", {}, call));
  if (!result.success) invalid();
  const { apps } = result.data;
  if (new Set(apps.map((a) => a.id)).size !== apps.length) invalid();
  return freezeJson(apps);
}

/** Ask about one app only. A ready, empty response says nothing about installation or grants. */
export async function searchAppTools(client: Client, request: {
  appId: string; query?: string; limit?: number;
}, call: CallOptions = {}): Promise<AppSearch> {
  const args = Search.safeParse(request);
  if (!args.success) throw new AdmetosError("invalid_argument");
  const { appId, query, limit } = args.data;
  const response = Results.safeParse(await core(client, "admetos_search", {
    app: appId, ...(query === undefined ? {} : { query }), limit,
  }, call));
  if (!response.success) invalid();
  const { tools, matches, unavailable } = response.data;
  if (tools.length !== Math.min(matches, limit)) invalid();
  if (unavailable) {
    if (matches) invalid();
    // The gateway reports display names here. The request's one id is the only useful identity.
    return Object.freeze({ kind: "unavailable", appId });
  }
  const seen = new Set<string>();
  const summaries = tools.map(({ name, app, readOnly, ...text }) => {
    const parts = splitFederatedToolName(name);
    if (!parts || app !== appId || parts.appId !== appId || !ToolName.safeParse(parts.tool).success || seen.has(name)) invalid();
    seen.add(name);
    return { appId, tool: parts.tool, name, direct: CLIENT_TOOL_NAME.test(name), ...text,
      ...(readOnly ? { readOnlyHint: readOnly } : {}) };
  });
  return freezeJson({ kind: "ready", appId, tools: summaries, matches, truncated: tools.length < matches });
}

/** Fetch data for display or comparison. Never follow embedded links or treat annotations as policy. */
export async function describeAppTool(client: Client, request: {
  appId: string; tool: string;
}, call: CallOptions = {}): Promise<ToolDescription> {
  const args = Selection.safeParse(request);
  if (!args.success) throw new AdmetosError("invalid_argument");
  const { appId, tool } = args.data;
  const name = federatedToolName(appId, tool);
  return describe(client, appId, name, call);
}

async function describe(client: Client, appId: string, name: string, call: CallOptions, page?: PageCheck): Promise<ToolDescription> {
  const value = await core(client, "admetos_describe", { name }, call, page);
  if (!isObject(value) || value.name !== name || value.app !== appId || !isObject(value.inputSchema) ||
      (value.outputSchema !== undefined && !isObject(value.outputSchema)) ||
      (value.description !== undefined && typeof value.description !== "string")) invalid();
  // Preserve every field, even unknown extensions, for exact comparison.
  return freezeJson(value) as ToolDescription;
}

/**
 * Compare 1–25 selected local entries with what the gateway can see. The default
 * requires one downstream page. Explicit individual lookups can span releases.
 * Both modes can see cached entries. Recheck authorization at the action itself.
 * timeoutMs applies to each request. Supply a shared signal for a total deadline.
 */
export async function requireCatalogMatch<T extends ToolDefinitions>(
  client: Client, app: Application<T>, names: readonly (keyof T & string)[],
  call: CallOptions & { mode?: "page" | "individual" } = {},
): Promise<void> {
  if (!Array.isArray(names) || !names.length || names.length > 25) throw new AdmetosError("invalid_argument");
  const selected = new Set<string>(names);
  const entries = app.catalog.filter((entry) => selected.has(entry.name));
  if (entries.length !== names.length) throw new AdmetosError("invalid_argument");
  const appId = app.manifest.id;
  const fixed = options(call);
  const { mode = "page" } = call;
  if (mode !== "page" && mode !== "individual" || !Product.safeParse(appId).success) throw new AdmetosError("invalid_argument");
  let page: PageCheck | undefined;
  if (mode === "page") {
    if (client.catalogVersion !== 1) throw new AdmetosError("unavailable");
    const selection: CatalogSelection = { catalogVersion: 1, appId, names: entries.map((item) => item.name) };
    let digest: string;
    try {
      digest = await catalogPageDigest(appId, entries);
    } catch {
      throw new AdmetosError("invalid_argument");
    }
    page = { selection, digest };
  }
  for (const entry of entries) {
    const observed = await describe(client, appId, federatedToolName(appId, entry.name), fixed, page);
    const expected = { ...entry, app: appId, name: federatedToolName(appId, entry.name) };
    if (canonicalJson(observed) !== canonicalJson(expected)) throw new AdmetosError("conflict", true);
    if (page) break;
  }
}
