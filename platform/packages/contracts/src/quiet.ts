import * as z from "zod";
import type { EventEnvelope } from "./events.js";

/**
 * Silence as a bus event (ADR 0039). A subscription may declare a quiet
 * watch: when no event it would receive, and that fits `match`, arrives for
 * `after_seconds`, the bus publishes one quiet notice (`QUIET_TYPE`) into the
 * org. The watch re-arms on the next matching event, so a long silence is one
 * notice, not one per window.
 */

/**
 * The type of the bus's quiet notice. Published from `adm://events` as actor
 * `system`/`events`. An event type is `com.admetos.<app>.<noun>.<verb>`, so
 * it sits beside `subscription.paused` and `subscription.resumed`.
 */
export const QUIET_TYPE = "com.admetos.events.subscription.quiet";

/** Shortest and longest quiet window the bus keeps: one minute to thirty days. */
export const MIN_QUIET_SECONDS = 60;
export const MAX_QUIET_SECONDS = 30 * 24 * 60 * 60;

/**
 * What counts as "not quiet". Every field narrows: an event re-arms the watch
 * only when it matches the subscription's filter and each field given here.
 * An empty match means any event the subscription would receive.
 */
export const QuietMatch = z
  .object({
    subject: z.string().min(1).max(256).optional(),
    correlationid: z.string().min(1).max(128).optional(),
  })
  .strict();
export type QuietMatch = z.infer<typeof QuietMatch>;

/** The `quiet` a subscription declares, in its manifest entry and in `POST /v1/subscriptions`. */
export const QuietWatch = z
  .object({
    after_seconds: z.number().int().min(MIN_QUIET_SECONDS).max(MAX_QUIET_SECONDS),
    match: QuietMatch.default({}),
  })
  .strict();
export type QuietWatch = z.infer<typeof QuietWatch>;

/**
 * The `data` of a quiet notice. It names the subscription and the window and
 * echoes the match; it never carries anything from an event, so a notice says
 * only that nothing happened, never what last did.
 */
export const QuietNotice = z
  .object({
    subscriptionId: z.string().min(1).max(128),
    app: z.string().min(1).max(128),
    /** The window that passed with nothing matching: `from` is the last match (or the subscription's creation), `to` is `from` plus `afterSeconds`. */
    window: z.object({
      from: z.string().datetime({ offset: true }),
      to: z.string().datetime({ offset: true }),
      afterSeconds: z.number().int().min(MIN_QUIET_SECONDS).max(MAX_QUIET_SECONDS),
    }),
    match: QuietMatch,
  })
  .strict();
export type QuietNotice = z.infer<typeof QuietNotice>;

/**
 * Whether `event` ends a quiet window under `match`. The subscription's type
 * filter is checked separately (`matchesFilter`). A quiet notice never counts,
 * so a watch on `com.admetos.events.*` cannot keep itself awake.
 */
export function matchesQuiet(match: QuietMatch, event: Pick<EventEnvelope, "type" | "subject" | "correlationid">): boolean {
  if (event.type === QUIET_TYPE) return false;
  if (match.subject !== undefined && event.subject !== match.subject) return false;
  if (match.correlationid !== undefined && event.correlationid !== match.correlationid) return false;
  return true;
}

/**
 * The id of the notice for a window that started at `fromMs`. The same window
 * always gets the same id, so an alarm that fires twice publishes once (the
 * bus stores one event per org and id).
 */
export function quietNoticeId(subscriptionId: string, fromMs: number): string {
  return `quiet_${subscriptionId}_${Math.trunc(fromMs).toString(36)}`;
}
