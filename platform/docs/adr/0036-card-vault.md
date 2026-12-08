# 0036 The card vault: cards kept at the account, paid with by agents within grants

Status: accepted (2026-12-08). Builds on ADR 0011 (agent tokens), 0012 (the gateway), 0020 (erasure), 0023 (rate limits), 0025 and 0026 (policy and the waitpoint), 0029 (traces). Spec: `docs/specs/cards.md`.

## Context

Agents that buy things for people (a domain, a dataset, a seat, a train ticket) need a card. Today each product would have to ask for one, store it or a token for it, and invent its own limits, and an agent working across three products would need three. A person should keep their cards once, at their Admetos account, and say which agents may pay with which card and within what. A workspace pays with cards of its own that belong to it, not to whoever added them.

AgentCard (agentcard.com) is the first provider. Its Vault API covers this case:

- A hosted page (`vault_sessions`) where the card holder enters the card. The integrator names its own user (`external_user_id`) and gets back an AgentCard user id and a card id. It never sees the number.
- Checkout authorizations: the agent's browser pauses a merchant checkout at the payment processor with AgentCard's placeholder card. The integrator posts that paused request with the amount, currency and merchant. The card holder approves on their own device, or AgentCard's standing permission does, and the device sends the real card to the processor. The integrator gets the processor's answer to replay.
- Signed webhooks for sessions linked, cards stored and authorizations decided.

PCI: the Vault path keeps the card number, security code and full expiry off the integrator entirely, so Admetos stays out of PCI DSS scope for it. AgentCard's separate Issuing product (virtual cards it issues) has an endpoint that returns a card number. Using it would bring Admetos into scope. It is not used, and taking it on is an owner decision.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **A separate service, `apps/cards`** (Workers, D1, a Durable Object rate limiter, a one-minute cron), with its own manifest (`id: cards`, first party) and its own MCP endpoint, federated by the gateway as `cards_*`. Accounts reaches it over a service binding (`CardVault` entrypoint) and draws the pages. | Card references and payments are a blast radius of their own; Accounts stays an identity provider. The sibling services (billing, events) set the pattern. |
| 2 | **Admetos never stores, logs or transmits a card number, security code or expiry date it was not shown for display.** Cards are added only on the provider's hosted page. The vault keeps the provider's card id with display data (brand, last four, expiry month and year when the provider shows them, a nickname). A listing that is not display data is refused. The paused checkout request (which carries only the placeholder) is forwarded to the provider and never stored or logged. | Out of PCI scope by construction, and nothing to leak. |
| 3 | **Owners: a person or a workspace.** A person's cards are theirs, and they may grant them to agents in any workspace they are in. A workspace's cards belong to the workspace, and only its owners and admins add, grant or remove them. A personal workspace has no cards of its own; its owner's cards are theirs. Each owner gets a random provider handle, never an Admetos id. | The two cases the owner asked for, and the provider learns nothing it can join across products. |
| 4 | **A grant lets one agent pay with one card in one workspace**, within: a currency, a most per payment, a most per period (rolling day, week or 30 days), optional merchant host names, optional merchant categories where the provider judges them (AgentCard does not, so the page does not offer them), and an end at most 365 days out. At most 50 grants a card, 20 cards an owner. | What a person can judge in one look, and nothing open ended. |
| 5 | **`pay` is a tool like any other, behind the gateway**: effect `external`, area `billing`, compensation `cancel_payment`, observe `get_payment`, no `environment`, with declared facts (amount, currency, merchant, grant) for mandates (ADR 0031). Govern's floor holds it for approval through the waitpoint (ADR 0026) before it reaches the vault. Only agents pay; a person's token is refused. | One choke point for every irreversible call; the card is not a way around it. |
| 6 | **The vault reserves before anything moves.** `pay` checks the grant (this agent, this workspace, active, unexpired, currency, per-payment cap, merchant) and reserves the amount against the period limit in one guarded insert, so two payments racing cannot both fit where one does. Payments still in flight count until they end. | The limit is a guarantee, not a report. |
| 7 | **Money is integer minor units with an ISO 4217 code; every payment carries an idempotency key.** The same key with the same arguments answers the first payment; with other arguments it is refused. | No float near money, and an agent retrying cannot pay twice. |
| 8 | **The checkout is a one-time, short-lived credential.** `pay` answers a URL under the vault's own origin and a `chk_` token; the agent sends the paused request once within 15 minutes, then reads until the card holder answers. The SDK (`@admetos/sdk/cards`) only sends to an https vault checkout URL and follows no redirect. The vault never fetches the paused request's URL itself. | The credential is worth one payment for minutes, and nothing in the path can be pointed at an internal address. |
| 9 | **Events**: `com.admetos.cards.card.added`, `card.removed`, `grant.changed`, `spend.requested`, `spend.settled`, `spend.declined`. Payloads are ids, amounts, currencies, a grant's limits and a closed reason; never brand, last four, merchant or a person's name. Each is written to an outbox in the same batch as the change, with an audit row, guarded on the change itself. | A change and its record are one fact. Merchant names stay out of events because what a person buys is not every app's business. |
| 10 | **Lifecycle events end access at once, handed over by Accounts directly.** Accounts' publisher passes `member.removed`, `agent.revoked`, `installation.removed`, `organization.deleted` and `person.erased` to the vault over the binding after the bus takes them; a batch counts as sent only when the vault took it too, and the vault deduplicates by event id. A member who leaves: their cards stop paying for that workspace's agents and the workspace cards they added leave with them. An agent revoked: its grants end. The vault or Govern removed from a workspace, or the workspace deleted: every grant there ends, and a deleted workspace's cards leave. Unsent checkouts are cancelled. | A bus subscription adds minutes of delivery delay and a failure mode where money could still move. The conformance kit's two lifecycle declaration rules expect a subscription, so they fail for this manifest; the tests record that and test each reaction instead. |
| 11 | **Erasure deletes the person's card references, hosted pages and handle, and asks the provider to disconnect** each provider account no remaining card rests on. The cards stay the holder's at the provider. | ADR 0020: Admetos forgets; the person's bank relationship is theirs. |
| 12 | **A provider-neutral port (`CardProvider`)** with AgentCard as the first adapter and a deterministic offline fake (`fakeProvider`). Only the composition root names AgentCard. Without its three secrets the vault refuses everything card related; `CARDS_ALLOW_FAKE=1` is for local development only. | Another provider (an issuer, a network token service) is an adapter, not a rewrite, and every test runs offline. |
| 13 | **Rate limits** per caller and per workspace on the MCP endpoint, per address on checkouts, webhooks and unauthenticated requests, and on hosted pages an owner may open in an hour (ADR 0023). Every outbound call carries the W3C `traceparent` and a deadline (ADR 0029), and refuses redirects. | The same floor as every other service. |

## Rejected

- **Admetos stores card tokens itself** (a PSP vault in our own account). It is the same reference with us holding the processor relationship, and it puts the merchant integration on us.
- **AgentCard Issuing (virtual cards).** Its credentials endpoint returns the card number; that is PCI scope. An owner call, below.
- **Grants as mandates.** A mandate (ADR 0031) bounds a set of calls Govern approves; a grant bounds what a card may be used for at all. They compose: a mandate can cover `pay` within a grant. Folding them together would let a mandate widen a card's limits.
- **Lifecycle over a bus subscription.** See decision 10.
- **Merchant names on events.** See decision 9.

## Consequences

- Contracts: `packages/contracts/src/cards.ts` (ids, owners, grants, payments, events, the service interface, `CARD_TOOLS`, `toMinorUnits` and `formatMinor`), the `cards:pay` scope, `cards` among the platform publishers.
- SDK: `@admetos/sdk/cards` (`sendCheckout`, `readCheckout`, `waitForCheckout`).
- Accounts: `/cards` for a person, `/orgs/:org/cards` for owners and admins, links from the account and workspace pages, the `CARDS` binding, the composite publisher.
- The vault's audit rows live in its own database; the Accounts audit page does not show them yet.
- Products adopt it by letting their agents call `cards_pay` through the gateway; none does yet.

## Open owner calls

- **Going live** needs AgentCard Vault credentials (an invitation), production mode, the webhook endpoint registered, and the return URL registered. Listed in `docs/specs/cards.md`.
- **Issuing.** Whether Admetos ever issues its own virtual cards, and takes on PCI scope to do it.
