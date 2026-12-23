import { EventObjectData, type EventEnvelope, type Link } from "@admetos/contracts";
import { createEvent, eventId } from "@admetos/sdk/events";
import { CANDOR_APP, candorUrn, type DeclaredNoun } from "./ids.js";

/**
 * The events M4 adds (specs/candor.md, "Events"). Each is an origin event
 * (its own correlation, hop 0) with an idempotency key naming the change,
 * published from the outbox as Candor (ADR 0078 "Not yet": agent
 * attribution). `data` holds ids, counts and pseudonyms only: never a title,
 * an address, a name or a reviewer's words. A card's title is the kind of
 * record ("Access request"), never anything a person or a guest typed.
 */
export const ACCESS_EVENT_TYPES = {
  requested: "com.admetos.candor.access.requested",
  granted: "com.admetos.candor.access.granted",
  denied: "com.admetos.candor.access.denied",
  revoked: "com.admetos.candor.access.revoked",
  expired: "com.admetos.candor.access.expired",
} as const;

export const PORTAL_EVENT_TYPES = {
  ndaAccepted: "com.admetos.candor.nda.accepted",
  disclosed: "com.admetos.candor.evidence.disclosed",
  signalRaised: "com.admetos.candor.signal.raised",
} as const;

export const TRUST_PAGE_EVENT_TYPES = {
  published: "com.admetos.candor.trust_page.published",
  rolledBack: "com.admetos.candor.trust_page.rolled_back",
  withdrawn: "com.admetos.candor.trust_page.withdrawn",
  /** A proposed change: a `work` card about the changeset for an owner or admin to publish (decision 7). */
  proposed: "com.admetos.candor.trust_page.proposed",
  /** The proposal's card closes: `done` when it was published, `canceled` when another version superseded it. */
  proposalClosed: "com.admetos.candor.trust_page.proposal_closed",
} as const;

export const LOG_EVENT_TYPES = {
  anchored: "com.admetos.candor.disclosure_log.anchored",
} as const;

/** Every type M4 adds, for the manifest. */
export const M4_EVENT_TYPES = [...Object.values(ACCESS_EVENT_TYPES), ...Object.values(PORTAL_EVENT_TYPES), ...Object.values(TRUST_PAGE_EVENT_TYPES), ...Object.values(LOG_EVENT_TYPES)];

/** M5: a security review's life, as a `work` card (ADR 0078 decision 7). */
export const REVIEW_EVENT_TYPES = {
  received: "com.admetos.candor.review.received",
  drafted: "com.admetos.candor.review.drafted",
  approved: "com.admetos.candor.review.approved",
  submitted: "com.admetos.candor.review.submitted",
  archived: "com.admetos.candor.review.archived",
} as const;

/** M5: one item's approval, its own `work` card in the Inbox (decision 7, amended in M5: review_item is declared). */
export const REVIEW_ITEM_EVENT_TYPES = {
  proposed: "com.admetos.candor.review_item.proposed",
  approved: "com.admetos.candor.review_item.approved",
  canceled: "com.admetos.candor.review_item.canceled",
} as const;

/** M5: the library of approved answers (decision 12). */
export const ANSWER_EVENT_TYPES = {
  proposed: "com.admetos.candor.answer.proposed",
  approved: "com.admetos.candor.answer.approved",
  stale: "com.admetos.candor.answer.stale",
  retired: "com.admetos.candor.answer.retired",
} as const;

/** Every type M5 adds, for the manifest. */
export const M5_EVENT_TYPES = [...Object.values(REVIEW_EVENT_TYPES), ...Object.values(REVIEW_ITEM_EVENT_TYPES), ...Object.values(ANSWER_EVENT_TYPES)];

export type WorkState = "open" | "active" | "done" | "canceled";

/** The card an access request's events carry: a `work` item the Inbox shows while it is `open` (ADR 0016 #14). */
export function requestCard(state: WorkState, evidenceUrns: readonly string[]) {
  const links: Link[] = evidenceUrns.slice(0, 20).map((urn) => ({ rel: "about", urn, is: "document" }));
  return EventObjectData.parse({ object: { is: "work", title: "Access request", state }, links });
}

export interface CandorEventInput {
  type: string;
  org: string;
  /** The record the event is about; absent for an event about the workspace's log. */
  subject?: { noun: DeclaredNoun; id: string };
  data: Record<string, unknown>;
  /** Names the change, so a replay of the same change reuses the key. */
  key: string;
}

export function candorEvent(input: CandorEventInput): EventEnvelope {
  const id = eventId();
  const verb = input.type.slice(`com.admetos.${CANDOR_APP}.`.length);
  return createEvent({
    source: `adm://${CANDOR_APP}`,
    type: input.type,
    ...(input.subject ? { subject: candorUrn(input.subject.noun, input.subject.id) } : {}),
    orgid: input.org,
    actortype: "system",
    actorid: CANDOR_APP,
    id,
    correlationid: id,
    hopcount: 0,
    idempotencykey: `candor.${verb}:${input.key}`,
    data: { org: input.org, ...input.data },
  });
}
