# Billing: one wallet per workspace

Decisions: [ADR 0017](../adr/0017-one-wallet-per-workspace.md), [ADR 0022](../adr/0022-reconciliation-and-reversals.md) (reconciliation, operator resolutions, reversals), [ADR 0023](../adr/0023-rate-limits.md) (rate limits). Contracts: `packages/contracts/src/billing.ts`. Service: `apps/billing` (Workers, D1, a one-minute cron).

## Units

| Unit | Value | Used for |
|---|---|---|
| micro-dollar | $0.000001 | Everything stored: balances, ledger lines, budget counters. One atomic USDC unit. |
| credit | 1,000 micro-dollars ($0.001), `CREDIT_MICROS` | What products send and people read. A wallet shows `availableCredits` (floor); a sub-credit remainder stays as money. |
| cent | 10,000 micro-dollars | Card top-ups, which are whole cents (a multiple of 10 credits). |

Requests take an `Amount`: exactly one of `credits` (positive integer) or `micros` (positive integer, for a product that prices finer than a credit). Helpers: `creditsToMicros`, `microsToCredits`, `centsToMicros`, `usdDecimalToMicros` (exact, refuses more than six decimals), `formatUsd`.

## Authentication

Bearer access tokens at `BILLING_AUDIENCE` (`urn:admetos:billing`), verified offline like the bus. Accounts issues them from a refresh token or client credentials, to an app whose manifest asks for a wallet scope, and they carry only `BILLING_SCOPES` (`wallet:read`, `wallet:charge`, `wallet:govern`, `org:admin`); see specs/tokens.md, "Billing tokens". The org is `org.id`; nothing reads or writes across orgs. The product a metering call bills for is the token's `app` claim, never the body. Agent tokens are refused: a product meters on its agent's behalf and names it with `agentId` (the Govern id it verified).

| Scope | Grants |
|---|---|
| `wallet:read` | Read the wallet, ledger and budgets; ask for a top-up challenge. |
| `wallet:charge` | Meter usage, place and settle holds (the token's own app's holds only). |
| `wallet:govern` | Set budgets, for Govern's backend (`BUDGET_AUTHORITY_APP`). A registered scope; people see it as "Set the workspace wallet's budgets and caps". |
| `org:admin` with role owner or admin | Set budgets; buy credits by card. |

Operators are the platform's operators, not a scope: a person whose user id is in `OPERATOR_USER_IDS` (the same list as Accounts), calling with their own token as an owner or admin with `org:admin`. Machine and agent tokens are never operators. An operator acts across orgs; the token's org does not bound the operator routes.

## Endpoints

| Route | Who | |
|---|---|---|
| `GET /v1/wallet` | `wallet:read` | `{wallet, budgets}`: balance, held, available (micro-dollars and credits), each budget with what it has spent and holds in its current window. |
| `GET /v1/ledger?after=&limit=` | `wallet:read` | The org's ledger in order, keyset-paginated by line id. |
| `POST /v1/meter/inspect` | Machine `wallet:charge` | Read one exact request or the current state for a release. No new wallet operation. Uses the read limiter. |
| `POST /v1/meter/submit` | Machine `wallet:charge` | Submit an approved usage debit, hold, capture or release with the existing wallet engine. Uses the metering limiter. |
| `POST /v1/usage` | `wallet:charge` | `{idempotencyKey, credits or micros, meter, quantity?, agentId?, description?}`. Charges now. 201 `{entry, wallet}`. |
| `POST /v1/holds` | `wallet:charge` | `{idempotencyKey, credits or micros, agentId?, meter?, ttlSeconds?}` (30 s to 7 days, default 15 min). 201 `{hold}`. |
| `GET /v1/holds/:id` | `wallet:charge` | The calling app's hold. |
| `POST /v1/holds/:id/capture` | `wallet:charge` | `{idempotencyKey, credits or micros, final?, meter?, quantity?}`. Charges part of the hold; `final`, or using the last of it, releases the rest. 201 `{hold, entry}`. |
| `POST /v1/holds/:id/release` | `wallet:charge` | Releases what is left. Idempotent: a settled hold is answered as it is. |
| `GET /v1/budgets` | `wallet:read` | The org's budgets with current use. |
| `PUT /v1/budgets` | Govern or owner/admin | `{subject, window, limitCredits, perActionCredits?}`. One budget per (subject, window); putting it again replaces it. |
| `DELETE /v1/budgets/:id` | Govern or owner/admin | |
| `POST /v1/challenges` | `wallet:read` or `wallet:charge` | `{credits}`. 200 `{challenge}`: an x402 `PaymentRequired` for this org's wallet. |
| `GET` or `POST /v1/x402/:intentId` | none | Without `X-PAYMENT`: 402 with the challenge. With it: settle and credit. 200 `{settled, intentId, entryId, creditedMicros}` and `X-PAYMENT-RESPONSE`. Never the balance: the payer need not belong to the org. |
| `POST /v1/topups/card` | owner/admin with `org:admin` | `{credits, successUrl, cancelUrl}` (https). 201 `{intentId, checkoutUrl}`. |
| `POST /v1/webhooks/card` | the processor's signature | Credits a paid checkout once. |
| `POST /v1/imports` | `wallet:charge`, a machine token of an app in `BILLING_IMPORT_APPS` | `{idempotencyKey, legacyWalletId, micros}`. Once per (app, legacy wallet id), across all orgs. |
| `GET /v1/operator/settlements?state=&after=&limit=` | an operator | x402 settlements that need a person, across all orgs: `state=needs_operator` (default) or `pending` (still pending past the stale threshold). `{settlements: OperatorSettlement[], next}`, oldest first. |
| `POST /v1/operator/settlements/:nonce/resolution` | an operator | `{outcome: "settled", idempotencyKey, txReference, reason}` or `{outcome: "failed", idempotencyKey, reason}`, for a settlement in `needs_operator` (the nonce URL-encoded). 201 `{settlement, entry}` (`entry` is the credit, null for `failed`). See "Resolving a settlement". |
| `POST /v1/operator/entries/:entryId/reversals` | an operator | `{idempotencyKey, credits or micros, reason}`. Gives back part or all of one ledger line as a `reversal` line. 201 `{entry, reversedMicros, remainingMicros}`. |

## Ledger

Kinds: `topup`, `import`, `usage`, `hold`, `capture`, `release`, `reversal`. Each line carries its signed change to the balance (`amountMicros`) and to what is held (`heldMicros`), and the totals after it. Invariants, all tested:

- The sum of `amountMicros` is the balance; the sum of `heldMicros` is what is held and equals what open holds have left.
- `balance - held >= 0` and `held >= 0` after every line (CHECK `wallet_funds`, `wallet_held`).
- A budget's spent plus held never exceeds the limit its last increasing write was checked against (CHECK `budget_ceiling`).
- Lines are never updated or deleted (triggers).
- A line is never given back more than it moved (CHECK `reversal_limit`).

## Idempotency

Keys are scoped to (org, app). A write that took effect records `(key, route, body fingerprint, result)` in the same transaction. The same key with the same body answers the first result (status 200, header `idempotent-replayed: true`); with a different body, 409 `idempotency_conflict`. A refused write records nothing. Concurrent twins race on the primary key; the loser answers the winner's result.

## Product meter v1

Both [meter routes](../sdk/v1/protocol.md) accept the same strict JSON request up to 16 KiB. Billing verifies the app role, client subject, product id, workspace and scope. The app verifies actor and price. The SDK additionally checks its private grant. The normalized operation shares the existing request key, route, parsed body and transaction even when an earlier write used a legacy endpoint. Keyed observations return 200 with `recorded`, `unseen` or `conflict`. Release observations return `current` with the scoped hold. No read spends, releases, sweeps or opens a payment challenge. A 404 cannot establish that a keyed debit failed.

New keyed submissions return 201. A replay returns 200 with `Idempotent-Replayed: true`. Release returns 200, with that header on an already closed hold. A metering refusal carries a version, request binding and error code only. In particular a 402 on `/v1/meter/submit` carries no payment instructions. Responses omit balances and the ledger of unrelated operations. Keep the original routes for products that use a wallet summary or payment challenge.

## Holds

A hold reserves an amount against the wallet and every applicable budget's current window. Captures move held to spent in those same windows (even if a later window has begun) and never exceed the hold. Each capture and release is guarded by the hold's version, so racing captures settle one at a time. A capture after expiry is refused with `hold_expired`; the cron releases expired holds, and a write refused for funds releases the org's expired holds once and retries.

## Budgets

Subjects: `{kind: "org"}`, `{kind: "app", app}`, `{kind: "agent", agentId}`. Windows: UTC `day`, UTC `month`, `total`. A write is bound by the org's budgets, its app's, and its agent's when it names one. `perActionCredits` caps a single charge or hold (403 `over_per_action_cap`); `limitCredits` caps the window (403 `budget_exceeded`, with the budgets that would be exceeded). Paying does not lift a budget, so these are 403, not 402.

## Reversals

An operator corrects the ledger with a new line, never an edit. A reversal of a charge (`usage`, `capture`) returns that amount to the wallet; a reversal of a credit (`topup`, `import`) takes it back, once the money went back to the payer outside billing (billing moves no money out). `hold`, `release` and `reversal` lines are `not_reversible`. The reversal's `ref` is the reversed line, and it keeps that line's app, agent, hold and meter; its `description` is the operator's reason.

- Never more than the line moved, less earlier reversals of it: 409 `over_reversal` with `remainingMicros`. Racing reversals are bound by `reversal_limit`.
- Taking back a credit never overdraws: 409 `insufficient_funds` (no challenge; topping up is not the answer here).
- Idempotent on the key in the line's org: the same key and body answer the first reversal (200, `idempotent-replayed`); a different body is 409 `idempotency_conflict`; a refused reversal records nothing.
- Budgets: a reversal of a charge gives the amount back to the budgets the charge counted against, in the windows it counted in, while those windows are still open (today for `day`, this month for `month`, always for `total`). A window that has closed is left as it was. A usage line records its budgets when it is written (`charge_counters`); a capture uses its hold's. A charge written before that record existed, or one made before a budget was set, gives nothing back to that budget. A reversal of a credit changes no budget.
- Every reversal writes an `audit_log` row (actor, `ledger.reversed`, org, the reversed line, the new line, amount and how many budgets it restored) in its batch. `audit_log` is append-only.

## Refusals

The 402 challenge in this table applies to the original routes. The optional product meter has the compact refusal above.

| Status | `error` | |
|---|---|---|
| 402 | `insufficient_funds` | Body is an x402 `PaymentRequired` for the org's wallet (at least the shortfall, at least `MIN_CHALLENGE_CREDITS`, a dollar) plus `shortfallMicros`. Without x402 configured: `{error, message, shortfallMicros}`. A product hands the body to an agent unchanged. |
| 403 | `budget_exceeded`, `over_per_action_cap` | |
| 409 | `idempotency_conflict`, `hold_not_open`, `hold_expired`, `over_hold`, `payment_replayed`, `payment_in_progress`, `not_reversible`, `over_reversal`, `not_needs_operator`, `intent_mismatch`, `tx_mismatch` | |
| 429 | `rate_limited` | With `Retry-After` and `retryAfter` in the body. See "Rate limits". |
| 503 | `billing_unavailable` | x402 or card not configured; an x402 settlement that could not be credited (left pending; the cron reconciles it); the rate limiter could not answer for a request limited by address (`Retry-After: 5`). |

## x402

1. A product gets a challenge (`POST /v1/challenges`, or the body of a 402) and gives it to the agent. Its one `accepts` entry names a top-up intent of one org: `resource` is `https://billing.admetos.org/v1/x402/<intent>`, `maxAmountRequired` is exactly the credits in atomic units, `extra` carries `credits`, `orgId`, `intentId`.
2. The agent signs an `exact` authorization and sends it to `resource` in `X-PAYMENT`.
3. Billing checks the shape before any facilitator: version, scheme, network, signature present, amount equal to the intent, receiver equal to `payTo`, validity window. Then it claims the intent and the payment nonce (`<network>:<nonce>`, unique across all orgs), has the facilitator verify and settle, and credits the wallet, the payment and the intent in one guarded transaction.
4. A replay of a settled payment answers its first result; the nonce against another intent is refused. A facilitator refusal frees the nonce and reopens the intent. Intents live 15 minutes past the signing window.

### Reconciliation

The moment the facilitator reports a settlement, billing records its transaction reference on the payment (`facilitator_tx`), then credits. A payment still `pending` ten minutes after it last changed was interrupted; the cron decides it, at most 20 per run, oldest first, one audit row and one log line per decision:

| Evidence | Decision |
|---|---|
| A recorded `facilitator_tx`, or the facilitator, asked now, reports a transaction | Credit, through the same guarded statements as a payer's request: once, whatever else races it. A transaction already credited for another payment goes to an operator. |
| The facilitator, asked now, reports the settlement failed, or has no record of it | The payment is `failed` and its intent `void`: neither the nonce nor the intent can settle again. The payer asks for a new challenge. |
| The facilitator cannot be asked, is not the one that took the payment, or the intent no longer matches | `needs_operator`. The nonce stays taken. |
| The lookup times out (5 s) or fails | Asked again on a later run; after six runs, `needs_operator`. |

The x402 facilitator protocol (`/verify`, `/settle`, `/supported`) has no status call, so the HTTP adapter cannot be asked: a payment interrupted before `/settle` answered reaches an operator. The port's `status` is optional; the development mock implements it. A payment in `needs_operator` answers its payer 409 `payment_in_progress`; a `void` intent answers 409 `payment_invalid`.

### Resolving a settlement

A settlement in `needs_operator` waits for a person, who checks the chain and resolves it at `POST /v1/operator/settlements/:nonce/resolution`:

- `settled`, with `txReference`, the on-chain transaction the operator verified: the intent is credited once, through the same guarded statements as a payer's request and the reconciler (guarded by the payment's claim in state `needs_operator` and the intent's claim in state `settling`). `tx_reference` is unique, so a transaction already credited for another payment is refused (409 `payment_replayed`). A transaction other than the one the facilitator reported (`facilitatorTx`) is refused (409 `tx_mismatch`); an intent no longer `settling` under the payment's claim cannot be credited (409 `intent_mismatch`) and is resolved as `failed` after the payer is refunded outside billing.
- `failed`: the payment becomes `failed` (its reason `operator: <reason>`) and its intent `void`, so neither the nonce nor the intent can settle again. The payer asks for a new challenge.

One resolution per settlement. Idempotent on the key in the settlement's org: the same key and body answer the first resolution (200, `idempotent-replayed`); a different body is 409 `idempotency_conflict`. A settlement that is not `needs_operator` (pending, settled, failed, or resolved by another request) is 409 `not_needs_operator` with its `state`; one that does not exist is 404. Each resolution writes, in its batch, a `settlement_resolutions` row (append-only) and an `audit_log` row: the operator, `x402.resolved_settled` or `x402.resolved_failed`, the org, the nonce, the reason and, when settled, the transaction, credit and amount. A settled resolution's credit is published like any top-up.

Fails closed: no facilitator URL and no mock opt-in, a zero or missing receiving address, or an asset with fewer than six decimals turns x402 off (503). `X402_ALLOW_MOCK=1` enables a mock that moves no money, only when no facilitator URL is set.

## Rate limits

Through the SDK's `RateLimiter` (ADR 0023), with the Durable Object adapter (`RATE_LIMITER`, `RateLimitCounter`). Each limit is a token bucket over a one-minute window.

| Class | Routes | Per principal | Per org |
|---|---|---|---|
| `meter` | `POST /v1/usage`, `POST /v1/holds`, capture, release, `POST /v1/meter/submit` | 1200 | 3000 |
| `read` | `GET /v1/wallet`, `/v1/ledger`, `/v1/budgets`, `/v1/holds/:id`, `POST /v1/meter/inspect` | 300 | 600 |
| `manage` | `PUT` and `DELETE /v1/budgets`, `POST /v1/challenges`, `/v1/topups/card`, `/v1/imports` | 60 | 120 |

A principal is a product (its manifest id, for every client and machine token of it) or a person (their user id), within its org. `RATE_LIMITS`, a var holding JSON `{"<org id>": {"meter": {"principal": n, "org": n}}}`, overrides only what it names; malformed JSON is logged and ignored.

| Limit | Routes | Cap | Counted per |
|---|---|---|---|
| `operator` | every `/v1/operator/*` route | 60 | operator (counted before the operator check, so a caller who is not one is counted too) |
| `unauthenticated` | any request without a valid token: none, one that fails verification, an unknown path | 30 | address |
| `payment` | `GET` and `POST /v1/x402/:intentId` | 20 | address |
| `webhook` | `POST /v1/webhooks/card` | 120 | address |

An address is `CF-Connecting-IP`, an IPv6 address counted by its /64. `/health` is not limited. A refusal is 429 `rate_limited` with `Retry-After`, the exact wait in whole seconds, and logs `billing.rate_limited` (class, which limit, org, the product when one is named; never a token, an address or a person's id). When the limiter cannot answer (an error, or its 1 s deadline), the address limits fail closed (503 `billing_unavailable`, `Retry-After: 5`; the card processor retries) and the others fail open, logged as `billing.ratelimit_unavailable`.

## Card

`CardProvider` is the port (`createCheckout`, `parseWebhook`). Stripe Checkout is the adapter, built only when `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` are both set; one checkout per intent (Stripe idempotency key). The webhook's signature is verified over the raw body within five minutes; a paid checkout credits only if its amount and currency equal the intent, once per provider payment reference.

## Events

One event per ledger line, from an outbox written in the line's transaction and published by the cron with billing's own machine token. `source: adm://billing`, `actortype: system`, `actorid: billing`, `id` = ledger id, `subject` = `urn:admetos:billing:entry:<id>`, `data` = `BillingEventData` (kind, app, agentId, holdId, meter, amounts and totals) plus, when an agent spent, a link `about` `urn:admetos:govern:agent:<id>`.

| Kind | Type |
|---|---|
| topup | `com.admetos.billing.wallet.topped_up` |
| import | `com.admetos.billing.wallet.imported` |
| usage | `com.admetos.billing.usage.recorded` |
| hold | `com.admetos.billing.hold.placed` |
| capture | `com.admetos.billing.hold.captured` |
| release | `com.admetos.billing.hold.released` |
| reversal | `com.admetos.billing.entry.reversed` (also links `about` `urn:admetos:billing:entry:<reversed line>`) |

## Configuration

| Variable | |
|---|---|
| `ISSUER`, `PUBLIC_URL` | Token issuer; this service's public origin. |
| `X402_PAY_TO`, `X402_FACILITATOR_URL`, `X402_NETWORK`, `X402_ASSET`, `X402_ASSET_SYMBOL`, `X402_ASSET_DECIMALS` | x402. Default asset: USDC on Base. |
| `X402_ALLOW_MOCK` | `1` in local development only. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Card top-ups; both or neither. |
| `BILLING_IMPORT_APPS` | Comma-separated apps in their migration window. |
| `OPERATOR_USER_IDS` | Comma-separated user ids of platform operators, the same list as Accounts. Unset: nobody. |
| `RATE_LIMITER` | Durable Object binding of `RateLimitCounter` (wrangler.toml). Unbound (a bare local run): each isolate counts alone. |
| `RATE_LIMITS` | Per-org cap overrides, JSON (see "Rate limits"). |
| `BILLING_CLIENT_ID`, `BILLING_CLIENT_SECRET`, `EVENTS_URL` | Publishing to the bus. Register billing at Accounts as the first-party app `billing` (the id is reserved for a first-party manifest) with `events:publish`, and use its web client. As a platform publisher it gets a publish-only bus token in every workspace without an installation (specs/events.md, "Platform publishers"). |
