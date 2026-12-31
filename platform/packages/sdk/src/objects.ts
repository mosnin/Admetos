import {
  ADMETOS_ISSUER,
  EventObjectData,
  Link,
  LinkRelation,
  ObjectUrn,
  Ref,
  formatUrn,
  type Actor,
  type EventEnvelope,
  type ObjectCard,
  UniversalKind, parseUrn,
} from "@admetos/contracts";
import { privateJson, privateAddress } from "./private-json.js";
import { serviceBase } from "./request-base.js";
import { createEvent, type NewEvent } from "./events.js";

/**
 * The shared model from an app's side (ADR 0015, specs/shared-model.md): name
 * a record, point at one in any app, say what happened to one, and send a
 * person to it. Every value is checked against the contracts before it
 * leaves, so a mistake fails here and not at a subscriber.
 */

export interface RefHint {
  /** The universal kind the record is, if known: lets a reader draw it without asking. */
  is?: UniversalKind;
  /** A title as of now. A hint, never authority. */
  title?: string;
}

/** A record's URN, from the app's own names: `urn("operate", "task", id)`. */
export function urn(app: string, kind: string, id: string): ObjectUrn {
  return formatUrn(app, kind, id);
}

/** A pointer to a record in any app. Throws on anything that is not an object URN. */
export function ref(target: string | Ref, hint: RefHint = {}): Ref {
  const base = typeof target === "string" ? { urn: target } : target;
  return Ref.parse({ ...base, ...defined(hint) });
}

/** A typed relation to a record in any app: `link("from", callUrn, { is: "meeting" })`. Relations are closed. */
export function link(rel: LinkRelation, target: string | Ref, hint: RefHint = {}): Link {
  return Link.parse({ ...ref(target, hint), rel });
}

export interface ObjectEventInput {
  /** The publishing app's manifest id; also the URN's app, the event source and the type's namespace. */
  app: string;
  /** The app's own noun, as declared in its manifest `objects`. */
  kind: string;
  /** The app's id for the record. */
  id: string;
  /** What happened: `created`, `completed`, `updated`. The type is `com.admetos.<app>.<kind>.<verb>`. */
  verb: string;
  /** The workspace (org id) the record belongs to. Every event is in exactly one. */
  orgid: string;
  actor: Pick<Actor, "type" | "id">;
  /** The record's card as of this event. */
  object?: ObjectCard;
  links?: Link[];
  /** Anything else the app publishes about the event. `object` and `links` are reserved for the shared model. */
  data?: Record<string, unknown>;
  /** `adm://<app>/<instance>` when the app runs more than one instance. */
  instance?: string;
  eventId?: string;
  time?: string;
  traceparent?: string;
  causationid?: string;
}

/**
 * An event about one record: `subject` is its URN and `data` carries its card
 * and links, validated by `EventObjectData`. Throws if the bus would refuse it
 * or the shared-model part does not hold.
 */
export function objectEvent(input: ObjectEventInput): EventEnvelope {
  const extra = input.data ?? {};
  if ("object" in extra || "links" in extra) throw new Error("data.object and data.links are set through object and links");
  const shared = EventObjectData.parse(defined({ object: input.object, links: input.links }));
  const event: NewEvent = {
    source: input.instance ? `adm://${input.app}/${input.instance}` : `adm://${input.app}`,
    type: `com.admetos.${input.app}.${input.kind}.${input.verb}`,
    subject: urn(input.app, input.kind, input.id),
    orgid: input.orgid,
    actortype: input.actor.type,
    actorid: input.actor.id,
    data: { ...extra, ...shared },
    ...defined({ id: input.eventId, time: input.time, traceparent: input.traceparent, causationid: input.causationid }),
  };
  return createEvent(event);
}

/**
 * Where to send a person to open a record, whichever app owns it: Accounts'
 * resolver, which redirects to the URL the owning app declared. An app links
 * to another app's record with this and never builds that app's URLs itself.
 */
export function openUrl(target: string, issuer: string = ADMETOS_ISSUER): string {
  return `${issuer.replace(/\/+$/, "")}/l/${ObjectUrn.parse(target)}`;
}

/** The resolver's JSON answer for a URN (`GET /v1/resolve`), or null when no app opens it. */
export async function resolveUrn(
  target: string,
  opts: { issuer?: string; fetch?: typeof fetch } = {},
): Promise<{ urn: string; app: string; kind: string; is: UniversalKind; url: string } | null> {
  const issuer = serviceBase(opts.issuer ?? ADMETOS_ISSUER);
  const urn = ObjectUrn.parse(target);
  const resource = parseUrn(urn)!;
  const { status, data } = await privateJson(opts.fetch ?? fetch, `${issuer}/v1/resolve?urn=${encodeURIComponent(urn)}`, {}, 64 * 1024);
  if (status === 404) return null;
  if (status !== 200) throw new Error(`resolve failed: ${status}`);
  const kind = UniversalKind.safeParse(data.is);
  if (data.urn !== urn || data.app !== resource.app || data.kind !== resource.kind || !kind.success) {
    throw new Error("Invalid resolver response");
  }
  return { urn, app: resource.app, kind: resource.kind, is: kind.data, url: privateAddress(data.url).href };
}

function defined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}
