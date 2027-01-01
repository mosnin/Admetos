# The Admetos product map

Status: accepted (2026-12-07). Decisions: [ADR 0016](adr/0016-product-map.md).

Every later decision hangs from this page: which product does a job, which one owns a record, and what each product stops doing so the set reads as one system. It was written from the code on every remote branch of every repository, not from the marketing sites. Where the most developed branch is not `main`, the page names it.

## The shape

One Admetos account opens every product, the way one Google account opens Gmail, Calendar, Drive and Meet. A person, a team, a person with their agents, or an autonomous agent signs in once, works in one workspace at a time (an org in code, ADR 0002 and 0015), and reaches every installed product through one MCP address (ADR 0012). Each product has one job a stranger can name in a sentence. Where two products did the same job, one keeps it and the other reads it through the shared model.

| Group | Product | The one job | Absorbs |
|---|---|---|---|
| Account and trust | Accounts (platform) | Who you are, which orgs, which apps are installed | Company Human's identity, teams, permissions, provisioning and metering kernel |
| | Govern | Which agents exist, what they may do, what they did | |
| Work together | **Operate** (the multiplayer home) | What the team and its agents are doing, and what needs you | Everest's projects, goals and hiring; Company OS's Work and Direction |
| | Podium | Talking: calls, meetings, channels, DMs, phone and SMS | Everest's team chat and calls; Operate's standalone Chat rooms, over time |
| | Company OS | What the company is, decides and plans, versioned | Everest's docs and SOP text |
| | Stored | What agents have learned | Poggle's notes and knowledge graph (Poggle keeps its brand on Stored's engine); Podium's memory store |
| | Fabric1 (Pipes) | The procedures people and agents follow, and their runs | Poggle's workflows; Everest's runnable SOPs |
| Agents | Cadre | Your AI teammates, with their own computers | Burst (runtime, Mac app, device), Swarms (on-demand workers) |
| Revenue | Scalar | The CRM: people, companies, deals | Everest's people, deals and leads; Company OS's Sales app; Glove's and Callix's lead lists |
| | Everest | The desk: everything customers send, answered by people and agents | Company OS's Help desk; TellMe-powered intake |
| | TellMe | Forms that interview people | Everest's intake forms |
| | Glove | AI-run live product demos | |
| | Marketer | Make, publish and prove marketing | Callix (revenue proof), Everest's marketing area |
| Build software | Symbolic | The control plane for software built by coding agents | GunkHub, Overkill Setup, Onboarding OS |
| | Poggle | The memory coding agents share | runs on Stored's engine; Handoff reads it |
| Not products | cloud9 | Empty repository | |

What a connected Claude or ChatGPT sees follows the same lines: `operate_*` for work, `podium_*` for talking, `scalar_*` for customers, `companyos_*` for what the company knows, `stored_*` for memory. A model never has to choose between three task tools or three CRMs.

## How records are owned

Nine universal kinds and seven relations (`packages/contracts/src/objects.ts`, ADR 0015). Each kind has one or two canonical owners. Any other product that holds the same thing keeps a local row only as a cache and links it with `same_as` to the owner's URN.

| Kind | Canonical owner | Other products that declare the kind for their own nouns |
|---|---|---|
| person | Scalar (people outside the org). Members of the org are Accounts identities, not records | Everest (conversation participant, `same_as` Scalar), TellMe (respondent), Glove (attendee) |
| agent | Govern | Cadre (bot profile), Operate (agent profile), Podium (seated agent), all keyed by the Govern agent id (ADR 0003) |
| work | Operate | Symbolic (issue, gate criterion), Scalar (deal), Everest (follow-up), Cadre (routine), any app's approval request |
| document | Company OS (the company record), Stored (memory) | Operate (page), Marketer (article, post), TellMe (submission record), Podium (call notes) |
| thread | Podium (internal), Everest (customer conversation) | TellMe (form session), Scalar (email thread), Cadre (bot conversation) |
| message | owner of its thread | |
| meeting | Podium | Glove (demo session), Everest (booking) |
| run | Symbolic (agent run trace, audit), Pipes (workflow run), Cadre (bot run) | Marketer (production, campaign send), Operate (agent run on a task) |
| file | owner of the bytes | Podium (recording), Marketer (media asset), Glove (replay), Everest (upload) |

Two shared-model rules this map adds:

- **An approval is a `work` item.** An app that needs a person (an agent's draft to a customer, an Ads budget, a merge) publishes a `work` card with `state: open`, `assignee` the person, and a link `about` the thing to approve. Operate's Inbox lists every open `work` assigned to you from every app, so "what needs me" has one answer without a tenth kind.
- **Money travels in app data, not in the card.** `ObjectCard` stays small. Scalar's `deal.won` and `deal.lost` events carry `amount` (integer minor units) and `currency` in their own `data` beside `object` and `links`. Callix inside Marketer subscribes to them.

---

## Operate

**What it is.** A work operating system where people and AI agents plan, execute, govern and verify work from one control plane. Repo `Clickup`. The most developed lines are `claude/admetos-platform-exploration-rhl6pw` (386 commits, carries Sign in with Admetos, event publishing, Admetos agent tokens and the Govern pause consumer) and `cursor/oauth-audience-host-hardening-e2b5` (422 commits, credential parsing hardening not yet merged into the Admetos line).

**What is built.** Next.js 15 and Convex. Workspace, space, project, list, task hierarchy with custom statuses, 18 custom field types with a hand-written formula parser, List, Board, Calendar and Gantt views, sprints, goals, time tracking, automations, recurring and scheduled tasks, pages (a markdown-stored Tiptap editor with history and comments), whiteboards, Chat rooms with references, presence, plans (question, option, evidence, decision) with calibration, composed screens and panels as data, an approval queue, agents as first-class principals with roles, budgets, claims, runs and live run events, a hosted MCP server advertising 184 tools, an OAuth 2.1 server and a ChatGPT/Codex plugin package, x402 wallets, a SOC2-shaped admin console. Its Admetos manifest publishes task, comment and sprint events.

**Its job in Admetos.** The multiplayer home. Where a team and its agents see what is being done, by whom, and what needs a person. Its Inbox becomes the one "needs you" queue across products: mentions and approvals of its own, plus every open `work` card any other app assigns to you.

**Owns in the shared model.** `task`, `project`, `goal`, `sprint` as `work`; `page` as `document`; `comment` as `message`; `agent_run` as `run`; `whiteboard` as `document`. Declares `agent` profiles keyed by the Govern id.

**What changes.**
- Declare `objects` in the manifest and add `object` and `links` to every published event.
- Inbox subscribes to `work` events with an `assignee` (needs ADR 0013 or an app-made subscription).
- Takes Everest's Projects, Goals and Hiring areas and Company OS's Work and Direction (tracked goals and requests). The goal a strategy document describes stays a Company OS document, linked `from`.
- Chat rooms stop growing. Podium becomes the place for channels and calls; Operate keeps comments on tasks and pages. Chat mode moves to Podium once Podium channels carry `#[task]` references and signed events.
- Its own OAuth server and agent keys give way to Accounts and the MCP gateway (ADR 0012) once the gateway is live. Its x402 wallet waits for one org wallet (see risks in ADR 0016).
- Merge the credential hardening branch into the Admetos line.

## Company OS

**What it is.** The company's versioned record: everything a business knows about itself (plans, customers, processes, numbers, decisions) as typed documents where every save is a commit. Repo `company-os-web`, most developed branch `claude/sweet-ptolemy-y7ylz2` (344 commits).

**What is built.** Next.js and Convex. Eleven departments, 201 typed templates with real canvas layouts (Business Model Canvas, ICP, OKRs, SOPs, cap table and more), immutable revisions, branches with merge receipts and forward reverts, Brain (answers only from committed context, with sources), Inbox, Work, Direction, Import, Timeline, datasets with row history, apps as manifests over the ledger (Product Lab, Sales, Help desk, Accounting, Inventory), an App Store with partner submission and review, Connect v1 for partner products, MCP with per-department capabilities, Stripe plans, export. Publishes `document.committed`, `document.reverted`, `branch.created`, `branch.merged`.

**Its job in Admetos.** The source of truth for what the company is, decides and plans. Every other product reads from it (Marketer reads the brand and ICP, Scalar reads the ICP and value proposition, Everest reads SOPs and tone of voice, agents read it at session start). It is reviewed and versioned; Stored is not.

**Owns in the shared model.** `document` (every kind of company document) and `revision` as `document`; `dataset_row` for Accounting and Inventory as `document` until a record kind exists.

**What changes.**
- Narrows from hub to record. Connect v1, the App Store, partner submission and review give way to the Admetos manifest, store and installations (ADR 0004, 0010). Its `/developers` pages close.
- Sales app yields to Scalar; Help desk yields to Everest. Both stay readable as views over the shared model, so no company loses rows.
- Work and Direction yield to Operate. Direction keeps showing goals by reading Operate's `goal` cards linked `from` its OKR documents.
- Keeps departments, templates, branches, Brain, Import, Timeline, Accounting, Inventory and Product Lab.
- Agent keys give way to Admetos agent tokens; per-company billing gives way to org billing when the platform has it.
- A Stored memory that should become company truth arrives as a draft on a branch, never as a direct write.

## Everest (Overkill Teams)

**What it is today.** A team operating platform rebuilt from Chippi (a real-estate AI workspace): one multiplayer workspace for a startup's people and agents to run operations, sales, marketing, support, hiring and SOPs. Repo `overkill-team`; `main` holds one commit, the code is on `codex/everest-production-release` (278 commits).

**What is built.** Next.js, Convex (about 550 files, roughly 100 tables) and a workforce agent engine (a Cloudflare Worker on Flue and agent-starter) behind a signed gateway. More than forty dashboard areas: Home, Needs you, Inbox, Desk, People, Deals, Leads, Sales teams, Support (self-hosted Chatwoot), Calls (Retell), Marketing (Metricool), Projects, SOPs, Hiring, Files, Calendar, Docs, Forms, Finance, Sign, Whiteboards, Tables, and embedded self-hosted tools (Metabase, Appsmith, Outline, Activepieces, Vaultwarden, Ember chat). Channel connections (email, WhatsApp through Evolution, chat), a durable email outbox with consent evidence and suppression lists, public intake pages (`/apply`, `/inquire`, `/book`, a client portal), custom domains, its own OAuth provider, an agent store, a Twenty-style design system, and a Company OS connector. Open source and self-hostable.

**Its job in Admetos.** The desk: everything that arrives from outside the company (an inquiry, a support conversation, an email, a WhatsApp message, a booking) lands here, an agent reads it and drafts the reply, and anything customer-facing, public or costly waits for a person. Nothing else in the set does this with real channels, consent and an outbox; Company OS's Help desk is a typed table, not a desk.

**Owns in the shared model.** `conversation` as `thread`, `channel_message` as `message`, `inquiry` and `followup` as `work`, `booking` as `meeting`, `upload` as `file`. Its contacts link `same_as` Scalar `person`.

**What changes.**
- Narrows to the desk. Keeps Home, Needs you, Inbox, Desk, Support, channel connections, the outbox, intake and booking pages, the client portal, custom domains, the workforce engine and the self-hosted edition.
- People, Deals, Leads and Sales teams become Scalar's records, read and written through Scalar's MCP and the shared model. Everest stops owning `deals` and `dealStages`.
- Projects, Goals and Hiring go to Operate; SOP text to Company OS and runnable SOPs to Pipes; Marketing to Marketer; Calls, meetings and team chat to Podium; Docs and Files to Company OS and Operate; intake forms are TellMe forms embedded on Everest's pages.
- Its "Needs you" items are published as `work` cards so they also appear in Operate's Inbox.
- Its own OAuth provider, organizations, teams and invitations give way to Accounts; its role matrix (owners, admins, managers, staff, VAs, agents) stays as app roles over the platform's `owner | admin | member`.
- The embedded open-source tools remain integrations for the self-hosted edition and are not first-party areas in the hosted product.
- Its desk agents keep running on the workforce engine until a Cadre bot can take a desk seat over MCP. No third agent engine is built.
- Purge the remaining real-estate tables (`applications`, `profilePages`, `signingEnvelopes`, `playbookQuestions`) or move them to the Chippi edition.

## Podium

**What it is.** Discord, Slack and Google Meet for teams of people and agents: calls, meetings, voice channels, text channels, DMs, phone numbers and group texts, where agents from any platform join as participants and one floor manager decides who speaks. Repo `podium`, most developed branch `codex/podium-ui02-margin` (58 commits; `main` has one).

**What is built.** Hono server on SQLite or Postgres behind one `Db` interface, React web app, Astro site, a LiveKit agent runtime with floor control, speech and screen vision, packages for floor, brain (notes, action items), decide, rails (agent action policy and approvals), adapters (OpenAI-compatible, webhook, MCP), AgentPhone, billing. An MCP server with 34 `podium_*` tools (calls, meetings, channels, DMs, phone, texts, notes, transcripts, recordings, memory). Better Auth with two-factor and custom roles.

**Its job in Admetos.** Talking. Every real-time conversation between people and agents in the org: the team's channels and DMs, calls, scheduled meetings, phone and SMS.

**Owns in the shared model.** `channel` and `dm` as `thread`, `message` as `message`, `call` and `meeting` as `meeting`, `notes` as `document`, `action_item` as `work` (linked `from` the call, and offered to Operate), `recording` as `file`.

**What changes.**
- Becomes the one chat and call product: Everest's team chat and Retell calls, and over time Operate's Chat rooms, move here.
- Channels learn the `#[Label](kind:id)` reference grammar so a message can point at any Admetos record.
- Its memory tables (`mem_facts`, `mem_episodes`) write to Stored instead of keeping a second memory.
- Better Auth sign-in gives way to Accounts; its agent registry keys by Govern ids; its rails approvals publish `work` cards.

## Scalar

**What it is.** The CRM your agents run: leads discovered and enriched, deals tracked, email relationships run, operated over MCP by your agent or Scalar's own. Repo `Sicarii`, most developed branch `cursor/jev-loop-core-bb09` (154 commits).

**What is built.** Next.js 16 and Prisma (38 models: Contact, Entity, Pipeline, PipelineEntry, ContactEmail, ContactSocialMessage, ContactCall, Segment, IntentMonitor, OutreachVariant, AutopilotPlan and more), discovery, enrichment with a hard no-wrong-person rule, intent monitors, research schedules, outreach variants with a bandit, budgeted autopilot, a built-in agent with vector memory, an MCP server, an OAuth 2.1 server, x402 top-ups, teams on Clerk Orgs, a Company OS connector.

**Its job in Admetos.** The one place people and companies outside the org live, and the one deal pipeline. Every other revenue product reads and writes customers here.

**Owns in the shared model.** `contact` as `person`, `deal` (pipeline entry) as `work` (won is `done`, lost is `canceled`), `email_thread` as `thread`, `email` as `message`, `autopilot_run` as `run`. `entity` (a company) has no universal kind yet; see ADR 0016, risks.

**What changes.**
- Publishes `contact.*` and `deal.*` events with cards and links; `deal.won` and `deal.lost` carry `amount` and `currency` for Callix.
- Receives Everest's People, Deals and Leads, Company OS's Sales app, Glove's leads and TellMe respondents as `same_as` links or writes.
- Clerk and its OAuth server give way to Accounts and the gateway; its built-in agent's memory writes to Stored.

## Marketer

**What it is.** Autonomous marketing for agents: one system that ideates, produces, publishes and learns from marketing. Repo `autocontent`, most developed branch `claude/lucid-albattani-nen4g7` (398 commits).

**What is built.** Python backend (FastAPI on Modal, Postgres migrations, a spend ledger with caps and prepaid credits), a Next.js web suite and an agent on agent-starter. Studio (hook-driven short video: script, keyframes, animation, voice, music, captions, QA, publish), Press (SEO articles with SERP research, QA, JSON-LD and WordPress publishing), Ads (Google and Meta campaigns behind fail-closed budgets and approvals), a media library with remixes, an Airtable-style tracker, playbooks, analytics, REST API, Python SDK, CLI, MCP, x402.

**Its job in Admetos.** Make, publish and prove marketing. With Callix it answers the question every marketer is asked: which campaign produced revenue.

**Owns in the shared model.** `article` and `post` as `document`, `video` and `media_asset` as `file`, `production` and `campaign_send` as `run`, `ad_campaign` as `work` while it needs approval, `revenue_journey` (from Callix) as `document` linked `about` the Scalar deal and the campaign.

**What changes.**
- Absorbs Callix as its revenue proof area (below).
- Reads the brand kit, ICP and tone of voice from Company OS instead of keeping its own copy as the source.
- Takes Everest's Marketing area (Metricool scheduling becomes a Marketer publishing destination).
- Ads approvals publish `work` cards. Its x402 credits wait for the org wallet.

## Callix (inside Marketer)

**What it is.** Revenue proof: prove which consented campaign connects to closed revenue, show the evidence behind each conclusion, and control conversion outcomes through auditable policies. Repo `callix`, most developed branch `duo/delivery-ledger` (81 commits).

**What is built.** Next.js on Workers with Convex: a tenant-scoped ledger of consented source events, reversible identity edges, evidence-linked calls and outcomes, deterministic descriptive attribution with Wilson-interval cohorts, lead quality with calibration, policy-gated conversion previews, a durable outbox to Meta Conversions with receipts, Twilio recording ingestion, browser pixel ingestion, iClosed and n8n adapters, a consent policy page, and its own CRM view.

**Its job in Admetos.** Marketer's proof layer. Decided before this map: it reads Scalar's deals through the shared model rather than keeping a CRM.

**Owns in the shared model.** `journey` and `evidence_claim` as `document`, `attribution_run` and `delivery_attempt` as `run`, `call_recording` as `file`. It owns no `person` and no deal.

**What changes.**
- Moves under the Marketer brand and manifest; no separate Admetos app id.
- `/dashboard/crm` is removed; identity edges point at Scalar `person` URNs; closed revenue comes from Scalar `deal.won` events.
- Its consent records and audit receipts stay its own: they are evidence, not CRM data.

## TellMe

**What it is.** Agentic forms that interview people, collect every required field, and write the answers into your application. Repo `agentform`, most developed branch `cursor/jev-qwen-decision-stack-0891` (241 commits).

**What is built.** Next.js and Convex: forms and fields, chat and voice interviews (OpenAI Realtime), submissions, form actions with runs, analytics, file uploads, custom domains, embeds, webhooks, an MCP server and an OAuth 2.1 server.

**Its job in Admetos.** Every form in the org: intake, applications, surveys, onboarding questionnaires. The answers become records in whichever product needs them.

**Owns in the shared model.** `form_session` as `thread`, `submission` as `document`, `respondent` as `person` (linked `same_as` Scalar when known), `form_action_run` as `run`.

**What changes.** Everest's intake forms and Company OS's Import questionnaires are TellMe forms. A submission links `from` itself to the record it created (a Scalar contact, an Operate task, an Everest inquiry). Its OAuth server gives way to Accounts.

## Glove

**What it is.** AI agents that run live product demos: voice and a controlled browser, in real time, while a person supervises. Repo `aidemo`, most developed branch `codex/glove-d003` (532 commits).

**What is built.** Next.js 16, Convex (about 85 tables), LiveKit and Daily rooms, Browserbase and Playwright, OpenAI Realtime, Mux replays, a Python demo runtime worker, demo flows, knowledge, sessions, attendees with consent, CTA pages, follow-up drafts and workflows, quality reviews, objection library, scheduling, leads, an MCP endpoint, Stripe.

**Its job in Admetos.** The sales demo, done by an agent. It sits between Marketer (who came) and Scalar (who bought).

**Owns in the shared model.** `demo_session` as `meeting`, `recording` and `replay` as `file`, `demo_summary` as `document`, `follow_up_draft` as `work` while it waits for approval. Leads and attendees link `same_as` Scalar `person`.

**What changes.** Its `leads` table stops being a CRM: leads are written to Scalar and the timeline reads from there. Clerk gives way to Accounts. Its demo agent is a Govern agent. It keeps its own LiveKit runtime; Podium's floor manager is not needed for a one-agent demo.

## Stored

**What it is.** Shared memory for AI agents: every memory becomes an atomic fact, a vector, a keyword row, graph nodes and a wiki page, MCP-native, local-first or in the cloud. Repo `agentwiki`, most developed lines `cursor/jev-harness-qwen-voice-2790` (380 commits) and `main` (361).

**What is built.** An open-source engine (SQLite with sqlite-vec and FTS5, hybrid retrieval with reranking, multi-hop graph retrieval, consolidation, working memory) and a hosted Next.js app on Prisma: memory, entities, graph, permanent memory with versions, agent memory boxes and proposals, integrations that propose memory candidates, organizations, API keys, usage billing, an OAuth server, a Cadre workspace link.

**Its job in Admetos.** The memory layer every agent in the org shares. What agents have learned; not what the company has decided (that is Company OS) and not what is being done (that is Operate).

**Owns in the shared model.** `memory` and `wiki_page` as `document`; `entity` stays Stored-internal (its graph nodes are not CRM records).

**What changes.**
- Absorbs Poggle's notes, knowledge graph and GraphRAG retrieval, and Podium's and Scalar's private memory stores.
- A memory that should become company truth is proposed to Company OS as a draft.
- Its OAuth server and API keys give way to Accounts and the gateway.

## Pipes

**Fabric1** is the product name. The repository, app ID, object references, events and gateway tool prefix keep `pipes`. People and agents design, test and reuse systems. A system can include multiple nested systems, decisions and procedures.

**What is built.** The workflow editor supports tools, agents, routing, loops, approvals, validation and simulation. Runs support MCP step execution, webhooks, schedules, signed events, comments and presence. The registered site is [fabric1.si](https://fabric1.si). The release requires Admetos Accounts for sign-in.

**Its job in Admetos.** Company OS owns the written procedure. Fabric1 owns the executable version. Operate owns coordination in a team’s list. When a Company OS source and workflow refer to exactly the same procedure, the source owner can assert `same_as` under [ADR 0067](adr/0067-the-graph-and-brief.md). Importing a draft or linking a project does not establish that identity.

**Owns in the shared model.** Workflows, loops and system plans are documents. Runs execute them. An approval is work while it waits. The systems release adds immutable `blueprint` and `benchmark` documents, `project` and `evaluation` runs and optional shared `task` work. The originating workspace retains private input, results and credentials.

**Model and run.** [System studio](https://docs.admetos.si/pipes/studio) builds a model from reusable definitions. Each mounted subsystem can have its own inputs and settings. Check feedback, finite states, timed scenarios and shared failures. A model revision and its simulation results stay in the originating workspace unless explicitly exported. [Compare designs](https://docs.admetos.si/pipes/design-validation) at two simulation steps and inspect the first disagreement. A replayed experiment can become a [review project](https://docs.admetos.si/pipes/study-review). Running a model has no physical effect.

[Executable systems](https://docs.admetos.si/pipes/nested-execution) compose pinned versions, map which upstream results a task can receive and check shared limits before release. Projects run approved plans with scoped workers, a retry policy, budgets and decision records. Keep a measured outcome, a simulated pass and a human publication decision separate.

**Agent access.** Discover the installed surface through [Admetos MCP](https://docs.admetos.si/pipes/mcp). The gateway prefixes tool names with `pipes_`. Start with `pipes_get_product_map` and request the relevant skill before loading larger records. Direct clients use the installation’s advertised tools without that prefix. Use an organization grant for the appropriate workspace. A tool profile reduces discovery size and confers no privileges.

**Choose access for one job.** Use the [assignment planner](https://docs.admetos.si/pipes/assignments) to compare the procedures, tools and input schemas with the actual installation. For example, checking a fixed feedback policy and its handoffs needs one read tool, `simulate_assembly`. Saving a correction needs an additional design grant. Keep assignments bound to the workspace, version and intended role. Treat a missing gateway tool as unavailable.

**Test an installed system.** Use the [regional example](https://docs.admetos.si/pipes/lab#/studio?example=region&view=scale&panel=diagnosis) to follow a shared constraint through four districts, twelve sites and twenty-four yards. Each yard reuses a definition. Its operating choice, inputs and measurements belong to that occurrence. Check each site and the shared grid, then replay the first overloaded combination on the complete model. [Shared conditions](https://docs.admetos.si/pipes/shared-conditions) restrict the cases that can occur together. [Sensor placement](https://docs.admetos.si/pipes/measurement-trace) checks whether a passing start could explain the same readings.

**Test system interactions.** Assign `stress-test-a-system` with `systems:read` and `pipes_inspect_assembly`. [Plan a joint test](https://docs.admetos.si/pipes/stress-grid) of the [two dispatch regions](https://docs.admetos.si/pipes/lab#/studio?example=regulator&view=tuning&panel=stress). Request `plan` for the work allowance and `brief` for the decision. Review the failures that changed the design and the independent results after freezing it. Require decay for fixed affine feedback when the system must settle. A failed or unavailable required verdict blocks the draft. Keep the original source and receipt for a separately authorized designer.

**Tune related settings.** Assign `tune-a-system` with `pipes_inspect_assembly` and `systems:read`. [Tune the crane](https://docs.admetos.si/pipes/lab#/studio?example=crane&view=tuning) and [check the load cases](https://docs.admetos.si/pipes/design-tuning). Move a failed test into a fresh design, then reserve a different load. Keep the receipt and actual changes. A designer with `systems:design` can send the same source and reviewed patch to `pipes_save_assembly`. Changes, releases and external operations require distinct decisions. A local estimate gives no authority to operate machinery.

**Trace a failed requirement.** Open [the drivetrain](https://docs.admetos.si/pipes/lab#/studio?example=drive&view=sensitivity) and assign `check-sensitivity` with `pipes_inspect_assembly` and `systems:read`. [Trace peak current](https://docs.admetos.si/pipes/sensitivity) back to a regulator. Inspect both grids, each copy and the saved scenarios. Lowering the gain meets the current limit but loses tracking. Keep the original design and trace the new miss. For a passing case such as the compute pool, send only the source and reviewed patch to a designer with `systems:design` and `pipes_save_assembly` for a new simulated version.

**Connect installed systems.** On [the clock review](https://docs.admetos.si/pipes/lab#/studio?example=compute&view=library&clock=radiator), connect queue heat to a rack and return its temperature to the scheduler. Assign `align-system-clocks` with only `pipes_inspect_assembly` and `systems:read`. Compare the parent step, the component step and the separate and connected results. [Review the effect of each connection](https://docs.admetos.si/pipes/system-clocks) and any failed requirements before passing the short patch and source to a designer. With `systems:design`, `model-a-system` can replay that patch through `pipes_save_assembly` and verify the new version ID. The result stays in the workspace as a simulated design.

**Design for late reports.** Use [the evaluation fleet](https://docs.admetos.si/pipes/lab#/studio?example=bursts&view=schedules&panel=reports) to test dispatch across two installations. Give a reviewer `check-dispatch-delay` with `pipes_inspect_experiment` and `systems:read`. Compare the cost bound, shared limits, report timing and reserved turns. Keep the [evidence and proof](https://docs.admetos.si/pipes/reporting-delay) with the study. For an approved design, give the builder `design-turn-policy` and `pipes_derive_assembly` with `systems:design`. Pass the returned draft unchanged. Fabric1 repeats the review before saving a separate system. The deployment decision stays with the owner.

**Choose an operating policy.** In [the two-instrument example](https://docs.admetos.si/pipes/lab#/studio?example=drift&view=choice&panel=sensors), compare all 12 combinations of installed settings and unknown spin rates. The worst extra cost falls from 90 credits for a fixed choice to 35 with three steps to wait and 10 with five. With `systems:read`, follow [choose-an-operating-policy](https://docs.admetos.si/pipes/operating-policy) through `pipes_inspect_assembly`. Keep the review identifier and supply only the requested reading and its elapsed time. A changed revision, late reading or unresolved limit stops the decision. Never treat a hypothetical audit case as an observation. Approve any real change separately.

**Check between readings.** An agent with `systems:read` can use [check-continuous-limits](https://docs.admetos.si/pipes/continuous-limits) through `pipes_inspect_assembly`. In the [installed regional dispatcher](https://docs.admetos.si/pipes/lab#/studio?example=regulator&view=continuous&panel=long), both queue offsets stay below 1.5 tasks through 24 hours. With the same gain and initial ranges a crossing becomes possible between 25.1113 and 25.1368 hours. Retain the release, shared signal assumptions and bracket. Replay one input across outputs and ask only for the affected intervals. Keep unresolved windows open. Use the compact MLflow packet for comparison inside the approved workspace. A bound on a fixed affine model cannot authorize an operational change.

**Check missing reservations.** Assign `verify-reservations` with only `systems:read` and `pipes_inspect_assembly`. In [the power system](https://docs.admetos.si/pipes/lab#/studio?example=region&view=capacity&panel=proof), 184 local amounts are missing. The grid can exceed its limit with 97 one-unit charges. The mobile reserve can exceed its limit with 31. Keep the source, selected pool, amount and expected receipt. [Verify both files](https://docs.admetos.si/pipes/capacity-proof) in a trusted checkout before relying on a minimum. Confirm the schedule separately. A proof cannot change the design or allocate capacity.

**Review a shared replacement.** The [processor study](https://docs.admetos.si/pipes/lab#/studio?example=regions&view=capacity&panel=allowance) compares one installation with every copy. Delegate `check-allowances` through `pipes_inspect_assembly` under `systems:read`. Keep the revision, bound, first failing combination and proof hash. [Check the numeric claim](https://docs.admetos.si/pipes/replacement-limits) independently. A new implementation still needs evidence that its whole subtree fits the allowance. No installation, execution or resource allocation follows from a study.

**Delegate the comparison.** Combine `trace-shared-loads`, `select-measurements` and `compare-pool-limits` in one read assignment. It needs `pipes_inspect_assembly` through the gateway. A client can collect the diagnosis, a load page, proposed measurements and proof summary in one response. Repeat a selected case against the returned study identity. Verify arithmetic against independently reviewed inputs. A saved report, an assignment and an MLflow record carry no installation or deployment rights. A revoked agent loses access even while a client still has the tool definition.

**Delegate a signal round.** A reviewed [measurement plan](https://docs.admetos.si/pipes/lab#/studio?example=shifting&view=signals&panel=round) gives each controller only the observations it can use. Two installations of the same design have distinct task identities. A reviewer can compare outcomes and remaining exposure before accepting a result into a parent project. Worker credentials remain with the operator. A rehearsal file grants no access.

**Integration checks.** Sign in through Admetos Accounts. The app is Fabric1, with manifest ID `pipes`, audience `urn:admetos:app:pipes` and a [registered origin](https://fabric1.si). Check the application grant, membership revision, declared tools and event delivery independently. Verify a removal and an acknowledged event in the target organization before turning on recurring work. Keep internal observations and raw task results out of shared telemetry.

**Release scope.** The [systems release](https://github.com/mosnin/Pipes/pull/15) adds reusable plans, scoped fleet work, comparisons on registered cases, human publication and organization telemetry. A Poggle graph becomes a draft with local dependencies. An Everest or Heat Ray checklist becomes an ordered set of human decisions with optional agent preparation. A published system can prepare a manual process or a supervision checklist for Operate. Creating it requires a separate destination grant. The [public lab](https://docs.admetos.si/pipes/lab) runs examples locally without a connection to a tenant, a worker or a telemetry destination. Verify the signed deployment’s actual tool list, event subscriptions and workspace consent before relying on those capabilities. See the [operating guides](https://docs.admetos.si/pipes) and [product map](https://docs.admetos.si/pipes/lab#/map?view=product).

## Cadre

**What it is.** Persistent AI teammates you own: bots with their own conversations, memory, routines and computers, on web, Electron desktop and Expo mobile, open source and self-hostable. Repo `cadre`, most developed lines `cursor/jev-qwen-harness-2ad5` (843 commits) and `codex/b06-cancellation-boundary` (829).

**What is built.** Hono and oRPC API, Postgres and Prisma, Better Auth, Graphile Worker, the Pi agent runtime, shared team computers and private computers on Docker, E2B, Daytona, Box or a trusted local machine, browser, terminal, file and desktop access, bots that delegate to peers or short-lived subagents, voice, Composio and Pipedream integrations plus remote MCP and OpenAPI tools, MCP OAuth, a self-host installer.

**Its job in Admetos.** Where an org's agents live and work. Govern says who an agent is and what it may do; Cadre gives it a computer, a memory, routines and a way to be hired by other products (an Operate task, an Everest desk seat, a Podium call).

**Owns in the shared model.** `bot` as `agent` (a bot an Admetos agent token made is keyed by the Govern agent id and links `same_as` `urn:admetos:govern:agent:<id>`), `conversation` as `thread`, `routine` as `work`, `run` as `run` (a bot's runs and its subagents' runs alike). Computers and their files are not declared: a machine is none of the shared kinds, and artifacts are not published yet.

**What changes.**
- Absorbs Burst (runtime and native clients) and Swarms (on-demand workers API) below.
- Bots get Govern identities and act in other products with Admetos agent tokens. Built: Cadre accepts person and agent tokens on its MCP endpoint, provisions an agent's bot on first use, pauses it when Govern stops or deletes the agent, and ends a person's access when Accounts removes them from the workspace.
- Bot memory writes to Stored through its existing memory port.

## Burst (inside Cadre)

**What it is.** Two things, both owned by Cadre. The owner's recorded direction (`docs/tracking/decisions/B01-runtime-boundary.md`) is that Burst is execution infrastructure and Cadre is the product. Repo `burst`; `main` has one commit, the code is on `codex/b06-cancellation-boundary` (524 commits), `claude/burst-native-mac-app-i5l43i` (502) and the other `codex/b0x` branches.

**What is built.** A Swift package: BurstKit (Cadre client core), BurstComputer (the device computer runtime with an agent browser and accessibility-based computer use), BurstCode (Cadre Code, a coding agent with teams across git worktrees), `burst-device` (a headless device daemon for Linux and macOS), BurstBench, a SwiftUI Mac app built in CI, and a standalone Python research runtime (`burst.runtime/0.1`, JSONL over a local pipe, durable runs, cancellation, artifacts).

**Its job in Admetos.** Cadre's execution engine and its native desktop. "Your Mac is the computer" is a Cadre computer provider; the runtime is where Cadre's runs execute once the kernel is separated.

**Owns in the shared model.** Nothing directly; runs are Cadre's.

**What changes.** No Admetos app id and no separate brand in the store. The Mac app ships as "Cadre for Mac". Cadre Code overlaps Symbolic's coding loop: Symbolic directs coding agents, and Cadre Code is one of the agents it can direct.

## Swarms (inside Cadre)

**What it is.** An on-demand labor force for agents: an agent spawns sandboxed workers that inherit its secrets, files, MCP tools and context, run on GPU by the second, paid with x402, under a hard budget. Repo `swarms`, most developed branch `claude/sharp-faraday-aiypkr` (41 commits, under the earlier name Hermes Cloud); `claude/practical-wozniak-92w5kj` (29) is a separate line.

**What is built.** Next.js control plane on Postgres and Drizzle, a worker, a queue, a sandbox port, a secret broker, budget ceilings, x402 payments, webhooks, a governance module, an approvals inbox, a TypeScript SDK, security and integration tests.

**Its job in Admetos.** Cadre's API for other agents: "spawn a worker with what I have, within this budget". Cadre already has subagents and sandboxes; Swarms contributes resource inheritance, the secret broker and hard budget ceilings.

**Owns in the shared model.** Nothing of its own; a spawned run is a Cadre `run` linked `part_of` the caller's run.

**What changes.** No separate product. Its budget and policy checks move to Govern; its x402 wallet waits for the org wallet.

## Govern

**What it is.** Identity, permissions and signed audit logs for AI agents. Repo `agentid`, most developed branch `cursor/production-hardening-cycle1-d385` (241 commits).

**What is built.** A Next.js operator app on Neon or Supabase Postgres with policies, approvals, tools, skills, fleets, budgets, webhooks, x402, an admin console, and a registry engine sidecar (Hono, SQLite): `did:web` identities, EdDSA capability tokens with JWKS, roles with constraints, delegation, a per-org hash-chained audit ledger, a policy enforcement point, reputation and a task market. Publishes `agent.registered`, `agent.status_changed`, `agent.deleted`, `approval.decided`; vouches for agent tokens that Accounts signs (ADR 0011).

**Its job in Admetos.** The authority for every agent in every product: who it is, what it may do, its budget, its kill switch, its record.

**Owns in the shared model.** `agent` as `agent` (canonical), `audit_entry` as `run`, `approval` as `work`.

**What changes.** Budget ceilings and policy checks from Swarms and Cadre converge here. The task market is not a second work tracker: market tasks are Operate `work`. Agent keys in every other product give way to Govern-vouched agent tokens.

## Symbolic

**What it is.** The control plane for software built by AI coding agents: twelve services (ShipTruth, PersonaLock, Handoff, Context, ScopeFence, StateExhaustor, BlockerGraph, MigrationTwin, ModelAudition, IntentLedger, Flow, Speed Run) under one org, project, policy, evidence, approval and MCP model. Repo `symbolic`, most developed lines `cursor/jev-decision-harness-6a3f` (181 commits) and `claude/upbeat-lamport-b65k1u` (180, December).

**What is built.** A Next.js console and REST API, a leased background worker, a standalone namespaced MCP router, Cloudflare packages, Prisma and Convex stores, and each service with its own tests. Flow runs projects through seven gated phases on verified evidence; ShipTruth produces a completion graph from a repo and a deployed URL; Handoff carries typed, evidence-stated continuation capsules between agents.

**Its job in Admetos.** Everything about building software with agents. The coding loop's own record, which never mixes with the company's task list: a Symbolic issue can be mirrored to Operate as a `work` card, but the gate, the evidence and the trace stay in Symbolic.

**Owns in the shared model.** `issue` and `criterion` as `work`, `project_phase` as `work`, `context_pack` and `handoff_capsule` as `document`, `audit` and `agent_run` (from GunkHub) as `run`, `evidence` as `file`.

**What changes.** Absorbs four repositories:
- **GunkHub** (Agent Flight Recorder, decided before this map): the run recorder SDK, immutable event log, replay and diff become Symbolic's run trace service and the evidence source for ShipTruth and Handoff.
- **Poggle's session relay** stays Poggle's; Handoff reads it, and the memory it writes lives on Stored's engine.
- **Overkill Setup**: the in-repo kit (context engine, governance classes, skill registry, verification gates) becomes Symbolic's open-source installer; Context Compiler and Flow are its hosted side.
- **Onboarding OS**: a skill in that kit.

## GunkHub (inside Symbolic)

**What it is.** Agent Flight Recorder: records agent executions as immutable event graphs and lets engineers inspect, replay and compare runs. Repo `GunkHub`, most developed branch `claude/repo-comprehensive-audit-osgmn7` (120 commits).

**What is built.** Next.js 14 with Clerk, Convex, a recording SDK with spooling, redaction and sampling, a read-only CLI and MCP server over `/api/v1`, replay with temporal ordering, version comparison, scheduled verification, large payloads externalized with checksums.

**Its job in Admetos.** Symbolic's run trace. Decided before this map, because a flight recorder is evidence and Symbolic is the product built on evidence.

**Owns in the shared model.** `run` (an agent run trace) as `run`, `artifact` as `file`, both under Symbolic's app id.

**What changes.** No separate app id. Its org model maps onto the Admetos org; Clerk gives way to Accounts. Operate's and Cadre's runs can point a `same_as` link at the recorded trace.

## Poggle

**What it is.** A workspace for notes and agents (CRDT markdown editor, typed object model, workflow builder, knowledge graph with GraphRAG, an agent runtime with triggers and subagents), repositioned on its most developed line as the memory coding agents share (`PRODUCT.md`: agents log what they are doing through hooks, the next agent picks it up). Repo `markdown`, `main` and `claude/poggle-branding` (534 commits).

**Its job in Admetos.** The developer's front door to memory: whatever Claude Code, Codex or Cursor did in a repository is there for the next agent and the next person, on any machine. It runs on Stored's engine, so coding work becomes workspace memory, and Symbolic's Handoff reads it to continue work.

**Owns in the shared model.** `session` as `thread`, `log` entry as `message`, `note` as `document` (until notes converge on Stored, then `same_as`).

**What changes.** Keeps the brand. Storage moves onto Stored's engine (port the Yjs editor and GraphRAG service into Stored); the workflow builder converges on Pipes and the agent runtime on Cadre, by port and link. The relay hooks stay Poggle's and publish to Handoff.

## Overkill Setup (inside Symbolic)

**What it is.** A drop-in operating system for AI-built products: install it into any repo and every coding agent gets curated skills, a locked stack, a versioned product context, verification by default and governance that keeps people in charge. Repo `overkill-setup`, code on `claude/upbeat-euler-p0347r` (43 commits; `main` has one). Kit 0.21.0: 192 core skills, 515 optional, 111 libraries, 19 MCP servers.

**Its job in Admetos.** The local half of Symbolic: what lands in a repository so the agents working there follow the same rules Symbolic checks.

**What changes.** Publishes the product's context docs to Symbolic's Context Compiler and Flow instead of only to the repo. Its skill registry is the source for any public skills catalog (Clusters, below).

## Onboarding OS (inside Symbolic's kit)

**What it is.** A Codex plugin and skill for designing product onboarding around verified paths to value: an 88-check checklist, packet templates and a validator. Repo `onboarding-os`, `main` (2 commits; no other branch).

**What changes.** Becomes a skill in Overkill Setup's registry. It reads company context through Company OS's MCP when connected.

## Company Human (split into the platform)

**What it is.** A human workspace and shared commercial control plane for the ecosystem's products: canonical identities, organizations, teams, permissions, invitations, product provisioning, signed usage metering, with CRM, attribution, commissions, payouts and creator workflows planned. Repo `company-humans`, code on `codex/company-human-foundation` (189 commits; `main` has one). By its own status page, phases 00 to 04 are in progress and 05 to 16 are not started.

**Its job in Admetos.** None as a product: it was an earlier attempt at the platform layer. Admetos Accounts now holds identity, orgs, roles, invitations and installations (ADR 0001, 0002, 0010).

**What changes.** Harvest, then archive. Its signed usage ingestion and quarantine recovery are the starting point for platform metering; its append-only, checksummed migrations are the pattern for platform stores. Human work assignments are Operate's, CRM is Scalar's, attribution is Marketer's. Commissions, payouts and creator programs are not built and have no owner; if revived they belong to Marketer.

## Not in the repository set

- **Chippi** (listed on admetos.org, "from first inquiry to booked tour", real estate). Everest says it was rebuilt from Chippi and removed its vertical surfaces. Target: Chippi is a real-estate edition of Everest's desk with Scalar, not a separate stack. Not verified: no Chippi repository was in the set.
- **Clusters** (listed on admetos.org, a marketplace for skills, agents, prompts, tools and loops). Its job overlaps the Admetos store (ADR 0004), Overkill Setup's registry and Pipes templates. Target: the public catalog of portable capabilities, fed by those three. Not verified: no Clusters repository was in the set.
- **cloud9**: one commit, a README with a title. Not a product; nothing to map.
