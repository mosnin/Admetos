# Goal: one Admetos, twice as good

Set 2026-12-11. Every product runs under Admetos: one account, one workspace, one set of agents, one event bus, one bill. This file is the plan and the record of decisions; each item links to what shipped.

## Decisions

| Area | Decision | Why |
|---|---|---|
| Admetos dashboard | Rebuild `apps/web` on Podium's shell and structure (sidebar on the window, one inset card, view header), in the colours of the Admetos logo | One shell people already know from Podium; the platform stops looking like a different product |
| Onboarding | Port Chippi's onboarding flow (one question per screen, live preview, setup ledger) into `apps/web`, rewritten for Admetos: workspace, products, first agent, connect an AI client | Chippi's flow is the best one we have; Chippi itself is not changed |
| Agent identity | One agent face everywhere: the orb with eyes (SmoothUI AI Orb Face, MIT), colour chosen per agent, state shown by expression | Replaces per-product agent glyphs; colour is identity, never status |
| Realtime and collaboration | Build a provider-neutral collaboration package (presence, broadcast, shared storage on Yjs, comments, threads, notifications, text sync) with Ably and memory adapters | Liveblocks feature parity without a hosted dependency; Ably already carries realtime |
| Agent channels | Agents reachable from Slack, iMessage, WhatsApp and SMS through `apps/messaging`: Photon (exists), a Slack adapter and a Bird adapter behind the same port | One send API, one consent and STOP model, one approval by reply |
| Edge | Cloudflare at its strongest: WAF managed rules, rate limiting, Turnstile on sign-in, bot management, cache rules, R2 for files, all as code | Configuration in the repo can be reviewed and reapplied |
| Secrets | Doppler as the one secrets manager, one project per app, synced to Workers, Vercel and Convex | Secrets stop living in five dashboards |
| Observability | Axiom for logs and traces behind a log port; Sentry stays for errors | One place to search every app's logs by trace id |
| Supply chain | Snyk for dependencies and code on every repo | One scan policy across the ecosystem |
| Symbolic | Turn Symbolic into the software factory: an implementation of the Open Factory Spec on Symbolic's run graph, evidence ledger and policy engine | Moves Symbolic up a layer, from a tool to the framework engineers build on |

## Owner actions (need an account or a payment)

- Cloudflare: API token with zone and account edit rights for each domain.
- Doppler: workspace and a service token per environment.
- Axiom: dataset and ingest token.
- Snyk: org token, then import each repository.
- Bird: workspace, channel and access key.
- Slack: create the Admetos app from the manifest in `apps/messaging`, then install it.
- Photon: account for iMessage and WhatsApp.

Until each is set, the code runs on its offline or memory adapter.

## Progress

Each workstream appends a line here when it merges.

- 2026-12-11. Collaboration: `packages/collab` merged (#3). Rooms, presence, broadcast, Yjs storage, threads, inbox, history, D1 store and Durable Object room. Not deployed yet. Dashboard wiring in progress.
- 2026-12-11. Dashboard: `apps/web` rebuilt on Podium's shell in the logo's colours, with setup at `/welcome` ported from Chippi (#4).
- 2026-12-11. Agent channels: Slack and Bird (SMS, WhatsApp) adapters, Photon fixes, delivery receipts (#5, ADR 0063).
- 2026-12-11. Infrastructure: Cloudflare Terraform, Doppler config and inventory, Axiom log port, Snyk policy (#6, ADR 0065). Terraform plan not yet run.
- 2026-12-11. Setup saves in production through Accounts (`/v1/orgs/:org/setup`, ADR 0051), and Accounts offers Add to Slack (#7).
- 2026-12-11. Collaboration in the dashboard: presence, threads with mentions, reactions, inbox (#9); live updates over Ably with polling fallback, and held calls notify the people who may decide them (#10).
- 2026-12-11. Symbolic runs Open Factory Spec factories on Recordings (symbolic#38), gates in the shared approval queue, schedules firing from the worker, signed webhooks and agent binding (symbolic#41).
- 2026-12-11. Agent icons: the orb face with a colour someone picks, in Podium, Operate, Cadre, Company OS, Symbolic, Scalar and AgentID (podium#3, Clickup#74, cadre#84, company-os-web#99, symbolic#40, Sicarii#114, agentid#14), with the remount fix (podium#4, Clickup#75, cadre#85), and in the Admetos dashboard (#13).
- 2026-12-11. Dashboard polish: screens load on demand (entry chunk 656 kB to 40 kB), owners can disconnect Slack in Accounts, live-room route tested, an escalated call never asks its requester (#12, migration 0016).
- 2026-12-11. Agents speak as themselves on Slack: own name and face, thread replies routed to the agent that started them, `@AgentName` routing (#16, ADR 0066, messaging migration 0003). Faces: a 96px live face on each agent's page (#15), Company OS stamps seeded by the agent key (company-os-web#100), paused faces on pending AgentID approvals (agentid#15), and the native face on Cadre mobile (cadre#86).
- 2026-12-11. One colour per agent, held by Accounts and worn on the dashboard, in setup and on Slack faces (#18, Accounts migration 0017, messaging migration 0004). Symbolic executes factory steps through a runner port: claimed once, streamed into the recording, retried with backoff, recovered after crashes, paused at gates for a person; webhook and local dev adapters (symbolic#42).

# Goal 2: one organism

Set 2026-12-13. The products stop being a bundle and work as one body: one graph of every record, agents graded on outcomes and given autonomy by results, memory that consolidates, and every consequential act verified. Build order is by dependency, not by date.

## Rules for this goal

- Repurpose before writing. Each workstream first searches the ecosystem for code that already does the job (Operate's tool policy and calibration, the conformance kit, Symbolic's runner port, the outbox and inbound patterns already in five products) and lifts it, with tests, rather than writing a second copy.
- No regressions: a product's existing tests, typecheck and build pass before and after, and nothing a person uses today changes meaning.
- Each product owns one job; nothing is built in a product that another product owns.
- Capability grows in the system; the interface stays calm. The owner, 2026-12-14, verbatim:

  > Okay, and make sure as you do this that the products still have the user in mind on the product side. It would be a big mistake if the complexity of the growing backend starts seeping into the product. And then the product becomes extremely complex and barely usable and things like that. Like we can add to the product. I guess just what I'm saying is if all this complexity being added is just, there's no focus on the product, it's just being crammed in the interfaces and destroying what we have, that's not acceptable. Because the idea is we should give autonomy and order to the user. It should be the opposite of entropy. We do not want to cause entropy on the product and interface side and user experience side and aesthetic side. But we do want to increase the structure and system and the capabilities of the backend and the technological foundation and the capabilities. The big thing is the capabilities. We want to increase the capabilities of what this system can do, so it's not a rigid box, but rather like a magic genie. Because the last thing I want this to feel like is, like the IRS's website where you're forced to, through a ugly, horrible product that forces you to use it in a certain way and there's only one way to do it. I don't want that. At the same time, I don't want a product that's so out there with stuff everywhere that it doesn't even make sense. Like eventually, I think the only thing that truly makes sense is having a dynamic, generative UI for this ecosystem, but that'll come down the line when the technology's there. As of now, we have to work with what we got. But eventually I could see it all converging.

  What this means for every change:
  - A backend capability does not get a screen by default. It reaches people first where they already are: through an agent ("ask for it"), an existing control, or a menu item that appears only when it applies. A new page, panel or persistent control is an argued exception, named in the pull request.
  - Every interface change says what it removed or hid as well as what it added. The visible surface of a screen does not grow with the backend.
  - One way that is obvious, more ways that are reachable: the common path stays plain, and anything advanced is one step away (a menu, a sheet, the agent), never on the face of the screen.
  - Internal concepts never reach the interface: no event names, scopes, revisions, tiers, ledgers or protocol words in copy. People see what happened and what they can do.
  - The agent is the open-ended path. When a capability is new, rare or has many options, the first interface is the agent doing it on request, with the result shown in the product. That is the bridge to the generative interface the owner expects later.
  - Pull requests that touch an interface are reviewed as a product, by someone who did not build them, against the screen before and after, at phone and desktop widths in both themes. Complexity that leaked in is a blocking finding, like a security bug.
- An ecosystem of places, not a sidebar of dashboards. The owner, 2026-12-14, verbatim:

  > And then to add to this, there has to be a fine balance. And at the end of the day, you have to think like a senior engineer and a senior designer together. You can't just stuff it in the interface, but you can't just leave it out. And then the biggest thing you can't do is just stack the list of features so the sidebar just gets bigger and bigger and bigger on everything with fragmented, disconnected products. Like, we need to figure out how to really assimilate all this into features that already exist. And then if it's not the best idea to assimilate it in a feature that already exists, then we can create a new feature, but it has to be done cleanly. It has to follow the existing product's design. We cannot just clusterfuck everything together and just slap it together. That's not what we can do. It's not what we're going to do. So what I mean by this is even the page layout, the page flow, like it needs to all still be a product. It can't be everything just defaults to another dashboard page with 3 columns and a list and buttons and inputs and chaos. Like, you don't make an ecosystem of products where every product in the ecosystem has a sidebar with thousands of fucking pages at this point, basically. Probably tens of thousands of different ways to combine the capabilities together. But you don't get this done by just having it all in some obnoxious ginormous sidebar where every page you go into is disconnected from the product as a whole, and it's just another dashboard. So I'm not saying this is fully the case, but we need to get away from it and correct it where it has happened. I'm just going to say it again, an ecosystem of products does not consist of tons of features with dashboards. That doesn't mean we can't reuse the same layout. Think of a building in real estate. You can think of a company that owns an ecosystem of buildings, right? All the buildings are different, but they're under the same umbrella. Or maybe even hotels. All the hotels are different, but they're all under Hilton or Marriott. Maybe even have different hotel brands like Citizen M. The rooms may have a similar layout where it feels like a Marriott or a Hilton, but it's all unique to that hotel, right? The rooms are unique to that hotel. And there's an underlying structure. It's not all just chaos, but it's not all just copy and paste. And then even if you look at something like the Citizen M, where all the rooms are the exact same across all the hotels and all the locations, if you look at something like that, it has a whole experience that makes up for that. So you go in and it's, they've innovated on different things. You have the smart check-in. You have everything's digital. You have the 24-hour lobby with the restaurant and the bar. Then there's computers you can use. But the point I'm trying to get at is even though their rooms are the exact same, they even cut costs on the rooms. They have tiny, small rooms that they cut costs on. But they did it in a way that it makes the end user feel like, not like it's a shameful pity of a waste, but that it's an elaborate ecosystem and a hotel chain. That's where I'm going with it. Even if you look at Apple stores, it might follow a similar layout, Apple products, but like each product is its own and it's its own experience, but you can tell that it's all Apple. You can tell that when you go into a W hotel that it's all a W hotel. And once again, it goes back to the Marriott example. All these companies are owned by Marriott and they're different. So if you compare us to Marriott, let's say if Metos is Marriott, in this example, metaphorically, Citizen M might be Company OS, the Ritz-Carlton might be Marketer, Scalar might be the W, the regular Marriott might be Operate. You see where I'm going with it? And they're all different products. They're all different, almost businesses inside the ecosystem, but they fit together. You have under the hood, it's all the same infrastructure. You have your Marriott points. You have all that stuff.

  What this means for every change:
  - A new capability is assimilated into a feature that already exists. A new feature is the exception: it is argued, and when it is made it follows the host product's own design, layout and flow.
  - The sidebar does not grow with capabilities. A product's navigation names its few places; capabilities live inside those places, in menus, sheets, and the agent. Adding a navigation item is an argued exception, and the pull request says what it merged or removed to make room.
  - No generic dashboard pages. A page is designed for its job inside its product, not the default of columns, a list, buttons and inputs.
  - Each product is its own brand with its own experience (Operate, Company OS, Marketer, Scalar and the rest are different hotels), on one shared structure underneath: one account, one workspace, one wallet, one connection for agents, one design foundation. Shared structure is what makes them one family; it never makes them identical.
  - Where sprawl has already happened, it is corrected: navigation consolidated, duplicate features folded into the product that owns the job (the product map), generic dashboards redesigned for their job.

- Best in class, measured by our own benchmark. The owner, 2026-12-14, verbatim:

  > But then to add to that, this is very important, the most important concept of all. If we follow that structure, everything needs to be cutting edge. Everything needs to be top of the line. 3 deviations from the standard. 3. I'm not bullshitting you either. I'm being dead serious. I don't give a fuck what the probability is. We'll make our own probability by doing it. And that doesn't mean 3 deviations into chaos. It means as a product and as an ecosystem, innovation, usefulness, might invent our own benchmarks, because these geeks that make these AI companies, they don't have any benchmarks. They have no benchmarks. They have, the SWE test. It's all worthless. All these benchmarks are fundamentally worthless. So we need to make our own benchmarks. And yeah, we need our own benchmarks. We need to test the benchmarks. And it needs to be maybe one generalized benchmark, and then we have like specialized tests. And it needs to be objectively true. So there needs to be a rubric to grade it. Like, this shit isn't that hard to understand. There needs to be a benchmark, but a product benchmark. And you can't go off of what exists, because everything's terrible that exists. Like, why would you go off of a Salesforce benchmark when everything's terrible besides their mergers and acquisitions? It's just a terrible product, everything. So it goes into making our own benchmarks. Closest thing I could say is go off of Apple's ideas, at least on the product side. And then maybe draw some ideas from like nature with ecosystems, because there is no benchmark to gauge how good of an ecosystem we have. Any benchmark you make is just a hallucination of the average. And like I told you, I'm not trying to be the average. We're not trying to be in the middle of the distribution. Not even trying, we're not going to be. We need to be 2 to 3 standard deviations outside, like as an outlier. I mean, just think of the power laws. I think that's what we're going for here. So, yeah, we need to do it. But everything needs to be actionable too. Like, this shit isn't that hard. It's a pity that I have to explain it like this so it doesn't implode. But like I said, I'm just going to reiterate once more. It needs to be general, because if you just optimize for one variable, it doesn't work. It's like you're building a car, and all you do is you just optimize the like the rear differential or the camshaft. Like, it doesn't work. You're trying to build a hypercar, and all you do is you optimize one variable in the whole engine. You have to optimize the whole engine. And then not only in the engine, then you have to optimize the aesthetics. You have to optimize the interior, the way it feels, the exhaust, everything. Like the equivalents on what we're working on. But going back to what I was saying, it's the hard part is figuring out how you gauge it. Because it's not enough just to gauge it, because then anybody can come up with some bullshit test. But the success of the product depends on how high performance the test is, and then lowering the cycle times of implementation, just in an aggressive feedback loop. That's how I see it. The only way is we cut the cycle times, increase the feedback loops in parallel. But before we increase the feedback loops, we have to remove all the unnecessary shit. It has to be structurally sound. Otherwise, we'll just implode the whole system. And then from there, we'll just automate the process. But like when I say it a third time, I need best in class, 0.01%. Like, we're following the power laws here. I don't want to hear the disclaimers that probability on a probability scale, it's the chances are low. I don't give a fuck that the chances are low. Everything's mathematical. So you figure out mathematically how we get there, instead of reasoning by analogy and comparing us to the average ugly, terrible company and terrible product. All these products are terrible because they use these benchmarks you're talking about. And the benchmarks have produced just everything's terrible. Trillions of dollars in debt, probably hundreds of trillions. Everything's slop. Everybody hates capitalism. We haven't figured barely anything out with science. The earth is dying. That's the byproduct of these benchmarks. So just throw all these benchmarks out of the window and make your own benchmarks.

  What this means for every change:
  - Every product and the ecosystem are graded by [the Admetos benchmark](benchmark.md): one general benchmark of twelve dimensions plus each product's own job cards, every measure scored against a limit set by the job, by people, or by zero, never against another company, and the graded team never writes its own denominator.
  - The score is a geometric mean, so no single dimension can carry the rest, and releases are gated on the weakest dimension: a change that raises one dimension and lowers another does not merge.
  - The benchmark is tested itself: deliberate regressions must lower it, held-out jobs guard against fitting to the test, and the score is checked against real use once there is use.
  - Subtraction comes first: the sprawl is removed before the improvement loops speed up. Then every product runs its loop in parallel, with the benchmark in CI and the time from finding to fix measured and driven down.

- Enterprise grade, and fast. The owner, 2026-12-14, verbatim:

  > Okay, and just ignore the GitHub CI and remove the generated by Claude Code. What type of foolish, disgusting shit is that? We're making an enterprise grade software and you put emojis in the footer with a robot generated with Claude Code. It's humiliating. But yeah, we need to move more aggressively on this, so set the goal and get moving.

  What this means for every change:
  - Commits, pull requests and every other public artifact read as the company's own engineering record: no tool attribution, no robot or other emoji, no session links.
  - GitHub CI is not a gate while it cannot run. The gate is the product's own checks run locally (tests, typecheck, lint, build) plus an independent review; a pull request that passes both merges without waiting.
  - Work runs in parallel across every product at once, and a finding goes to a fix in the same cycle. Waiting is the exception and is named: an owner reference, an owner decision, an account or a payment.

- Symbolic is the engineering half of an autonomous company. The owner, 2026-12-14, verbatim:

  > Also, a big thing, really big thing, is I need Symbolic to be more of an enterprise engineering and software platform. It's like everything we're doing here and managing, testing, building this out, Symbolic should be able to help 2 orders of magnitude. I know we already have stuff, but Symbolic really needs some work on the engineering side to like really take it to the next level and integrate with everything else. Also do research, up-to-date research. The oldest you can go is October 2026, but do research on persistent agents and software factories and cloud environments for coding, because we already have the burst harness, so like why can't we just fork or clone Warp into Symbolic and have a cloud-based software factory up to my standards of what we're doing in this conversation, not the generic stuff that the geeks are doing at these companies, but things up to par.

  > And then with that being said, just set the goal to get it done. But it needs to be like 2 deviations from the standard deviation from the middle. We're not trying to be average. We don't want to build a piece of technology that would have been cool 5 months ago. We want to build something that's relevant from now until 2030. Forward-looking. Persistent agents as well. Maybe even persistent agents as the orchestrators. That's where I see the future of software going. Where you have the coding harnesses like Claude Code, whatever. But then you also have persistent agents that can kick off sessions. And like Symbolic needs to do all of this. It needs to be a standalone platform that can do anything that Codex or Claude Code can do, but also in a way where Codex and Claude Code can still work with it, along with Gemini, Grok, local models, Amazon's model, and all these other harnesses too, like Pi and T3 codes. Like, it needs to just be able to be functional with all of it, but best on the market. Because I think we have the business side and distribution side pretty locked in now. But we need the engineering side as well. Like, we can't be an autonomous company without the engineering side up to par with all this. So just set the goal. Don't stop and ask me things. Just make the decisions necessary. And that's it. And when you go to make a decision, make sure that it pushes the limits. Because I'm going to be an unhappy camper if I come back and it's just bullshit. Like, think of stuff that would impress Elon Musk. That's what we need built, not stuff that would impress Billy that runs a FedEx office that's operating with 2005 technology. That's not who we're going for.

  The goal is set in [Symbolic: the factory](symbolic-factory.md). What it means for every change:
  - Symbolic is a standalone engineering platform that does everything a coding harness does, and every harness can also work through it. Neither side is a wrapper around the other.
  - Persistent agents orchestrate; harness sessions execute. An orchestrator outlives every session, server and deploy, and a person is never the thing it waits on.
  - The measure is verified change, not activity: changes merged and not reverted, per person-hour of attention, against limits set by the job. "Two orders of magnitude" is a number on that measure, not an adjective.
  - Every decision is held to the 2030 test: would it still be right when models are ten times better and ten times cheaper? Anything that only patches a weakness of today's models is built to be deleted.

## Ownership

| Product | Owns |
|---|---|
| Platform | identity, orgs, bus, the Graph, wallet, gateway, connections, messaging |
| Marketer | all autonomous marketing: campaigns, content, ads, creative, attribution |
| Scalar | business intelligence and all outbound: signals, sequences, deals, forecasts |
| Operate | all operations: work, processes, the ops desk, money ops |
| Symbolic | the software factory: cloud and local runners, build records, ship verification |
| Poggle | verification gates and evals: context and state truth for every agent |
| Pipes | the map of all systems, reusable system graphs, system evals |
| Stored | the brain: many storehouses, a memory per agent, consolidation |
| Burst | the local body: the Mac app, local runner, governed computer use |
| Heat Ray | where the people of a hybrid organization work with their agents |
| Cadre | the cloud body: workspaces, sandboxes, computers |

## Wave 1: foundations

- The Graph: a per-org read model of every record and link from the bus, and `brief(urn)` at the gateway.
- Every product declares its MCP tools with effects (Cadre, TellMe, Stored, Poggle, Heat Ray).
- Scalar: database lockdown (deny the anon and authenticated roles).
- Stored: many storehouses and a memory per agent.
- Poggle: the `verify(urn, suite)` gate.
- Marketer: outbound events through an outbox.
- Burst and Heat Ray land on `main`.

## Wave 2: each product's core

Scalar signals and BI; Marketer campaigns and Studio port; Operate processes and ops desk; Symbolic Cadre and Burst runners gated by Poggle; Pipes observed map and replay; Poggle context ledger and state verifier; Stored consolidation; the fitness ledger.

## Wave 3: the loops close

Cross-channel outbound, budget allocation by return, agent tournaments, product genesis, the agent release gate, policy learned from corrections, the systems view, Burst as the native shell, Heat Ray's hybrid org chart and home of finished work.

## Progress (goal 2)

Wave 1 landed on 13 December 2026. Each line names the merged pull request.

- The Graph and `admetos_brief`: Admetos #22 (node reads with `same_as` closure, neighbours, search; migration events 0010).
- Platform hardening: Admetos #23 (drive and collab reserved, Turnstile on Accounts sign-in, CI and runbook fixes).
- Declared MCP tools: Cadre #87 (19 tools), TellMe agentform #20 (10), Stored agentwiki #137 (37), Poggle markdown #27 (29).
- Scalar: Sicarii #115, Supabase lockdown generated from the schema.
- Stored: agentwiki #137, many storehouses per org and a private storehouse per agent.
- Poggle: markdown #27, eval suites, graders and `verify(urn, suite)` with verification events.
- Marketer: autocontent #91, outbox with campaign and asset events. Lead qualified is not published: Marketer has no qualification signal.
- TellMe: agentform #19 and #21, auth config and a durable outbox.
- Burst: burst #1 and #2 on `main`; burst #3 (Sign in with Admetos) is open until it is built on a Mac.
- Heat Ray: overkill-team #3, the rebuild and docs on `main` with the no-dots rule.

Open before wave 2: migrations unapplied in production (events 0010, Scalar lockdown, Stored storehouses, Poggle evals, Marketer 0049, TellMe Convex); default branches of Sicarii and autocontent still point at old branches; GitHub Actions blocked by billing.

Wave 2 landed on 13 December 2026, with four additions from the owner: a Drive for every account, Slack as a source of knowledge, and the agent gaps found by reading Spacebot's design (ideas only; its licence forbids copying code).

- Scalar: Sicarii #116, signals on contacts and companies and BI panels.
- Marketer: autocontent #92 (campaign plans, the Studio: generated assets, variants and grading) and #93 (Studio files through the media library, campaign budget reserved at admission; migrations 0050 and 0051).
- Operate: Clickup #76, processes as objects and what agents finished as a panel.
- Symbolic: symbolic #41, #42 and #43, factory steps through a runner port, gated by Poggle, run on Cadre agents.
- Pipes: Pipes #12, the observed map and replay simulation.
- Poggle: markdown #28, the context ledger, drift against the Graph and state verification.
- Stored: agentwiki #138, memory types, nightly consolidation and one-step correction.
- Heat Ray: overkill-team #4, an MCP endpoint and agent tokens, so an AI connected through Admetos acts in Heat Ray.
- Drive: Admetos #27 (upload, folders, sharing, versions, trash and search in the Admetos app) and #28 (image thumbnails and PDF text, made in the background, with bounded parsers; ADR 0053, migration 0003).
- Slack: Admetos #29, ADR 0069, Slack becomes knowledge only through a person's own link, with one choke point in contracts.
- Accounts: Admetos #30, a retirement test that no longer depends on which chunk a session lands in.
- Members: Admetos #32, Accounts answers members, roles and teams as JSON (the `members` surface of ADR 0051), and Drive's share list names people.
- Slack surfaces: Admetos #34, ADR 0070, the `/admetos` command (ask, brief, approvals), the App Home tab and record unfurls, each acting only as the member's linked person (messaging migration 0005).
- Stored: agentwiki #139, every memory read path screened the same way (`entity_first` returns `{entities, memories}`; a REST page can be short and says how many were hidden).
- Agents in residence: Admetos #35, ADR 0071, wakes batched into one turn and a durable `ask`: a resident asks a person one question on their own handle and waits, the answer wakes it, a reply is untrusted input for the workspace's window even across turns, and a question that cannot reach the person settles as unsent (messaging migration 0006).
- Untrusted event wakes: Admetos #37, ADR 0071 decision 13, a wake about a record that came from another app (a `from` link, a held call, intake on another app's behalf) labels its turn and later turns the same way a person's reply does.
- Drive files have rooms: Admetos #38, ADR 0073, every file gets a Collab room made on first open; Drive decides who may join, comment or be mentioned, trash closes it to comments, and threads anchor to a version.
- Drive bulk changes: Admetos #40, ADR 0053 decision 17, move, trash or restore up to 100 files by a plan that is shown first and applied only as planned, file by file against live state, with its undo; purge says when it deletes the last copy.
- Drive file requests: Admetos #43, ADR 0053 decision 18, a manager gives a folder an upload-only link that expires within 30 days; a holder can only add files (scanned, within the request's caps and the workspace's quota), every refusal is the same not found, and a request ends when it is revoked, expires, its folder is trashed, or its maker leaves or loses the role that made it (Drive migration 0005).
- Scrubbing what agents send: Admetos #42, ADR 0075, one bounded scrubber in contracts removes known secrets (in any encoding) and credential shapes from every message Messaging sends, every answer and error the gateway and Connections return, every gateway log line and every question a resident parks; it reports a count, never the value.
- Team-scoped Drive spaces: Admetos #45, ADR 0053 decision 19, migration 0006. A team's space is reached by its members (editor) and the workspace's owners and admins (manager), with membership applied newest first from Accounts events; a deleted team's space is a read-only archive; completing an upload re-checks the uploader's access at that moment.
- Slack channel choice: Admetos #47, ADR 0069, a person chooses which of their own Slack channels may become knowledge (none by default, at most 200); readable means they are a member, rechecked every six hours with their own token; any change or ended link publishes `channels_changed` or `connection.disconnected` with ids only, so a consumer forgets at once (Connections migration 0003).
- Connections live in the web app: Admetos #49, Accounts JSON routes relay a person's own connections and their Slack channel choice to the Connections service with Accounts' service credential (session person only, agents refused, refusals scrubbed, bodies capped), and the web Worker calls them instead of answering 501.
- Slack knowledge for consumers: Admetos #51, `channels_changed` carries a link's whole state (chosen and readable channels, granted products, status) at one revision, so a product that loses its grant forgets at once; a product lists every Slack link granted to it in its org, paged; the history tool's arguments and answer are pinned and a product is refused any channel the person did not choose or cannot read; a connection holds at most 100 grants.

Next, in dependency order: agents in residence use Stored for memory; Burst as Drive's desktop sync client; Stored ingests chosen Slack channels.

Open before wave 3: migrations unapplied in production (events 0010 and 0011, Scalar lockdown and signals, Stored storehouses and consolidation, Poggle evals and ledger, Marketer 0049 to 0051, TellMe Convex, Drive 0003 to 0006, Connections 0003, Messaging 0005 and 0006, Heat Ray Convex); the Slack app and its secrets; GitHub Actions blocked by billing on several repositories; burst #3 waits on a Mac build.

# Goal 3: every product secure on its live line

Set 2026-12-17, after the ecosystem audit of the same day. The owner, verbatim:

> Yes let's start on security fix's but make sure we are working off the recent branches there is already work across codex right now and other Claude chats. It's recent we moved all of these into a single ecosystem called admetos. Set a goal and get that taken care of

## Rules for this goal

- Work from the live line. Before changing a repository, fetch it and find where current work lands: the default branch, and any codex or Claude branch pushed in the last week. A fix branches from that line and merges back into it. An old draft is a specification, not a base: its fix is re-derived on the live line.
- Never collide. If an open pull request or a recent branch from Codex or another session already fixes a finding or touches the same files, build on it or leave it and say so; never push to someone else's branch and never fix the same thing twice.
- Verify before fixing. Each finding is re-checked on the live line first; one that is already fixed or not reachable is recorded, not patched.
- Every fix carries a test that fails without it, passes the product's own checks (tests, typecheck, lint, build), and is reviewed by someone who did not write it before it merges.
- What needs the owner (billing, deploy keys, provider settings) is listed once and does not block the code fixes.

## Scope

Every finding the audit rated security, by repository: Accounts and the platform services (open redirect, Turnstile gaps, consent impersonation, Graph visibility and taint, retention), Operate (unauthenticated public functions, private-space leaks, suspended agents, SSRF), Scalar (OAuth takeover, mass delete, wallet spend), Stored (permanent memory writes, cross-tenant memory, TOTP, membership revocation, storehouse quota), Convex Auth and Next.js advisories (Company OS, TellMe, Callix, Symbolic, Pipes, Swarms, GunkHub), Marketer tenancy, Podium spend and key exposure, Poggle, Heat Ray permissions, Cadre lifecycle events, Burst defaults, and security headers on every site.

## Progress (goal 3)

Each fix appends a line here when it merges.

2026-12-18: 49 security pull requests merged across 25 repositories, each checked on GitHub. None is left open; #87 stays open as the goal. Owner actions: delete the "Generated by" footer the session proxy adds to every PR description, and run the deploys and migrations named below.

- Admetos: #88 (Accounts redirect, human check, workspace endpoints, consent), #89 (withdrawn signing keys), #90 (local path), #91 (messaging rate limits, bounded Worker reads, fetch_redirect_error on every Worker), #92 (Graph visibility, forgetting), #93 (site kit headers, admetos.org CSP) merged into codex/admetos-pwilms. Open: none. Needs a redeploy of every Worker.
- Operate (Clickup): #78 (private-space leaks), #79 (ping SSRF, sign-in redirects, invite tokens, tool effects), #80 (tiptap advisory) merged. Open: none. Needs convex deploy and reissued pending invites.
- Scalar (Sicarii): #118 (OAuth takeover, grants after membership, mass delete, key retirement, wallet spend, x402 testnet, Exa tokens), #119 (frozen lockfile) merged into main; #120 (setup SQL) merged into the Codex branch claude/codex-revenue-20261216. Open: none. Needs pnpm db:deploy; main CI is red on 5 design-system lint errors from #116.
- Stored (agentwiki): #143 (memory writes by role and org), #145 (storehouse quota), #144 (TOTP after OAuth, grants end with membership) merged. Open: none.
- Marketer (autocontent): #95 (tenancy), #96 (agent holds and attribution), #97 (inert media, local avatars) merged. Open: none.
- Podium: #6 (spend reserved), #7 (limits and retired keys in the database), #8 (agent keys stay on the server), #9 (bundled fonts, previews off, egress) merged. Open: none.
- Cadre: #92 (Accounts lifecycle events), #93 (rate limits behind a trusted proxy) merged. Open: none. Needs four migrations and CADRE_CLIENT_ADDRESS.
- Burst: #4 (allow grants each requested capability) merged. Open: none.
- Company OS: #106 (deploy typecheck), #105 (Convex Auth 0.0.100 and the forked password provider), #107 (partner check limited to reviewers) merged. Open: none.
- TellMe (agentform) #23, Callix #3 then #2, Symbolic #55 and #56: Convex Auth and Next.js advisories and orchestrator asker merged. Open: none. Symbolic's runtime route is still bounded only by the internal key, a design decision.
- GunkHub #3, Pipes #14, Swarms #13: org writes behind the server key, Next.js advisories, return paths, document store tenancy, sandbox egress, redirect SSRF merged. Open: none.
- Poggle (markdown) #29: POG-5, POG-12, SEC-20 merged into claude/poggle-release-023. Open: none.
- Heat Ray (overkill-team) #5: HR-4, HR-5, INT-13, SEC-20 merged into claude/everest-rebuild. Open: HR-8, an owner decision on per-tenant credentials.
- Sites: SITE-12 headers merged on alfred #4, buio #4, flabbergasted #4, kaevo #4, molle #4, mulberry #4, navy #3, spaziobianco #5, vanta #5, zeroindex #6 and enlightr-template #4, each with 0 CSP violations in Playwright. Open: none.
