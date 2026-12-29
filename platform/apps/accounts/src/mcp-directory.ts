import { sql } from "kysely";
import {
  MCP_CATALOG_PAGE_BYTES, MCP_CATALOG_PAGE_SIZE, MCP_SCOPES, Slug, mcpBinding, mcpDigest,
  type McpAccess, type McpListingName, type McpChangeApproval, type McpEffectiveInputs, type McpProduct,
} from "@admetos/contracts";
import { INSTALLATION_STATUS, list, reviewedMcp } from "./installations.js";
import { checkedRegistrations, registrationJoin, type ProductSlot } from "./mcp-product-slots.js";
import { declarationReader } from "./mcp-declarations.js";
import type { Sql } from "./limits.js";
import type { Subject } from "./mcp.js";

export interface InstalledProduct extends McpProduct {
  name: string;
  agentScopes: readonly string[];
}

// Snapshot-only, deliberately absent from JSON and every public directory.
export const REGISTERED_NAMES = Symbol("mcp-registered-names");
export interface CatalogEntry extends McpProduct {
  [REGISTERED_NAMES]?: readonly McpListingName[];
  name: string;
  /** Exact allowlist. Legacy clients without boundary support receive no restricted apps. */
  restricted?: true;
  requireChangeReview?: true;
  changeApproval?: McpChangeApproval;
  inputLimits?: McpEffectiveInputs;
}

interface Registration {
  appId: string;
  scopes: string;
  tools: string | null;
  mcpGrant: string;
  clientId: string | null;
  name: string | null;
  registeredScopes: string | null;
  metadata: string | null;
}

const declarations = declarationReader();

function product(row: Registration, registry?: Map<string, readonly McpListingName[]>): InstalledProduct | undefined {
  if (!row.clientId || row.appId === "admetos") return;
  const app = declarations(row);
  if (!app) return;
  const agentScopes = reviewedMcp(row, app);
  if (!agentScopes) return;
  const registered = list(row.registeredScopes);
  registry?.set(row.appId, app.registeredNames);
  return {
    id: row.appId,
    name: row.name ?? row.appId,
    mcp: app.mcpUrl,
    protocolVersion: app.mcpProtocolVersion,
    tools: app.tools,
    scopes: list(row.scopes).filter(s => registered.includes(s)),
    agentScopes,
  };
}

const BLOCK_SIZE = 80;
const registrationFields = sql`i."appId", i.scopes, i.tools, i."mcpGrant",
      c."clientId", c.name, c.scopes as "registeredScopes", c.metadata`;

/** Only on interactive edits. Reuse the directory parser and bind both
 * raw rows for the save. Neither raw registration nor its fingerprint
 * goes to the browser. No extra work on normal MCP requests. */
export async function inputRegistration(store: Sql, org: string, app: { id: string; name: string; binding: string }) {
  const match = sql`i."organizationId" = ${org} and i.status = ${INSTALLATION_STATUS.active}
    and i."mcpGrant" is not null and i."appId" = ${app.id}`;
  const { rows } = await sql<Registration & { installation: string; registration: string }>`
    select ${registrationFields}, i.id as installation, c.id as registration
    from "appInstallation" i ${registrationJoin} where ${match}`.execute(store);
  const r = rows[0];
  if (rows.length !== 1 || !r?.installation || !r.registration) return;
  const current = product(r);
  if (!current || current.name !== app.name || await mcpBinding(current) !== app.binding) return;
  return {
    pin: await mcpDigest(r),
    check: sql`exists (select 1 from "appInstallation" i ${registrationJoin}
      where ${match} and i.id = ${r.installation} and c.id = ${r.registration}
        and i.scopes is ${r.scopes} and i.tools is ${r.tools} and i."mcpGrant" is ${r.mcpGrant}
        and c."clientId" is ${r.clientId} and c.name is ${r.name}
        and c.scopes is ${r.registeredScopes} and c.metadata is ${r.metadata})`,
  };
}

interface Reach {
  scopes: readonly string[];
  agent: boolean;
}

/** A necessary condition for visibility, never a source of grants. Every
 * admitted tool needs a current scope that occurs in both the installation
 * and the subject. For an agent that scope must also occur in the saved
 * agent approval. Test the smaller saved sets before loading full metadata.
 * If SQLite cannot parse the field, leave judgment to the normal decoder. */
function reachFilter({ scopes, agent }: Reach) {
  const held = new Set(scopes);
  const allowed = MCP_SCOPES.filter(s => held.has(s));
  if (!allowed.length) return null;
  const match = allowed.length === 1 ? sql`s.atom = ${allowed[0]}`
    : sql`s.atom in (select value from json_each(${JSON.stringify(allowed)}))`;
  const approved = agent ? sql`and case when json_valid(i."mcpGrant") then exists (
      select 1 from json_each(i."mcpGrant", '$.agents') s where s.type = 'text' and ${match}
    ) else 1 end` : sql``;
  const installed = allowed.length === MCP_SCOPES.length ? sql`` : sql`and case when json_valid(i.scopes) then exists (
      select 1 from json_each(i.scopes) s where s.type = 'text' and ${match}
    ) else 1 end`;
  // An absent, ambiguous or disabled registration cannot yield a product.
  return sql`and c.id is not null ${approved} ${installed}`;
}

/** Keep one slot per matching, reviewed installation. A missing, disabled
 * or ambiguous web registration never grants a product, even if a
 * compatibility read includes it in the internal keyset. Stop the uniqueness check at the second matching web row.
 * Use the same SQLite snapshot for the pin and the current declaration. */
async function productBlock(
  store: Sql, org: string, limit: number, after?: string, ids?: readonly string[], reach = sql``,
) {
  if (!Number.isInteger(limit) || limit < 1 || limit > BLOCK_SIZE || (ids && ids.length > limit)) throw new Error("Invalid MCP directory block");
  if (ids && !ids.length) return { rows: [], next: undefined };
  const { rows } = await sql<Registration>`
    select ${registrationFields}
    from "appInstallation" i
    ${registrationJoin}
    where i."organizationId" = ${org} and i.status = ${INSTALLATION_STATUS.active} and i."mcpGrant" is not null
      ${after === undefined ? sql`` : sql`and i."appId" > ${after}`}
      ${ids ? sql`and i."appId" in (${sql.join(ids)})` : sql``}
      ${reach}
    order by i."appId" limit ${limit}`.execute(store);
  return {
    rows,
    next: rows.length === limit ? rows.at(-1)!.appId : undefined,
  };
}

/** Explicit ids never require scanning the rest of a workspace. */
export async function productsById(store: Sql, org: string, ids: readonly string[]) {
  const products: InstalledProduct[] = [];
  for (let i = 0; i < ids.length; i += BLOCK_SIZE) {
    const block = ids.slice(i, i + BLOCK_SIZE);
    const { rows } = await productBlock(store, org, block.length, undefined, block);
    for (const row of rows) {
      const app = product(row);
      if (app) products.push(app);
    }
  }
  return products;
}

export async function productsFor(store: Sql, org: string, only?: string) {
  if (only !== undefined) return Slug.safeParse(only).success ? productsById(store, org, [only]) : [];
  // Compatibility for unpaged clients. Production gateway reads a window.
  const products: InstalledProduct[] = [];
  let after: string | undefined;
  do {
    const block = await productBlock(store, org, BLOCK_SIZE, after);
    for (const row of block.rows) {
      const app = product(row);
      if (app) products.push(app);
    }
    after = block.next;
  } while (after !== undefined);
  return products;
}

/** Authorization is the intersection of current registration, installation,
 * subject, agent ceiling (if applicable) and every applicable MCP boundary. */
export async function mcpCatalog(db: Sql, subject: Subject, access: McpAccess, only?: string): Promise<CatalogEntry[]> {
  const ids = access.candidates;
  if (ids && (!ids.length || (only !== undefined && !ids.includes(only)))) return [];
  const products = ids && only === undefined
    ? await productsById(db, subject.org.id, ids)
    : await productsFor(db, subject.org.id, only);
  const entries = await permitted(products, subject, access);
  return access.expired ? [] : entries;
}

/** Parse the same installation columns before signing the initial grant. */
export function productsAtSnapshot(org: string, ids: readonly string[], slots?: readonly ProductSlot[]) {
  return checkedRegistrations(org, ids, slots).map(row => product(row)).filter(p => p !== undefined);
}

/** The issuer already loaded these rows together with the live subject
 * and every rule. A missing snapshot must never trigger a second lookup. */
export async function permittedAtSnapshot(
  subject: Subject, access: McpAccess, ids: readonly string[], slots: readonly ProductSlot[] | undefined,
) {
  const rows = checkedRegistrations(subject.org.id, ids, slots);
  const registry = new Map<string, readonly McpListingName[]>();
  const products = rows.map(row => product(row, registry)).filter(p => p !== undefined);
  const entries = await permitted(products, subject, access);
  for (const entry of entries) Object.defineProperty(entry, REGISTERED_NAMES, { value: registry.get(entry.id) });
  return access.expired ? [] : entries;
}

type Audience = Pick<Subject, "kind" | "scopes"> & { org?: { role?: string } };
export function permitted(products: InstalledProduct[], subject: Audience, access: McpAccess) {
  return projected(products, subject, access.apply);
}

/** Display candidates for a future key or Govern read. No issuer paths. */
export function readChoices(products: InstalledProduct[], subject: Audience, access: McpAccess) {
  return projected(products, subject, access.choices);
}

async function projected(products: InstalledProduct[], subject: Audience, project: McpAccess["apply"]) {
  const entries = await Promise.all(products.map(async (app): Promise<CatalogEntry | null> => {
    const available = subject.kind === "agent" ? subject.scopes.filter((s) => app.agentScopes.includes(s)) : subject.scopes;
    const allowed = await project(app, available, subject.kind, subject.org?.role);
    return allowed ? { id: app.id, name: app.name, mcp: app.mcp, protocolVersion: app.protocolVersion, ...allowed } : null;
  }));
  return entries.filter((entry): entry is CatalogEntry => !!entry).sort((a, b) => a.id.localeCompare(b.id));
}

// A full grant participates in visibility checks even if the requested
// effect omits it from the wire. Bound that work independently of the
// transport size. One product has at most 500 declarations.
const PRIVATE_PAGE_TOOLS = 2048;

/** Keyset page for discovery. Return the last visible id as the position.
 * A sparse page scans forward past ineligible apps without revealing their
 * ids. One extra visible app is sufficient to establish a continuation.
 * Real authorization is recomputed on every page and again at exchange. */
export async function mcpCatalogPage(db: Sql, subject: Subject, access: McpAccess, after?: string,
  surface: "public" | "browse" | "private" = "public") {
  const page = await catalogWindow(db, subject.org.id, access.candidates, after, MCP_CATALOG_PAGE_SIZE,
    async products => {
      const entries = await permitted(products, subject, access);
      return surface === "private" || surface === "browse" ? entries : entries.filter(app => !app.inputLimits);
    }, {
      maxTools: surface === "private" ? PRIVATE_PAGE_TOOLS : undefined,
      reach: { scopes: subject.scopes, agent: subject.kind === "agent" },
    });
  return access.expired ? { apps: [], next: undefined } : page;
}

/** Shared SQL pagination for the gateway and the permission editor. The
 * projection performs live checks before a row or its cursor can be shown.
 * Neither a cursor nor an SQL prefilter can grant anything. The projection
 * must act independently on each product and preserve its id. */
export async function catalogWindow<T extends { id: string; tools: unknown[] }>(
  db: Sql, orgId: string, filter: string[] | undefined, after: string | undefined, size: number,
  project: (products: InstalledProduct[]) => Promise<T[]>,
  options: { maxTools?: number; reach?: Reach; prefetchTools?: number } = {},
) {
  const maxTools = options.maxTools ?? Infinity;
  // Scheduling hint only. Infinity reproduces whole-block processing.
  const prefetch = options.prefetchTools ?? maxTools;
  const reach = options.reach ? reachFilter(options.reach) : sql``;
  const apps: T[] = [];
  if (!reach) return { apps, next: undefined };
  const limit = size + 1;
  let tools = 0;
  const encoder = new TextEncoder();
  let bytes = 0;
  let candidates = filter?.filter(id => !after || id > after);
  let start = after;
  for (;;) {
    // Chunk the candidate ids as well. A custom boundary can have 256.
    const selected = candidates?.slice(0, limit);
    const block = await productBlock(db, orgId, limit, candidates ? undefined : start, selected, reach);
    for (let i = 0; i < block.rows.length;) {
      // Decode through one possible overflow in this ordered SQL block.
      // Pins can narrow and checks can remove entire products. Only the
      // authorized entries below establish a boundary or continuation.
      const batch: InstalledProduct[] = [];
      let pending = tools;
      while (i < block.rows.length) {
        const app = product(block.rows[i++]!);
        if (!app) continue;
        batch.push(app);
        pending += app.tools.length;
        if (pending > prefetch) break;
      }
      if (!batch.length) continue;
      const entries = await project(batch);
      for (const app of entries.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) {
        const cost = encoder.encode(JSON.stringify(app)).length + 1;
        if (cost > MCP_CATALOG_PAGE_BYTES) throw new Error("Oversized MCP registration");
        if (apps.length >= size || bytes + cost > MCP_CATALOG_PAGE_BYTES || (apps.length > 0 && tools + app.tools.length > maxTools)) {
          return { apps, next: apps.at(-1)!.id };
        }
        apps.push(app);
        bytes += cost;
        tools += app.tools.length;
      }
    }
    if (candidates) {
      candidates = candidates.slice(limit);
      if (!candidates.length) break;
    } else {
      if (block.next === undefined) break;
      start = block.next;
    }
  }
  return { apps };
}
