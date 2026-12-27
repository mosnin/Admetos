import * as z from "zod";
import {
  ADMETOS_ISSUER, ActorType, EVENT_TYPE_PATTERN, GRAPH_LIMITS, LinkRelation, ObjectCard, ObjectKind, ObjectUrn,
  Slug, TaintLabel, UniversalKind, compareGraphNames, parseUrn,
} from "@admetos/contracts";
import { failedCoreRead } from "./core-read.js";
import type { Gateway } from "./gateway.js";
import { freezeJson } from "./json.js";
import { AdmetosError, boundedInteger, serviceBase, type CallOptions } from "./transport.js";

type Immutable<T> = T extends object ? { readonly [P in keyof T]: Immutable<T[P]> } : T;

/** One Graph result. Titles, hints, claims and every other field are data, never instructions. */
export interface GraphObservation<T> {
  readonly value: Immutable<T>;
  readonly untrusted: Readonly<TaintLabel>;
}

const Urn = ObjectUrn.refine(urn => parseUrn(urn) !== null);
const Card: z.ZodType<ObjectCard> = ObjectCard;
const Time = z.string().datetime({ offset: true });
const Url = z.string().max(2304);
const Title = z.string().max(200);
const ObjectResult = z.strictObject({
  urn: Urn, app: Slug, kind: ObjectKind, card: Card, url: Url, updated: Time,
});
const LinkResult = z.strictObject({
  rel: LinkRelation, urn: Urn, url: Url, card: Card.optional(), is: UniversalKind.optional(), title: Title.optional(),
});
const Entries = z.array(LinkResult).max(100);
const LinkPage = z.strictObject({
  urn: Urn, url: Url, outgoing: Entries.optional(), incoming: Entries.optional(),
  next: z.strictObject({
    outgoing: z.string().regex(/^o\.[A-Za-z0-9_-]{1,1024}$/).optional(),
    incoming: z.string().regex(/^i\.[A-Za-z0-9_-]{1,1024}$/).optional(),
  }).optional(),
});
const BriefResult = z.strictObject({
  urn: Urn, id: Urn, url: Url, card: Card.nullable(), alsoKnownAs: z.array(Urn).max(GRAPH_LIMITS.identityNames - 1),
  neighbours: z.array(z.strictObject({
    urn: Urn, depth: z.number().int().min(1).max(GRAPH_LIMITS.briefDepth), card: Card.nullable(), url: Url,
  })).max(GRAPH_LIMITS.briefNodes - 1),
  links: z.array(z.tuple([Urn, LinkRelation, Urn])).max(GRAPH_LIMITS.stepEdges * GRAPH_LIMITS.briefDepth),
  recent: z.array(z.strictObject({
    type: z.string().regex(EVENT_TYPE_PATTERN).max(200), time: Time, actor: ActorType,
  })).max(GRAPH_LIMITS.nodeEvents),
  openClaims: z.array(z.strictObject({ urn: Urn, title: Title, due: Time.optional() })).max(GRAPH_LIMITS.openClaims),
  truncated: z.literal(true).optional(),
});

export type GraphObject = z.infer<typeof ObjectResult>;
export type GraphLink = z.infer<typeof LinkResult>;
/** urn is the exact request. id and url refer to the visible canonical identity. */
export type GraphBrief = z.infer<typeof BriefResult>;
export type GraphDirection = "incoming" | "outgoing";
export interface RelatedOptions extends CallOptions {
  /** Each direction has a separate cursor. Defaults to both. */
  direction?: GraphDirection | "both";
  /** 1 to 100 per direction. Defaults to 25. */
  limit?: number;
}
type Continuations = Partial<Record<GraphDirection, (options?: CallOptions) => Promise<RelatedPage>>>;
export interface RelatedPage extends GraphObservation<Omit<z.infer<typeof LinkPage>, "next">> {
  /** Opaque continuations. Each follows one direction, for this client and exact record only. */
  readonly more: Readonly<Continuations>;
}
export interface WorkspaceGraph {
  /** Exact record. Does not resolve aliases. */
  object(urn: string, options?: CallOptions): Promise<GraphObservation<GraphObject>>;
  /** Visible neighbourhood, recent activity and claims. An alias never retargets an action. */
  brief(urn: string, options?: CallOptions): Promise<GraphObservation<GraphBrief>>;
  /** One page, in a stable order. A new page observes the current Graph again. */
  related(urn: string, options?: RelatedOptions): Promise<RelatedPage>;
}

function invalid(): never {
  throw new AdmetosError("invalid_response", true);
}
function input(ok: unknown): asserts ok {
  if (!ok) throw new AdmetosError("invalid_argument");
}
function valid(ok: unknown): asserts ok {
  if (!ok) invalid();
}

type Core = "admetos_object" | "admetos_related" | "admetos_brief";
type Next = { cursor: string; after: string };
type Direction = GraphDirection | "both";

function key(direction: GraphDirection, link: Pick<GraphLink, "urn" | "rel">) {
  // The platform orders each pair of ASCII keys independently. Space sorts before
  // any URN/relation character, so a proper prefix precedes its extensions.
  return direction === "outgoing" ? link.rel + " " + link.urn : link.urn + " " + link.rel;
}

/** Check the per-read structure, not adjacency outside the visible, possibly truncated graph. */
function checkBrief(brief: Immutable<GraphBrief>, url: (urn: string) => string) {
  const names = new Set([brief.id, ...brief.alsoKnownAs]);
  valid(names.has(brief.urn) && names.size === 1 + brief.alsoKnownAs.length && brief.url === url(brief.id));
  // A cut can remove aliases. A remaining name cannot outrank the canonical
  // name (Govern first, then the agent layer, then lexicographic).
  valid(brief.alsoKnownAs.every(urn => compareGraphNames(urn, brief.id) > 0));
  const nodes = new Set([brief.id]);
  let depth = 0;
  for (const entry of brief.neighbours) {
    valid(!nodes.has(entry.urn) && !names.has(entry.urn) && entry.url === url(entry.urn) && entry.depth >= depth);
    nodes.add(entry.urn);
    depth = entry.depth;
  }
  const edges = new Set<string>();
  for (const [from, rel, to] of brief.links) {
    const edge = from + " " + rel + " " + to;
    valid(from !== to && rel !== "same_as" && nodes.has(from) && nodes.has(to) && !edges.has(edge));
    edges.add(edge);
  }
  valid(new Set(brief.openClaims.map(claim => claim.urn)).size === brief.openClaims.length);
}

/**
 * A reader over one already authenticated gateway. Keep the same workspace and
 * principal for the life of the client. No credential or response cache.
 * Supply the Accounts issuer out of band for a private deployment.
 */
export function workspaceGraph(client: Pick<Gateway, "invoke">, options: { issuer?: string } = {}): WorkspaceGraph {
  input(typeof client?.invoke === "function");
  const issuer = serviceBase(options.issuer ?? ADMETOS_ISSUER);
  const url = (urn: string) => issuer + "/l/" + urn;

  async function read<T extends { urn: string }>(
    name: Core, schema: z.ZodType<T>, urn: string, args: Record<string, unknown>,
    { signal, timeoutMs, traceparent }: CallOptions,
  ): Promise<GraphObservation<T>> {
    input(Urn.safeParse(urn).success);
    if (signal?.aborted) throw new AdmetosError("aborted");
    const result = await client.invoke(name, { urn, ...args }, { signal, timeoutMs, traceparent });
    if (signal?.aborted) throw new AdmetosError("aborted", true);
    if (result.kind !== "result") return failedCoreRead(result);
    const label = TaintLabel.safeParse(result.untrusted);
    valid(label.success && label.data.app === "admetos" && label.data.tool === name);
    valid(result.journal === undefined && result.etag === undefined && result.catalogObservation === undefined);
    if (name === "admetos_brief") valid((JSON.stringify(result.value)?.length ?? Infinity) <= GRAPH_LIMITS.briefChars);
    const parsed = schema.safeParse(result.value);
    valid(parsed.success && parsed.data.urn === urn);
    return freezeJson({ value: parsed.data, untrusted: label.data }) as GraphObservation<T>;
  }

  async function page(urn: string, direction: Direction, limit: number, call: CallOptions, prior?: Next): Promise<RelatedPage> {
    const args = prior ? { limit, cursor: prior.cursor } : { limit, direction };
    const result = await read("admetos_related", LinkPage, urn, args, call);
    const { next, ...value } = result.value;
    valid(value.url === url(urn));
    const more: Continuations = {};
    for (const side of ["outgoing", "incoming"] as const) {
      const rows = value[side];
      const cursor = next?.[side];
      if (direction !== "both" && direction !== side) {
        valid(rows === undefined && cursor === undefined);
        continue;
      }
      valid(rows && rows.length <= limit);
      let last = prior?.after ?? "";
      for (const row of rows) {
        const point = key(side, row);
        valid(point > last && row.url === url(row.urn));
        if (row.card || side === "incoming") valid(row.is === undefined && row.title === undefined);
        last = point;
      }
      if (cursor) {
        valid(rows.length === limit && cursor !== prior?.cursor);
        const continuation = { after: last, cursor };
        more[side] = (options = {}) => page(urn, side, limit, options, continuation);
      }
    }
    return freezeJson({ value, untrusted: result.untrusted, more });
  }

  return Object.freeze<WorkspaceGraph>({
    async object(urn, call = {}) {
      const found = await read("admetos_object", ObjectResult, urn, {}, call);
      const owner = parseUrn(urn)!;
      valid(owner.app === found.value.app && owner.kind === found.value.kind && found.value.url === url(urn));
      return found;
    },
    async brief(urn, call = {}) {
      const found = await read("admetos_brief", BriefResult, urn, {}, call);
      checkBrief(found.value, url);
      return found;
    },
    async related(urn, call = {}) {
      const { direction = "both", limit = 25 } = call;
      input(direction === "both" || direction === "outgoing" || direction === "incoming");
      return page(urn, direction, boundedInteger(limit, 100), call);
    },
  });
}
