# 0016 The product map

Status: accepted (2026-12-07)

## Context

Twenty-two repositories, several with their real code on a side branch, built by different teams for different first customers. Read side by side they overlap: three task trackers (Operate, Everest, Company OS Work), four CRMs (Scalar, Everest People and Deals, Company OS Sales, Callix and Glove lead lists), three chats (Operate Chat, Everest team chat, Podium), four memories (Stored, Poggle, Podium, Scalar's agent memory), four agent engines (Cadre, Burst, Swarms, Everest's workforce), and two attempts at the platform layer itself (Company OS's App Store and Connect v1, Company Human). One account in front of that set would still feel like a bundle. The full survey and one page per product are in [`../product-map.md`](../product-map.md).

## Decision

One job per product, one canonical owner per record kind, and every other product reads it through the shared model (`packages/contracts/src/objects.ts`). Products keep their brands, code and design; several change shape.

| # | Decision | Reason grounded in the code |
|---|---|---|
| 1 | **GunkHub goes into Symbolic** as its run trace (decided before this ADR). | A flight recorder is evidence; Symbolic's ShipTruth, Handoff and Flow are built on evidence and need a trace source. |
| 2 | **Callix goes into Marketer** as its revenue proof area and reads Scalar's deals through the shared model (decided before this ADR). Its own CRM view is removed. | Callix proves which consented campaign produced revenue; Marketer runs the campaigns; Scalar holds the deals. |
| 3 | **Operate is the multiplayer home.** Its Inbox is the one "needs you" queue across products. | The deepest work model in the set (hierarchy, plans, approvals, claims, runs, presence), agents and people on the same write path, 184 MCP tools, a ChatGPT plugin, and already on Admetos sign-in, events and agent tokens. |
| 4 | **Everest narrows to the desk**: everything customers send (inquiries, support, email, WhatsApp, bookings), answered by agents with a person approving. People, Deals and Leads go to Scalar; Projects, Goals and Hiring to Operate; Marketing to Marketer; calls and team chat to Podium; SOP text to Company OS; runnable SOPs to Pipes; forms to TellMe. It keeps its workforce engine and its self-hosted edition. | Everest (rebuilt from Chippi) reimplements most of the set in one app. What only it has is real channel connections, a consented outbox with suppression, intake and booking pages, a client portal and the Needs you gate on customer-facing sends. |
| 5 | **Company OS narrows to the company record**: versioned typed documents, branches, Brain, Import, Timeline and record apps (Accounting, Inventory, Product Lab). Its App Store, partner review and Connect v1 give way to the Admetos manifest, store and installations; Sales yields to Scalar, Help desk to Everest, Work and Direction to Operate. | Its core (201 templates, immutable revisions, branches) is unique; its hub layer duplicates ADR 0004 and 0010, and its Sales and Help desk apps are thinner than Scalar and Everest. |
| 6 | **The memory rule**: Company OS holds what the company has decided (reviewed, versioned); Stored holds what agents have learned; Operate holds what is being done. A memory becomes company truth only as a Company OS draft. | Three products answered "what do we know" differently. The rule gives each one question. |
| 7 | **Poggle keeps its brand and becomes the memory coding agents share**: an agent logs what it is doing through hooks, the next agent (any vendor, any machine) picks up where it stopped. It runs on Stored's engine, so what coding agents learn is the workspace's memory too, and Symbolic's Handoff reads it. Its general notes, workflow builder and agent runtime converge on Stored, Pipes and Cadre by port and link. | Its most developed line (534 commits, `claude/poggle-branding`) already is this product; a developer's view of memory deserves its own front door, the way Keep and Docs share one Drive. Brands are kept; shapes change. |
| 8 | **Podium is the one place for talking**: channels, DMs, calls, meetings, phone and SMS. Everest's team chat and calls move there now; Operate's Chat rooms move once Podium channels carry record references and signed events. Podium's memory writes to Stored. | Podium is the only product with floor control for agents in live rooms, phone and SMS, and 34 MCP tools for conversation. |
| 9 | **Cadre is where agents live and work.** Burst becomes Cadre's execution runtime, device computer and native Mac app (the owner's own B01 decision: Burst is infrastructure, Cadre is the product). Swarms becomes Cadre's on-demand workers API, its budgets and policy moving to Govern. Everest's workforce stays until a Cadre bot can take a desk seat; no new engine is built. | Cadre is the most developed agent product (829 commits, web, desktop, mobile, sandboxes, subagents). Burst and Swarms are layers under it, not things a person would sign up for. |
| 10 | **Govern is the authority for every agent**; every product's agent is a profile keyed by the Govern id (ADR 0003, 0011). Its task market posts Operate `work`, not a second tracker. | Already the case in the platform; this ADR applies it to Cadre, Swarms, Podium, Glove, Scalar and Everest. |
| 11 | **Overkill Setup and Onboarding OS go into Symbolic** as its open-source in-repo kit and one of the kit's skills. | Overkill Setup is a context engine, governance and skill registry for coding agents; Symbolic's Context Compiler and Flow are the hosted side of the same thing. Onboarding OS is a skill package. |
| 12 | **Company Human is harvested into the platform and archived.** Identity, orgs, permissions and provisioning are Accounts'; its signed usage ingestion seeds platform metering. Commissions, payouts and creator programs are unbuilt and parked; if revived they belong to Marketer. | It was an earlier attempt at the platform layer; by its own status page only phases 00 to 04 are in progress. |
| 13 | **TellMe owns every form; Pipes owns every procedure that runs; Scalar owns people outside the org and deals; Glove keeps demos and writes leads to Scalar.** | Removes the remaining duplicates (Everest forms, Poggle workflows, Glove leads). |
| 14 | **An approval is a `work` item** (`state: open`, `assignee` the person, linked `about` the thing). | Lets Operate's Inbox show every product's approvals without another universal kind. |
| 15 | **Money travels in app event data**: Scalar's `deal.won` and `deal.lost` carry `amount` (integer minor units) and `currency` beside `object` and `links`. `ObjectCard` is unchanged. | Callix needs closed revenue; the card is meant to draw a row, not to carry ledgers. |
| 17 | **`organization` is a universal kind** (tenth): a company, a customer account, a team outside the workspace. Scalar owns it; a person card may point at one. | Scalar companies, Callix accounts and Everest customer organizations had no shared kind, and a string `org` cannot be linked or merged. |
| 16 | **cloud9 is not a product** (one commit, a README). Chippi and Clusters are on admetos.org without a repository in this set: Chippi is treated as a real-estate edition of Everest's desk with Scalar, Clusters as the public catalog of portable capabilities fed by the store, Overkill Setup's registry and Pipes templates. Both unverified. | Nothing to map in cloud9; the other two are recorded so the site and the map do not disagree silently. |

The resulting set: Accounts, Govern, Operate, Podium, Company OS, Stored, Poggle, Pipes, Cadre, Scalar, Everest, TellMe, Glove, Marketer, Symbolic. Fifteen app ids where there were twenty-two repositories; every brand is kept.

## Consequences

- Each product adds `objects` to its manifest as listed in the product map and starts emitting `object` and `links`; the map's ownership table is the review checklist for those manifests.
- Merges are by port and link, not rewrite: a product that gives something up first links its rows `same_as` the owner's URN, then stops writing, then removes the area. No customer row is deleted.
- The MCP gateway (ADR 0012) shows a connected Claude or ChatGPT one tool family per job.
- Poggle's manifest declares its session and log nouns; its notes converge on Stored. Callix, GunkHub, Burst, Swarms, Overkill Setup, Onboarding OS and Company Human get no app ids.

## Open risks

- **Organization records before the kind existed.** Decision 17 adds the `organization` kind, but Scalar companies, Callix accounts and Everest customer organizations written before it carry only `person.org`, a string. Each must link those rows to an `organization` URN (`person.organization`) before Scalar and Everest converge, or the merge will invent private links.
- **Tool count.** Operate alone advertises 184 tools; through the gateway an org with everything installed exceeds what Claude and ChatGPT handle well. The gateway needs per-app tool budgets or a search tool before the full set is installed.
- **Everest's narrowing is the largest change**: about 100 Convex tables, its own OAuth provider and org model, and an engine. It must follow port, link, stop, remove, and its self-hosted edition must keep working against a non-Admetos issuer (ADR 0001).
- **Five wallets.** Operate, Marketer, Scalar, Swarms and Govern each carry x402 credits. The target is one org wallet in the platform, which does not exist yet; until then each keeps its own and none is extended.
- **Two Operate lines and two Pipes lines** must be reconciled before shared-model work lands on them (Operate's credential hardening branch; Pipes' Looper and Pipes histories).
- **Inbox delivery** depends on subscriptions created at install time (ADR 0013, still proposed) or Operate creating its own per org.
- Chippi and Clusters decisions rest on site copy and Everest's documentation, not code.
