# Cards: the vault agents pay from

Decision: [ADR 0036](../adr/0036-card-vault.md). Contracts: `packages/contracts/src/cards.ts`. Service: `apps/cards` (Workers, D1, a Durable Object rate limiter, a one-minute cron). Pages: `apps/accounts/src/cards.ts`. Agent helper: `@admetos/sdk/cards`.

Admetos never holds a card number, security code or full expiry. A card is added on the provider's hosted page; the vault keeps the provider's card id and display data (brand, last four, expiry month and year when shown, a nickname).

## Global MCP

The [Cards tool inventory](mcp-products.md#cards) distinguishes agent-only `cards_pay` from the two reads and cancellation. A delegated payment must pass live grant, policy, amount, [operation ownership](../adr/0081-mcp-execution.md) and explicit host credential handling checks. Keep issued payment credentials out of transcripts, logs, prompts, receipts and shared caches. See [gateway safeguards](mcp-gateway.md) and [connection permissions](mcp-permissions.md).

## Objects

| Object | Id | What |
|---|---|---|
| Card | `crd_…` | A reference to a card at the provider. Owner `{kind: "person", userId}` or `{kind: "org", orgId}`. Status `active` or `removed`. |
| Grant | `cgr_…` | One agent in one workspace may pay with one card. Limits: `currency`, `perPayment`, `periodLimit`, `period` (`day`, `week`, `month` = 30 days, rolling), `merchants` (host names, empty = any), `categories` (only where the provider supports them), `expiresAt` (at most 365 days). Status `active` or `ended`, with a reason. |
| Payment | `cpy_…` | One amount reserved against a grant. Statuses: `authorized` (reserved, checkout not sent), `awaiting_approval`, `approved`, `settled`, `declined`, `expired`, `canceled`, `unconfirmed` (the card holder's device started paying and nobody can say how it ended). Everything but `declined`, `expired` and `canceled` counts against the period. |

Amounts are integer minor units with an ISO 4217 code (`toMinorUnits("12.50", "USD")` is 1250; `formatMinor(1250, "USD")` is `12.50 USD`). Limits per owner: 20 cards, 50 grants a card, 10 hosted pages an hour.

## Who does what

| Who | May |
|---|---|
| A person, on `/cards` | Add their own cards, grant them to live agents in any workspace they are in, stop grants, remove cards, see the payments made with them. |
| A workspace owner or admin, on `/orgs/:org/cards` | The same for the workspace's cards, granted to that workspace's agents only. A personal workspace has no cards of its own. |
| An agent, over the gateway (`cards_*`) | List its grants, pay within one, read and cancel its own payments. |
| A person in the workspace, over the gateway | List their own cards; owners and admins read and cancel any payment in the workspace. Only agents pay. |

## Tools (`CARD_TOOLS`, manifest `apps/cards/admetos.app.json`)

| Tool | Effect | Arguments | Answers |
|---|---|---|---|
| `list_cards` | read | none | An agent: its grants with what is left this period. A person: their cards, display data only. |
| `pay` | external, area `billing`, compensation `cancel_payment`, observe `get_payment` on grant, merchant, amount and currency, no `environment`; facts `amount`, `currency`, `merchant`, `grant` | `grantId, merchantDomain, amount, currency, description, idempotencyKey` | The payment, plus `checkoutUrl` and `checkoutToken` while it is `authorized`. |
| `get_payment` | read | `paymentId` | Where it stands. |
| `cancel_payment` | write | `paymentId` | Cancelled before the card was used, or a refusal once the device started paying. |

The gateway holds every `pay` for approval under the floor (ADR 0025, 0026) before the vault sees it. Refusals answer as tool errors with a code: `over_payment_limit`, `over_period_limit`, `merchant_not_allowed`, `currency_mismatch`, `grant_ended`, `card_removed`, `idempotency_conflict`, `agents_only`, `not_found`, `invalid`.

## Paying

1. The agent calls `cards_pay`. Approved, the vault reserves the amount and answers a checkout URL (`<PUBLIC_URL>/v1/payments/<id>/checkout`) and a one-time `chk_` token, good for 15 minutes.
2. The agent's browser pauses the merchant's checkout at the payment processor with the provider's placeholder card.
3. `sendCheckout` posts `{psp, request}` once. The vault forwards it to the provider with the reserved amount, currency and merchant; it never stores, logs or fetches it.
4. `waitForCheckout` reads until the card holder answers. Approved, the answer carries the processor's `response` to replay into the paused request.

| Route | Auth | |
|---|---|---|
| `POST /mcp` | Bearer token for `urn:admetos:app:cards` with `cards:pay` | MCP, JSON answers. |
| `POST /v1/payments/:id/checkout` | Bearer `chk_…` | Send the paused request, once (`409 checkout_closed` after). |
| `GET /v1/payments/:id/checkout` | Bearer `chk_…` | Read; `slow_down` with `retry-after` when reading too often. |
| `POST /v1/provider/webhook` | Provider signature, 5 minute window | Sessions linked, cards stored, authorizations decided. Deduplicated by event id. |

## Events (`CARDS_EVENT_TYPES`)

`com.admetos.cards.card.added`, `.card.removed`, `.grant.changed`, `.spend.requested`, `.spend.settled`, `.spend.declined`. Payloads (`CARDS_EVENT_DATA`) are ids, amounts, currencies, a grant's limits and a closed reason. Never brand, last four, merchant or a name. Written to an outbox with an audit row in the same batch as the change; the vault publishes as a platform publisher with client credentials on its first-party client.

## Lifecycle

Accounts hands these to the vault over the binding after the bus takes them (`withCardVault`), and retries the batch if the vault did not take it:

| Event | In the vault |
|---|---|
| `member.removed` | The person's own cards stop paying for that workspace's agents; the workspace cards they added are removed. |
| `agent.revoked` | Its grants end. |
| `installation.removed` (`cards` or `govern`) | Every grant in the workspace ends. |
| `organization.deleted` | Every grant in the workspace ends and its cards are removed. |
| `person.erased` | Every grant on their cards ends; their card references, hosted pages and handle are deleted; the provider is asked to disconnect each account no remaining card rests on. |

Payments not yet sent are cancelled. One sent to the card holder is withdrawn at the provider where it still can be.

## Providers

`CardProvider` (`apps/cards/src/provider.ts`): start and read a hosted page, list display data, authorize, read and cancel an authorization, disconnect a user, read a webhook. Adapters: `agentcardProvider` (AgentCard Vault API) and `fakeProvider` (offline, deterministic, for tests and `CARDS_ALLOW_FAKE=1`). Every call carries `traceparent`, has a deadline and refuses redirects.

## Going live

The vault refuses everything card related until these are set:

| Where | What |
|---|---|
| AgentCard | Vault access (by invitation) and client credentials; the redirect URI `https://accounts.admetos.org/cards`; a webhook endpoint at `https://cards.admetos.org/v1/provider/webhook` for `vault.*` and `checkout_authorization.*` events. Hosts reached: `api.agentcard.sh`, `vault.agentcard.sh`. |
| `apps/cards` secrets | `AGENTCARD_CLIENT_ID`, `AGENTCARD_CLIENT_SECRET`, `AGENTCARD_WEBHOOK_SECRET`, `CARDS_CLIENT_ID`, `CARDS_CLIENT_SECRET`, `EVENTS_URL`. |
| `apps/cards` vars | `AGENTCARD_LIVE=1` for production cards, `AGENTCARD_RETURN_URL`, the D1 `database_id`. |
| Accounts | Register `apps/cards/admetos.app.json` as a first-party app; deploy with the `CARDS` service binding. |
| Gateway | Federate the `cards` MCP endpoint. |
