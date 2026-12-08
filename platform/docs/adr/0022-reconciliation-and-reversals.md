# 0022 Reconciling stuck settlements, and reversals

Status: accepted (2026-12-07); updated (2026-12-07): operators resolve settlements, and a reversal restores open budget windows. See "Update" below.

## Context

ADR 0017 left two gaps in the workspace wallet. An x402 settlement the facilitator settled but billing could not credit stays `pending`, "for an operator to reconcile", and nothing reconciled it: the payer's money moved, the wallet did not grow, and nobody was told. And the ledger had no way to give money back: a duplicate charge, a refunded card payment or an import made in error could only be corrected by editing rows the ledger refuses to edit.

Two facts shape the answer. The x402 facilitator protocol has three calls, `/verify`, `/settle` and `/supported`; it has no way to ask what became of a settlement. And the EIP-3009 authorization an x402 payment carries can be executed on chain only once, so the risk in a stuck settlement is never paying twice; it is crediting twice, or never.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **Billing records the facilitator's answer before it credits.** The moment `/settle` succeeds, its transaction reference and payer are written to the pending payment (`facilitator_tx`), then the credit batch runs. `tx_reference`, which is unique, is still set only by the credit. | A credit that fails after the money moved leaves evidence of the settlement, so finishing it needs no guess and no call. |
| 2 | **The cron reconciles** every settlement still `pending` ten minutes after it last changed, at most 20 per run, oldest first. | The worker already has a one-minute cron. A bounded batch keeps a run short however much is stuck. |
| 3 | **Settled: credit exactly once, through the same statements a payer's request uses.** Settled means the facilitator reported a transaction (decision 1), or answers a status lookup with one. The credit is guarded by the payment's claim (state `pending`) and the intent's claim (state `settling`), and `tx_reference` is unique, so two runs, or a run and a payer's retry, credit once. A transaction already credited for another payment is handed to an operator. | One way money enters a wallet from x402, whichever path finishes it. |
| 4 | **Failed or unknown: close it and free nothing.** When a facilitator that can be asked says the settlement failed, or that it holds no record of it, the payment becomes `failed` and its intent `void`. A void intent takes no payment, and a failed nonce can only be retried against its own intent, so neither can settle again. The payer asks for a new challenge. | Reopening either would let the same authorization race a settlement that might still land. |
| 5 | **Anything else goes to a person.** The facilitator cannot be asked (the HTTP x402 adapter, since the protocol has no status call), it is not the facilitator that took the payment, the intent no longer matches the payment's claim, or the facilitator stays unreachable for six runs: the payment becomes `needs_operator` and the nonce stays taken. A lookup that times out (5 seconds) or errors is retried on a later run, never read as an answer. | A machine decides only from evidence. Where there is none, a person checks the chain. |
| 6 | **Operators are the platform's operators**: a person whose user id is in `OPERATOR_USER_IDS` (the same list as Accounts), calling with their own owner or admin token carrying `org:admin`. Never a machine or agent token. `GET /v1/operator/settlements` lists `needs_operator` settlements (or, with `state=pending`, stale pending ones) across workspaces. | One list of operators across the platform. A person's own consented token, so a product's credentials can never reach it. |
| 7 | **Reversals are new ledger lines of kind `reversal`**, whose `ref` names the line they reverse. A charge (`usage`, `capture`) comes back to the wallet; a credit (`topup`, `import`) is taken back after the money went back to the payer outside billing. Holds, releases and reversals are not reversible. | The ledger stays append-only (ADR 0017, decision 3) and every correction is visible beside what it corrects. |
| 8 | **A line can never be given back more than it moved.** A `reversal_limits` row per line holds what has been given back, and the named CHECK `reversal_limit` refuses a batch that would pass the line's amount, so racing reversals cannot exceed it. Taking back a credit is still bound by `wallet_funds`: never an overdraft. | The database is the guard, as it is for spending. |
| 9 | **Operators only, idempotent, audited.** `POST /v1/operator/entries/:entryId/reversals` takes an idempotency key (scoped to the line's workspace), an amount and a reason. The same key and body answer the first reversal; a different body is a conflict. Each reversal, and each reconciliation decision, writes an append-only `audit_log` row in the same batch: actor, action, workspace, target, ids and amounts. | Moving money by hand is the action an audit trail exists for. |
| 10 | **Superseded by U2 below.** ~~A reversal does not change budget counters.~~ It corrects the wallet, not what a window spent. | Which budgets a past charge counted against is not recorded on the line, and rewriting a closed window would change history Govern already acted on. |
| 11 | **A reversal is a bus event**, `com.admetos.billing.entry.reversed`, with a link `about` the reversed line (`urn:admetos:billing:entry:<id>`). | Govern and the console see corrections the way they see spending. |
| 12 | **The schema change is one forward-only migration** (`0002_reconcile_and_reversals.sql`). SQLite cannot change a CHECK in place, so the ledger, top-up intents and x402 payments are rebuilt: create, copy every row with its id and sequence number, drop, rename, recreate indexes and triggers. A test applies every migration from empty, and 0002 over data written under 0001. | D1 applies migrations in order once; nothing is rewritten in place. |

## Consequences

- `LEDGER_KINDS`, `BILLING_EVENT_TYPES` and `BILLING_ERRORS` (`not_reversible`, `over_reversal`) grow in `@admetos/contracts`, with `ReversalRequest`, `SettlementState` and `OperatorSettlement`. A consumer that switches over ledger kinds handles `reversal`.
- Billing reads `OPERATOR_USER_IDS`; unset, nobody is an operator and both routes answer 403.
- With the HTTP facilitator, a settlement interrupted before `/settle` answered always reaches an operator. That is rare (the request must die inside the facilitator call) and it is the honest outcome.
- `Facilitator.status` is optional in the port. The development mock implements it (it settles anything, so it reports anything as settled).

## Open risks

- ~~**Resolving `needs_operator` has no route yet.**~~ Closed by U1 below.
- **A chain lookup would decide most of them.** EIP-3009 tokens answer `authorizationState(payer, nonce)`. A reconciler adapter that asks the chain (an RPC endpoint, behind the same port) would turn most `needs_operator` cases into decisions; it needs an RPC provider and is not built.
- **Refunds do not move money.** A reversal records that money went back; the card refund or the on-chain transfer is made outside billing.

## Update (2026-12-07)

Two follow-ups close what this ADR left open: an operator could see a settlement in `needs_operator` but not resolve it, and decision 10 left an agent blocked by spending an operator had already given back.

| # | Decision | Reason |
|---|---|---|
| U1 | **Operators resolve settlements.** `POST /v1/operator/settlements/:nonce/resolution`, for a settlement in `needs_operator` only, says `settled` or `failed`. `settled` requires the on-chain transaction the operator verified and credits the intent through the same guarded statements a payer's request and the reconciler use (`x402CreditStatements`, now guarded by the payment's state `needs_operator` instead of `pending`), with `tx_reference` still unique; a transaction other than the one the facilitator reported is refused, and so is an intent no longer `settling` under the payment's claim. `failed` marks the payment `failed` and voids its intent, as decision 4 does. One resolution per settlement (`settlement_resolutions.nonce` is unique), idempotent on a caller key in the settlement's workspace, audited in the same batch with the operator and a required reason. | A person who has checked the chain decides from that evidence, through the one path money enters a wallet from x402; nothing is edited by hand in the database. |
| U2 | **A reversal of a charge restores the budgets it counted against, in windows still open.** Each `usage` line now records its budgets and windows (`charge_counters`, as a hold already records its own); a capture uses its hold's. A reversal of a charge lowers those counters by the amount given back, never below zero, where the window is still the one the budget counts in (today, this month, or `total`). A closed window is not touched. A charge that recorded no budgets (written before this update, or before any budget applied) restores nothing. A reversal of a credit changes no budget. The number of budgets restored is in the reversal's audit row. | A budget caps what was spent. A charge given back was not spent, so leaving it on an open window blocks an agent for money it no longer used, often exactly the duplicate charge being corrected. Decision 10's objections hold for what it still refuses: a closed window is history Govern already acted on, and a charge whose budgets were not recorded is not guessed at, because the budgets that apply now need not be the ones that applied then. |

Consequences:

- Migration `0003_resolutions_and_charge_budgets.sql` adds two append-only tables, `settlement_resolutions` and `charge_counters`; nothing existing is rebuilt.
- `BILLING_ERRORS` grows `not_needs_operator`, `intent_mismatch` and `tx_mismatch`; contracts add `SettlementResolution` and `TxReference`.
- A restored counter frees room in the current window only, so an agent at its daily cap can spend again the same day once a duplicate charge is reversed; a reversal the next day leaves yesterday's spending as Govern saw it.
- A chain lookup adapter (open risk above) would still decide most `needs_operator` cases without a person; U1 is the path for the rest.

