import * as z from "zod";

/**
 * Delivery guarantees for what a product publishes to the event bus
 * (ADR 0060). The bus already retries, dead-letters and redelivers what it
 * sends to subscribers (specs/events.md, "Failed deliveries"). This is the
 * other half: the product's own way to the bus.
 *
 * The contract is an outbox. The event row is written in the same
 * transaction as the change it reports, keeps one envelope id and one
 * idempotency key for life, is drained by something that survives the
 * process that wrote it (a cron or a scheduler sweep, never only an
 * in-memory `after()` or a fire-and-forget action), backs off on outages,
 * and ends either published or as a dead letter a person can list and
 * redrive. Every call it makes to Admetos has a deadline, a `traceparent`
 * and one log line naming that trace.
 *
 * Everything here is pure: the decisions a drain makes, so every product's
 * outbox answers them the same way, and the shape of a dead letter, so an
 * operator reads every product's the same way. Products keep their own
 * storage (Postgres, Convex, D1) and copy or import these rules.
 */

/** What one publish attempt came to, as the drain sees it. */
export type PublishVerdict = "published" | "retry" | "dead";

/**
 * How a drain reads the bus's answer to `POST /v1/events` (or a network
 * failure, `status` null). A 2xx is published. A refusal no attempt can
 * change is dead at once: 400 (the envelope is wrong), 403 and 404 (no
 * installation or grant), 422 (`hop_limit`, `cycle`: ADR 0024), and the
 * 429 `unlinked_budget` refusal. Anything else is worth another attempt:
 * a timeout or network failure, 401 (a token that expired in flight; mint a
 * new one), 408, 409, 425, any other 429 and every 5xx.
 */
export function publishVerdict(status: number | null, body?: unknown): PublishVerdict {
  if (status === null) return "retry";
  if (status >= 200 && status < 300) return "published";
  const code = body && typeof body === "object" ? (body as { code?: unknown }).code : undefined;
  if (status === 429) return code === "unlinked_budget" ? "dead" : "retry";
  if (status === 401 || status === 408 || status === 409 || status === 425 || status >= 500) return "retry";
  return "dead";
}

/** The retry schedule every product outbox uses unless it has a reason not to. */
export interface DeliveryPolicy {
  /** Attempts before a row that keeps failing becomes a dead letter. */
  maxAttempts: number;
  /** Delay after the first failed attempt; doubles after each. */
  baseDelayMs: number;
  /** The longest wait between two attempts. */
  maxDelayMs: number;
  /** How long a drain holds a claimed row before another may take it. */
  leaseMs: number;
  /** The deadline on every call to Admetos. */
  callTimeoutMs: number;
}

/**
 * Eight attempts over about two hours (30s, 1m, 2m, 4m, 8m, 16m, 32m), a
 * lease longer than a batch can take (each attempt is at most two calls of
 * ten seconds) and a ten second deadline per call.
 */
export const DEFAULT_DELIVERY_POLICY: Readonly<DeliveryPolicy> = Object.freeze({
  maxAttempts: 8,
  baseDelayMs: 30_000,
  maxDelayMs: 60 * 60_000,
  leaseMs: 11 * 60_000,
  callTimeoutMs: 10_000,
});

/** The wait before the next attempt after `attempts` failed ones: base, doubling, capped. */
export function retryDelayMs(attempts: number, policy: DeliveryPolicy = DEFAULT_DELIVERY_POLICY): number {
  const n = Math.max(1, Math.floor(attempts));
  return Math.min(policy.baseDelayMs * 2 ** (n - 1), policy.maxDelayMs);
}

/** Where an outbox row is: waiting to be sent, sent, or a dead letter. */
export type OutboxStatus = "pending" | "sent" | "dead";

/** The delivery state of one outbox row; products store it beside the envelope. */
export interface DeliveryState {
  status: OutboxStatus;
  attempts: number;
  /** When a pending row is next due; while claimed, when its lease ends. */
  nextAttemptAt: number;
  /** The drain holding the row, while one does. */
  claimId?: string | undefined;
  lastError?: string | undefined;
  sentAt?: number | undefined;
  /** When it became a dead letter. */
  deadAt?: number | undefined;
  /** When a person last put it back. */
  redrivenAt?: number | undefined;
}

/** A new row: pending and due now. */
export function newDelivery(now: number): DeliveryState {
  return { status: "pending", attempts: 0, nextAttemptAt: now };
}

/** A row a drain may claim at `now`: pending, due, and not held by a live lease. */
export function isDue(row: Pick<DeliveryState, "status" | "nextAttemptAt">, now: number): boolean {
  return row.status === "pending" && row.nextAttemptAt <= now;
}

/**
 * Claim a due row: the lease pushes `nextAttemptAt` out, so a second drain
 * does not take it, and a drain that died holding it leaves it to come due
 * again. Null when the row is not due. Write it with a compare-and-set on the
 * `nextAttemptAt` (or claim id) read.
 */
export function claimDelivery(row: DeliveryState, now: number, claimId: string, policy: DeliveryPolicy = DEFAULT_DELIVERY_POLICY): DeliveryState | null {
  if (!isDue(row, now)) return null;
  return { ...row, claimId, nextAttemptAt: now + policy.leaseMs };
}

/**
 * Record one attempt. `claimId` must still hold the row (null: a drain whose
 * lease lapsed settles nothing). A published row is sent; a dead verdict, or
 * a retry that used the last attempt, makes it a dead letter; otherwise it
 * waits out `retryDelayMs`. Errors are clipped to 500 characters and should
 * name the status, never a token or a body.
 */
export function settleDelivery(
  row: DeliveryState,
  claimId: string | undefined,
  verdict: PublishVerdict,
  now: number,
  error?: string,
  policy: DeliveryPolicy = DEFAULT_DELIVERY_POLICY,
): DeliveryState | null {
  if (row.status !== "pending" || row.claimId !== claimId) return null;
  const attempts = row.attempts + 1;
  const base = { ...row, attempts, claimId: undefined };
  if (verdict === "published") return { ...base, status: "sent", sentAt: now, lastError: undefined };
  const lastError = (error ?? verdict).slice(0, 500);
  if (verdict === "dead" || attempts >= policy.maxAttempts) return { ...base, status: "dead", deadAt: now, lastError };
  return { ...base, status: "pending", nextAttemptAt: now + retryDelayMs(attempts, policy), lastError };
}

/**
 * Put a dead letter back: pending, due now, with a fresh set of attempts. The
 * envelope is unchanged, so the bus still dedupes it if an earlier attempt
 * did land. Null for a row that is not a dead letter.
 */
export function redriveDelivery(row: DeliveryState, now: number): DeliveryState | null {
  if (row.status !== "dead") return null;
  return { ...row, status: "pending", attempts: 0, nextAttemptAt: now, claimId: undefined, deadAt: undefined, redrivenAt: now };
}

/**
 * A dead letter as a product lists it to the people who run it: which event,
 * how many attempts, the last error, when. Never the envelope's data, which
 * may name a record the reader cannot see.
 */
export const DeadLetter = z.object({
  eventId: z.string().min(1),
  type: z.string().min(1),
  subject: z.string().optional(),
  orgid: z.string().min(1),
  attempts: z.number().int().min(1),
  error: z.string(),
  failedAt: z.number().int(),
  redrivenAt: z.number().int().optional(),
});
export type DeadLetter = z.infer<typeof DeadLetter>;
