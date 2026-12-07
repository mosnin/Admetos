# Billing: one wallet per workspace

Decision: [ADR 0017](../adr/0017-one-wallet-per-workspace.md). Contracts: `packages/contracts/src/billing.ts`. Service: `apps/billing` (Workers, D1, a one-minute cron).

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

## Endpoints

| Route | Who | |
|---|---|---|
| `GET /v1/wallet` | `wallet:read` | `{wallet, budgets}`: balance, held, available (micro-dollars and credits), each budget with what it has spent and holds in its current window. |
| `GET /v1/ledger?after=&limit=` | `wallet:read` | The org's ledger in order, keyset-paginated by line id. |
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

## Ledger

Kinds: `topup`, `import`, `usage`, `hold`, `capture`, `release`. Each line carries its signed change to the balance (`amountMicros`) and to what is held (`heldMicros`), and the totals after it. Invariants, all tested:

- The sum of `amountMicros` is the balance; the sum of `heldMicros` is what is held and equals what open holds have left.
- `balance - held >= 0` and `held >= 0` after every line (CHECK `wallet_funds`, `wallet_held`).
- A budget's spent plus held never exceeds the limit its last increasing write was checked against (CHECK `budget_ceiling`).
- Lines are never updated or deleted (triggers).

## Idempotency

Keys are scoped to (org, app). A write that took effect records `(key, route, body fingerprint, result)` in the same transaction. The same key with the same body answers the first result (status 200, header `idempotent-replayed: true`); with a different body, 409 `idempotency_conflict`. A refused write records nothing. Concurrent twins race on the primary key; the loser answers the winner's result.

## Holds

A hold reserves an amount against the wallet and every applicable budget's current window. Captures move held to spent in those same windows (even if a later window has begun) and never exceed the hold. Each capture and release is guarded by the hold's version, so racing captures settle one at a time. A capture after expiry is refused with `hold_expired`; the cron releases expired holds, and a write refused for funds releases the org's expired holds once and retries.

## Budgets

Subjects: `{kind: "org"}`, `{kind: "app", app}`, `{kind: "agent", agentId}`. Windows: UTC `day`, UTC `month`, `total`. A write is bound by the org's budgets, its app's, and its agent's when it names one. `perActionCredits` caps a single charge or hold (403 `over_per_action_cap`); `limitCredits` caps the window (403 `budget_exceeded`, with the budgets that would be exceeded). Paying does not lift a budget, so these are 403, not 402.

## Refusals

| Status | `error` | |
|---|---|---|
| 402 | `insufficient_funds` | Body is an x402 `PaymentRequired` for the org's wallet (at least the shortfall, at least `MIN_CHALLENGE_CREDITS`, a dollar) plus `shortfallMicros`. Without x402 configured: `{error, message, shortfallMicros}`. A product hands the body to an agent unchanged. |
| 403 | `budget_exceeded`, `over_per_action_cap` | |
| 409 | `idempotency_conflict`, `hold_not_open`, `hold_expired`, `over_hold`, `payment_replayed`, `payment_in_progress` | |
| 503 | `billing_unavailable` | x402 or card not configured; an x402 settlement that could not be credited (left pending for reconciliation). |

## x402

1. A product gets a challenge (`POST /v1/challenges`, or the body of a 402) and gives it to the agent. Its one `accepts` entry names a top-up intent of one org: `resource` is `https://billing.admetos.org/v1/x402/<intent>`, `maxAmountRequired` is exactly the credits in atomic units, `extra` carries `credits`, `orgId`, `intentId`.
2. The agent signs an `exact` authorization and sends it to `resource` in `X-PAYMENT`.
3. Billing checks the shape before any facilitator: version, scheme, network, signature present, amount equal to the intent, receiver equal to `payTo`, validity window. Then it claims the intent and the payment nonce (`<network>:<nonce>`, unique across all orgs), has the facilitator verify and settle, and credits the wallet, the payment and the intent in one guarded transaction.
4. A replay of a settled payment answers its first result; the nonce against another intent is refused. A facilitator refusal frees the nonce and reopens the intent. Intents live 15 minutes past the signing window.

Fails closed: no facilitator URL and no mock opt-in, a zero or missing receiving address, or an asset with fewer than six decimals turns x402 off (503). `X402_ALLOW_MOCK=1` enables a mock that moves no money, only when no facilitator URL is set.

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

## Configuration

| Variable | |
|---|---|
| `ISSUER`, `PUBLIC_URL` | Token issuer; this service's public origin. |
| `X402_PAY_TO`, `X402_FACILITATOR_URL`, `X402_NETWORK`, `X402_ASSET`, `X402_ASSET_SYMBOL`, `X402_ASSET_DECIMALS` | x402. Default asset: USDC on Base. |
| `X402_ALLOW_MOCK` | `1` in local development only. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Card top-ups; both or neither. |
| `BILLING_IMPORT_APPS` | Comma-separated apps in their migration window. |
| `BILLING_CLIENT_ID`, `BILLING_CLIENT_SECRET`, `EVENTS_URL` | Publishing to the bus. Register billing at Accounts as the first-party app `billing` (the id is reserved for a first-party manifest) with `events:publish`, and use its web client. As a platform publisher it gets a publish-only bus token in every workspace without an installation (specs/events.md, "Platform publishers"). |
