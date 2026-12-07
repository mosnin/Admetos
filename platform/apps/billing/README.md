# Admetos Billing

One wallet per workspace (ADR 0017). Every product meters against the org's
wallet here instead of keeping a balance of its own. A Cloudflare Worker with
D1 and a one-minute cron. Spec: [`../../docs/specs/billing.md`](../../docs/specs/billing.md).

- Money is integer micro-dollars; products meter in credits of $0.001.
- The ledger is append-only. Named CHECK constraints refuse any write that
  would overdraw the wallet or exceed a budget, so racing requests cannot overspend.
- Holds reserve a job's maximum; captures charge against it; the rest is released.
- Budgets per org, product or agent, per UTC day, month or all time, set by Govern.
- Every write is idempotent on `(org, app, idempotencyKey)`.
- Top-ups by x402 (facilitator, fail closed, mock only by explicit dev opt-in)
  and by card (provider port; Stripe adapter only when configured).
- Every ledger line is published as a `com.admetos.billing.*` event through an outbox.

```sh
pnpm --filter @admetos/billing test
pnpm --filter @admetos/billing typecheck
```
