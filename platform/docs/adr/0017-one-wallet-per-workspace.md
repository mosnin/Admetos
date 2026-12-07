# 0017 One wallet per workspace

Status: accepted (2026-12-07)

## Context

Operate, Marketer, Scalar, Swarms and Govern each carry their own credit wallet (ADR 0016, open risks). A person, a team, or an agent working across several products juggles several balances, tops each up separately, and sees no single number for what the workspace has spent. An AI system connected once through the MCP gateway (ADR 0012) cannot spend across products under one budget, and Govern, the authority for every agent (ADR 0003, 0016), cannot cap an agent's spending anywhere but inside one product.

The five wallets also disagree on units: Operate prices a credit in atomic USDC (a tenth of a cent by default), Scalar's credit is a cent, Swarms keeps cents, Marketer keeps dollars to four decimals, and Govern's wallets are demo data. Company Human's signed usage ingestion (harvested by ADR 0016) showed the shape the platform needs: the source system and operation are the deduplication key, a changed body under a used key is a conflict, and windows are UTC calendar periods.

## Decision

The platform runs one billing service (`apps/billing`, Workers and D1, `billing.admetos.org`) that holds one wallet per org. Every product bills it; none keeps a balance of its own. Spec: [`../specs/billing.md`](../specs/billing.md). Contracts: `packages/contracts/src/billing.ts`.

| # | Decision | Reason |
|---|---|---|
| 1 | **The wallet is per org**, the workspace a token names (ADR 0002). A personal space is an org (ADR 0014), so a person alone has a wallet too. | Every token already names exactly one org; the wallet needs no other boundary. |
| 2 | **Money is integer micro-dollars; products meter in credits of 1,000 micro-dollars ($0.001).** The ledger stores micro-dollars; credits are what products send and people read. A product that prices finer may send micro-dollars. | USDC has six decimals, so one atomic unit is exactly one micro-dollar and x402 top-ups convert without rounding; a cent is 10,000; every legacy balance (Operate credits, Scalar cents, Swarms cents, Marketer's four-decimal dollars) converts exactly, so no migration rounds anything away. A credit of a tenth of a cent is the finest price any product charges today. No float touches an amount. |
| 3 | **The ledger is append-only** (triggers refuse UPDATE and DELETE); the wallet's balance and held totals are a cache written in the same transaction as each line. | One record of every movement, with running totals checkable line by line. |
| 4 | **The database is the spending guard.** Named CHECK constraints refuse any write that would take the available balance below zero or a budget over its ceiling, and the whole batch rolls back. | No ordering of concurrent requests can overspend, whatever each one read first. Tests remove the constraints and watch the race tests fail. |
| 5 | **Holds: reserve, then capture or release.** A job reserves its most, charges each step against the hold, and can never charge more than it reserved. Unused holds are released on the final capture, on release, or when they expire. Holds use an optimistic version so racing captures cannot exceed the hold. | An agent's multi-step job cannot overspend the wallet or its budget, and a crashed job does not strand money. |
| 6 | **Budgets are per org, per product or per agent, per UTC day, month or all time, with an optional per-action cap.** Govern's backend sets them (scope `wallet:govern`), as can an owner or admin. Holds count against budgets. Lowering a limit never blocks settling money already reserved. | The caps Govern, Swarms, Operate and Marketer each implemented (per-agent daily, per-action, fleet daily, per-user daily) become one policy over one wallet. |
| 7 | **Every write carries an idempotency key, scoped to (org, app).** The same key and body answers the first result; a different body is a conflict; a refused write leaves no record, so a retry after a top-up works. | Exactly-once charging across retries, timeouts and redeliveries. |
| 8 | **Products meter with machine tokens** at the `urn:admetos:billing` audience: `POST /v1/usage`, `POST /v1/holds`, capture, release, `GET /v1/wallet`. The product is the token's `app`, never a body field; the agent is the Govern id the product verified. Agent tokens are refused: the product meters for its agent. | Same authentication as the bus; a product cannot bill as another. |
| 9 | **One 402 shape.** When the wallet is short, billing answers 402 with an x402 challenge for the workspace's wallet (at least the shortfall, at least a dollar) plus the shortfall. Any product hands that body to an agent unchanged. | An agent paying for Operate, Scalar or Marketer meets one wallet's payment instructions everywhere. |
| 10 | **x402 top-ups settle through a facilitator and fail closed.** Nothing settles without a facilitator, a real receiving address and a six-decimal stablecoin. The mock facilitator exists only by explicit development opt-in and never beside a real one. The amount must equal the intent exactly. The payment nonce is unique across every workspace; a facilitator refusal frees it for a retry of the same intent; a settlement that cannot be credited stays pending for reconciliation rather than freeing the nonce. | Operate's posture, kept, with replay protection that does not depend on a race-free read. |
| 11 | **Card top-ups go through a provider-neutral port.** Stripe is the one adapter and is built only when both its secrets are set. The webhook is verified, the paid amount must match the intent, and the provider's payment reference credits once. | No hosted processor is required to run the platform; a second processor is an adapter, not a rewrite. |
| 12 | **Every ledger line is a bus event** (`com.admetos.billing.wallet.topped_up`, `.wallet.imported`, `.usage.recorded`, `.hold.placed`, `.hold.captured`, `.hold.released`) through a transactional outbox, with the ledger id as the event id. Data is ids and amounts; a line an agent spent links `about` its Govern record. | Govern, the console and products see spending as it happens, through the one backbone (ADR 0006), and the shared graph can answer "what did this agent spend". |

## Migration: no balance is lost

Each product moves its wallets the same way, one workspace at a time:

1. **Freeze.** The product stops selling top-ups and points its buy flow at the platform (`POST /v1/challenges`, `POST /v1/topups/card`). Spending continues locally.
2. **Drain.** In-flight reservations finish or are released, so the local balance is final.
3. **Import once.** The product's backend calls `POST /v1/imports` with the exact balance in micro-dollars and its own wallet id as `legacyWalletId`. An import is unique on (app, legacy wallet id) across every workspace, so the same balance cannot land twice or in two workspaces. It is a ledger line of kind `import`, published as `wallet.imported`, so the workspace sees it in its activity.
4. **Switch.** The product marks its local wallet migrated (kept read-only, with the platform ledger id) and meters only against `POST /v1/usage` and holds. If billing is unreachable it refuses metered actions; it never falls back to a local balance, so two balances are never live at once.
5. **Close.** The operator removes the app from `BILLING_IMPORT_APPS` when its window ends. Imports are refused for every app not listed, so no installed product can mint credits.

A wallet whose workspace has no Admetos org yet (a customer not on Admetos sign-in) stays where it is until the workspace mirrors an org, then follows the same steps.

| Product | Wallet today | Exact conversion | What else moves |
|---|---|---|---|
| Operate | `agentWallets.balance` in credits, per user scope or workspace; `creditPriceAtomic` atomic USDC per credit | `balance × creditPriceAtomic` atomic units = micro-dollars for six-decimal USDC (the default price gives one platform credit per Operate credit) | A workspace wallet goes to the org in `workspaces.admetosOrgId`; a user-scope wallet to that person's personal space. `dailySpendUsdLimit` becomes an org `day` budget; `get_wallet`, `buy_credits` and `settle_payment` read and pay the platform wallet; metered writes in `requireAgentByKey` charge `POST /v1/usage`. Its `payments` and `creditAdjustments` stay as history. |
| Scalar | `User.credits` on a person or a team's workspace account, one credit = $0.01 | `centsToMicros(credits)` | The team's workspace account goes to its org, a person's to their personal space. `CreditLedger` stays as history; `CREDIT_COSTS` become usage charges at ten platform credits per Scalar credit; the x402 top-up and plan-pass routes point at the platform. Monthly plan allotments are a subscription question and stay with Scalar until org subscriptions are decided (open risk below). |
| Marketer | `users.credit_balance_usd` numeric(10,4) | `usdDecimalToMicros(balance)` | `global_daily_cap_usd` becomes a `day` budget for app `marketer`; Stripe credit purchases become platform card top-ups; `x402_payments` and `spend_ledger` stay as history and provider-cost analytics. |
| Swarms | ledger sum per org and currency, USD cents | `centsToMicros(balanceMinor)`; non-USD balances are not imported and are refused for an operator to settle | Its budget ceilings become platform budgets Govern sets (ADR 0016: Swarms becomes Cadre's workers API, its budgets move to Govern). Its holds drain before import. |
| Govern | demo wallets (`src/lib/x402/mock.ts`), no money | nothing to import | Per-agent `budgetLimit`, `dailySpendLimit` and `perActionSpendLimit` become `total` and `day` budgets with a per-action cap, set through `PUT /v1/budgets`. |

## Consequences

- Accounts issues tokens for `urn:admetos:billing` (`BILLING_AUDIENCE`) to apps whose manifest requests a wallet scope, carrying only `BILLING_SCOPES`, the way it does for the bus (done: specs/tokens.md, "Billing tokens"). `wallet:govern` is in `SCOPES`, shown as "Set the workspace wallet's budgets and caps"; only an installation of Govern is expected to use it.
- Billing publishes on the bus as a platform publisher: registered as the first-party app `billing`, it gets a publish-only bus token by client credentials in every workspace without an installation (specs/events.md, "Platform publishers"). Until `BILLING_CLIENT_ID`, `BILLING_CLIENT_SECRET` and `EVENTS_URL` are set, ledger events wait in the outbox.
- A product's own credit prices stay its own; they are now prices in platform credits.
- Refunds and staff adjustments are compensating ledger lines, not edits: `reversal` lines, by an operator (ADR 0022).

## Open risks

- **Subscriptions.** Scalar plans and Marketer purchases mix subscription allotments with prepaid credit. This ADR moves prepaid money; whether plans become org subscriptions on the platform is a separate decision.
- **Reconciliation.** An x402 settlement that moved money but could not be credited stays `pending`. The cron now reconciles it, and hands what it cannot decide to an operator (ADR 0022).
- **Agent attribution is the product's word.** A product names the agent it verified; billing cannot check it. Budgets per agent are as honest as the products installed in the workspace, which an admin chose.
- **Graph volume.** Every agent-attributed line links to the agent in the shared graph. If that proves heavy, links move to holds and daily summaries.
