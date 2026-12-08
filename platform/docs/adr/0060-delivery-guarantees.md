# 0060 A product's way to the bus is an outbox, and every hop keeps the trace

Status: accepted (2026-12-08). Builds on ADR 0018 (the bus), ADR 0024 (hop limits and cycles), ADR 0029 (traces) and ADR 0057 decision 3 (Govern's outbox). Applies to every product that publishes to, or consumes from, the event bus.

## Context

The bus already promises what it sends to subscribers: signed deliveries, retries, dead letters an org can list and redrive (`specs/events.md`, "Failed deliveries"). Nothing promised the other half, a product's own way to the bus, and nothing checked the products' end of a trace. An audit of the code on every product branch, not the docs, found:

| Product | (a) Publish: crash safe, retry, stable id | (b) Consume: signature, dedupe, same transaction, order | (c) Trace: continued in, deadline and traceparent and log line out | (d) Dead letters |
|---|---|---|---|---|
| Operate | Convex scheduler from `emitEvent` inside the mutation, so queued with the change; 3 retries (30s, 2m, 10m); deterministic id and key. A publish action that crashes is lost: nothing sweeps it. | `admetosInboundEvents` dedupe and apply in one mutation; `membershipVersion`; `seq` on holds. | Complete: `admetosFetch` (deadline, child span, one line); `continueTrace` on `/admetos/events` and `/api/mcp`. | Dropped with a warning line. |
| Podium | SQL `admetos_outbox` with a claim compare-and-set; `call.ended` queued in the call's transaction; notes and action items queued after their write, outside it (crash window); 4 retries. | `INSERT OR IGNORE` in the transaction; `membershipVersion`. | Traced, 10s deadline. | Row deleted, warning line. |
| Scalar | Prisma outbox written after the change, not in its transaction (crash window); Inngest cron drain; no claim. | Dedupe in a transaction; `subjectseq`; `membershipVersion`. | Continued in; deadline and traceparent out. | `droppedAt` and `lastError` kept, never listed. |
| Symbolic | Convex outbox row in the transaction plus a scheduled publish, but no sweeper: a crashed publish leaves the row pending for good. A second Postgres outbox is drained every 30s by the worker. | Complete. | Complete. | `dropped` kept, never listed. |
| Pipes | The reference: row in the transaction, 11 minute claim lease, cron recovery every minute, 8 attempts on a doubling backoff. | Complete. | Complete. | `dead` kept for an operator, no list or redrive. |
| Marketer | Publishes nothing. | Signed; `(org, event id)` claim in the transaction; `membershipVersion` (fixed on the branch during this audit). | Continued; deadlines. | Not applicable out; inbound failures are the bus's dead letters. |
| stored.to | Outbox written after the memory is saved in the external engine (crash window); retried only on a later write or the daily cron. | Complete. | Complete. | `dropped` kept, never listed. |
| Everest (Glove) | Convex scheduler, like Operate, without even a row: a crash lost the event, three failures dropped it. **Fixed here.** | Complete. | The webhook proxy dropped the incoming `traceparent`; no log line per call. **Fixed here.** | A warning line. **Fixed here.** |
| Govern | Proposals and mandates through the ADR 0057 outbox; but `agent.status_changed` (the kill switch every product stops an agent on), `agent.deleted`, `approval.decided` and the inbound revocation published after the commit from memory. **Fixed here.** 3 retries. | Complete. | Complete. | Dropped rows pruned after 7 days, never listed. **Fixed here.** |

Three findings matter most. An event can be lost after its change committed (Govern's kill switch, Everest, the publish actions of Operate and Symbolic, and the post-commit windows in Podium, Scalar and stored.to). Every product reads the bus's answers differently (one retries a 409, another drops it). And a dead letter, where one is kept, is visible to nobody: no product lists its own.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **The delivery contract is an outbox.** The event's row is written in the same transaction as the change it reports, keeps one envelope id and idempotency key for life, and is drained by something that outlives the process that wrote it: a cron or a scheduler sweep, never only an `after()` or a fire-and-forget action. | Only a row committed with the change survives a crash between the two. The bus dedupes on the key, so at-least-once draining is exactly once at the bus. |
| 2 | **One reading of the bus's answer** (`publishVerdict` in `@admetos/contracts`): 2xx is published; a network failure, 401 (mint a new token), 408, 409, 425, a 429 other than `unlinked_budget`, and any 5xx are retried; 400, 403, 404, 422 (`hop_limit`, `cycle`) and the `unlinked_budget` 429 are final at once. | A refusal no attempt can change must not be retried for an hour, and a conflict the bus resolves on the next try must not be dropped. |
| 3 | **One schedule** (`DEFAULT_DELIVERY_POLICY`): 8 attempts, 30 seconds doubling, capped at an hour (about an hour in all), an 11 minute claim lease, a 10 second deadline per call. `claimDelivery`, `settleDelivery` and `redriveDelivery` are the transitions, pure, so every product's drain decides the same way whatever it stores rows in. | Pipes' schedule, already proven: long enough to ride out a deploy or a short outage, short enough that a dead letter means a person should look. The lease outlasts a full batch, so two drains never send one row at once. |
| 4 | **A row that fails for good is a dead letter**, kept 30 days in the shape `DeadLetter` (event id, type, subject, org, attempts, last error, when; never the event's data) and listed and redriven by whoever runs the product. A redrive keeps the envelope, so an attempt that did land is deduped. | An event that silently stops is the failure nobody notices. A list in one shape is something an operator, and later the console, can read across products. |
| 5 | **Every call to Admetos carries a deadline and a child span, and writes one line**: `admetos: <METHOD> <path> trace=<id> -> <status>`. A request that arrives with `traceparent` (a delivery, a gateway call) is continued, including through a product's own proxy hop. | ADR 0029's trace stops at the first hop that drops the header or logs nothing; the line is how a person finds the call on the other side. |
| 6 | **The contract is executable.** `checkDelivery` in the conformance kit drives a product's own publisher through a crash, a four day outage with a redrive, and a refusal, against a recording bus, and reports ten rules: `delivery.change-survives-crash`, `identity-stable`, `backoff-respected`, `attempts-bounded`, `dead-letter-listed`, `redrive-publishes`, `refusal-not-retried`, `calls-have-deadlines`, `calls-traced`, `calls-logged`. Products run it in their own suites, against their real publish path with only storage swapped. | A contract in prose drifted in nine products; one in a test cannot. |

## Alternatives and failure modes

- **Post-commit publishing with retries in memory** (`after()`, a fire-and-forget action). Failure mode: a crash, a deploy or a cold-start timeout between the commit and the call loses the event, and nothing knows it was ever owed. This was Govern's kill switch.
- **Publishing inside the transaction.** Failure mode: the change waits on the bus (a 10 second outage becomes a 10 second write, or a failed one), and an event can go out for a change that then rolls back.
- **A shared queue service in front of the bus** (a hosted queue or workflow engine). Failure mode: a second system of record beside each product's database, a new vendor every product must reach, and still a post-commit hop from the product into it. Each product's own database already gives the one property that matters, the row committing with the change; the platform's Durable Objects and D1 are already the bus's own queue.
- **A shared runtime library products import.** Failure mode: none of the products can install the platform packages in CI today (they vendor the kit), and storage differs (Postgres, Convex, Prisma, D1). The rules are pure functions products copy or import, and the kit checks the copy.
- **Retrying forever.** Failure mode: an outbox that grows without bound behind a dead installation, and no point at which a person is told.
- **Dropping after the retries, as most products did.** Failure mode: the bus never stores the event and nobody can see that it is missing.
- **Letting the bus's dead letters cover it.** Failure mode: the bus only knows about events it accepted; an event that never reached it is in no list.

Known failure modes of the chosen option: at-least-once at the product (the bus dedupes); a redrive of an event whose subject changed since publishes the envelope as the drain builds it then (Everest rebuilds from the record at each attempt, with the same id); the dead-letter list is an operator surface, not yet in the console.

## Invariants, as tests

- `platform/packages/conformance/test/delivery.test.ts`: a reference outbox built only from the contract's transitions passes all ten rules; each common fault fails the rule that names it (publishing from memory after the commit, a fresh id per attempt, retrying forever, retrying at once, retrying a refusal, a call with no deadline, a call with no log line); `publishVerdict`, `retryDelayMs`, the lease and redrive behave as above; a rule named not applicable needs a reason.
- Govern, `src/lib/admetos/delivery.test.ts`: the conformance delivery rules over the real `buildEnvelope`, `drainOutbox`, `publishToBus`, `timedFetch` and `tracedFetch`. `src/lib/admetos/bus.test.ts`: retries follow the policy's backoff, then drop.
- Everest, `scripts/tests/admetos-delivery.test.ts`: the conformance delivery rules over the real `scheduleAdmetosEvent`, the outbox mutations and `drainOnce`, on the in-memory Convex database; a delivery's trace continues through the webhook proxy as a new span with a deadline and a log line. `scripts/tests/admetos-conformance.test.ts`: tool annotations agree with the manifest's effects.

## Migration path

1. The contract and the kit ship first (`@admetos/contracts` delivery, kit 0.8.0). Nothing existing changes: `checkDelivery` is a separate entry point, so a product's `runConformance` result is the same until it opts in.
2. A product adopts by writing its event row in the change's transaction (a data-modifying CTE in Postgres, the mutation itself in Convex), draining it on the contract's schedule from a cron, keeping dead letters with an operator list and redrive, and adding a `checkDelivery` test against its real publish path.
3. Rows already pending keep draining under the new schedule. In Everest, scheduled publishes from before the deploy arrive at a kept `publish` action that queues them as rows; it can go ten minutes after the deploy. In Govern, the migration backfills `dead_at` for rows already dropped.

## Security boundary

- A dead letter names an event id, a type, a subject URN, an org and the last status; never the envelope's data, a token or a response body beyond the bus's error code. Errors are clipped to 500 characters.
- Listing and redriving are operator acts: Govern's route is behind `CRON_SECRET`, compared in constant time; Everest's are internal Convex functions reachable only with a deploy key. Neither is reachable by an org member or an agent, because a redrive republishes on the product's machine token.
- A redrive cannot change what is sent: the envelope (Govern) or the record's current card under the same id (Everest), so the bus dedupes a duplicate and the hop and cycle rules of ADR 0024 still apply.
- Trace ids travel only in headers and log lines. Only the path is logged, never a query, header or body.

## Solo account

Nothing to do and nothing new to see. A solo account's events are drained the same way, and a solo owner never meets a dead letter unless the deployment's operator does.

## Product adoption

| Product | State after this ADR |
|---|---|
| Govern | Adopted (this change): the four post-commit events are in the transactional outbox; the policy schedule; dead letters kept 30 days, listed and redriven at `/api/cron/admetos-events/dead-letters`; `checkDelivery` in its suite. `agent.registered` stays post-commit, because the registry identity it links is minted after the transaction (named below). |
| Everest | Adopted (this change): `admetosOutbox` table, drain on schedule and cron, dead letters by `npx convex run`, trace continued through the webhook proxy, one log line per call, `checkDelivery` in its suite. |
| Pipes | Already meets 1 to 3 and 5; needs a dead-letter list and redrive and the `checkDelivery` test. |
| Operate, Symbolic | Need a sweeper for rows (or scheduled actions) a crashed publish left behind, and a dead-letter list. |
| Podium, Scalar, stored.to | Need the event row written inside the change's transaction (notes and action items in Podium; every write in Scalar; stored.to after the engine save, which needs an intent row first), then the list. |
| Marketer | Publishes nothing; consumes to the contract. |

## Owner steps

- Govern: apply `supabase/migrations/20261227_admetos_outbox_dead_letters.sql` (adds `dead_at`, `redriven_at` and an index; rollback beside it). The existing cron at `/api/cron/admetos-events` stays every minute. To read dead letters: `GET /api/cron/admetos-events/dead-letters` with `Authorization: Bearer $CRON_SECRET`; to redrive, `POST` the same path with `{"id": "<event id>"}`.
- Everest: deploy Convex (`npx convex deploy`) for the new `admetosOutbox` table and the `drain the Admetos outbox` cron. No new environment variables.
- Admetos: none. The platform commit ships only the contract and the kit.

## Not yet

- The console does not show product dead letters; it shows the bus's. A product endpoint in the `DeadLetter` shape is the step that would let it.
- Govern's `agent.registered` publishes after the commit (its `same_as` registry identity does not exist until after the transaction); a crash in that window loses the registration event, which the registry ledger follow-up partly covers.
- Operate's and Symbolic's crashed publish actions, Podium's notes and action items, Scalar's writes and stored.to's engine saves keep their windows until each adopts.
