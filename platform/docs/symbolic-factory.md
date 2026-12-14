# Symbolic: the factory

Set 2026-12-14. The owner's words are in [goal.md](goal.md), verbatim. This file is the goal for Symbolic and the decisions that carry it. The decisions are made; each one names what would make us change it.

## The goal

Symbolic is the engineering half of the autonomous company: a standalone cloud software factory where persistent agents take intent to verified, shipped change across every Admetos product, with any harness and any model, and where people spend attention only on decisions that are theirs.

## The number

The measure is verified change per hour of human attention.

- **Verified change**: a change merged to a default branch, deployed where the product deploys, and not reverted or patched for a defect it introduced within 30 days. A change that is reverted counts as minus one.
- **Hour of human attention**: every minute a person spends specifying, answering, reviewing or fixing, recorded where it happens (approvals, comments, edits). Waiting is not attention; reading the result is.
- **Two orders of magnitude** means 100 times the baseline measured on the ecosystem's own engineering as it is run today: one person directing agents by hand, as in the session that set this goal. The baseline is taken from that work's own records, not estimated.

The measure is held honest the way [the benchmark](benchmark.md) holds every product: limits come from the job, the graded team never writes its own denominator, and a change that raises one number and lowers another does not ship. The factory's own dimensions are added to the benchmark:

| Dimension | Measure | Limit |
|---|---|---|
| Lead time | intent recorded to verified change live | the time the slowest required check takes |
| Survival | verified changes not reverted or patched within 30 days | all of them |
| Escape | defects found after merge, per verified change | zero |
| Attention | human minutes per verified change | the minutes of the decisions that are genuinely a person's |
| Cost | compute and model spend per verified change | reported, budgeted per orchestrator, never hidden |
| Resume | an orchestrator killed at a random point continues with no lost or repeated effect | every time |
| Reach | harnesses and models that pass the conformance suite | every one on the supported list |

## Decisions

### 1. Two kinds of agent: orchestrators persist, sessions execute

An **orchestrator** is a persistent agent with an identity in the Admetos agent registry, a budget, a policy, a memory and a record. It owns an outcome (a product's reliability, a migration, a customer's request), not a single task. It plans, starts sessions, reads their evidence, decides, and starts more. It outlives every session, server and deploy.

A **session** is one harness run in one environment doing one bounded piece of work: Claude Code, Codex, Gemini, Grok, a local model, or Symbolic's own harness. Sessions are cattle; orchestrators are accountable.

Orchestrators compose. The ecosystem's engineering is itself a tree of orchestrators: one per product, one for cross-product contracts, one for security, each answering to a person who owns the outcome. Orchestrators talk to each other through the same record and events, never through private channels.

*Changes if*: a single harness ships durable multi-day autonomy with the same accountability, at which point it becomes one more session kind under the same orchestrator.

### 2. Every harness, both directions

**Symbolic drives harnesses.** One session protocol (start, stream, steer, interrupt, fork, resume, collect artifacts, report cost) with an adapter per harness: Symbolic's own harness, Claude Code, Codex, Gemini CLI, Grok, OpenCode, Pi, T3 Code, Amp, Cursor and Goose. Models are reached through any provider: Anthropic, OpenAI, Google, xAI, Amazon Bedrock and local models through an OpenAI-compatible endpoint (Ollama, vLLM, llama.cpp). Every adapter passes one deterministic, offline conformance suite against a fake harness before it is listed. A harness that cannot pass is not supported, it is not "mostly working".

**Harnesses drive Symbolic.** Symbolic is an MCP server, an Agent Client Protocol agent, a CLI and an API. From inside Claude Code, Codex or any other harness, one command hands work to the factory, attaches to a running session, forks an environment or reads a verdict. Agent-to-agent traffic between orchestrators uses an open protocol (A2A), so an outside company's agents can be orchestrated or orchestrate.

Symbolic's own harness exists so the platform is complete without any vendor, and so we control the parts the market does not: forking, verification and the record.

*Changes if*: a protocol we chose loses to another; adapters are the cost of switching, never the core.

### 3. Environments are values that fork

Every session runs in an isolated environment that is a value: repository commit, toolchain image, data fixture and secrets by reference, addressed by digest and reproducible from it. Environments snapshot, fork and branch with copy on write, fast enough that forking is the normal way to try something.

Providers sit behind one port: Burst for local macOS virtual machines, our own microVM pool for the cloud, and adapters for hosted sandboxes. Which provider runs a session is policy (cost, data residency, hardware), not code.

*Changes if*: a provider's fork is not fast enough to make search the default; the port lets us replace it without touching orchestrators.

### 4. Search, not single attempts

When the outcome of a change is uncertain, the orchestrator forks N environments and runs diverse attempts: different models, harnesses and approaches. It keeps the attempt whose evidence is strongest. Compute goes where uncertainty is; a typo fix gets one attempt, a migration gets a tournament. Losing attempts are kept in the record, because what failed is evidence.

### 5. Verification is the product

A change merges on evidence, never on an agent's say-so. The gate is assembled per change from:

- the repository's own tests, typecheck, lint and build;
- mutation testing of the change's own tests, so a test that cannot fail does not count;
- property and state tests where the change touches state (StateExhaustor, MigrationTwin);
- the benchmark's job cards for every product the change touches;
- ShipTruth against the deployed product, not the diff;
- security and dependency scans;
- review by an agent of a different model family than the author, and by a person only where policy says the decision is theirs.

The author never grades its own work. Evidence is attached to the change and kept in the record.

### 6. Every change is a claim, every agent has a track record

Each change an agent makes is a claim graded after it ships: did it survive, did it cause an incident, did the benchmark move the way it said. This is Operate's calibration and the Admetos claim events, reused. Track records are kept per agent, harness, model and kind of work, and routing (ModelAudition) sends work to whoever has earned it. The fleet learns whom to trust with what, from outcomes, not from leaderboards.

### 7. People are asynchronous authority

A person is never the thing an orchestrator waits on. Policy (ScopeFence and Admetos Govern) names what needs a person: irreversible, costly, customer-facing or outside an agent's grant. Those go to the Admetos approvals inbox and arrive where the person already is (Podium, Operate, the phone). While a decision is pending, the orchestrator works on everything that does not depend on it, and forks environments to have the answer ready for either choice.

### 8. One record, and state is a projection of it

Every session event, decision, evidence item and approval is appended to Recordings. An orchestrator's state is a projection of its record, so a crash, a deploy or a moved region resumes exactly where it was, with no repeated side effect: every external effect is keyed and idempotent. The record is what replay, diff, audit and the track records read. GunkHub's flight recorder and Symbolic's Recordings are one thing; it becomes Recordings.

### 9. The ecosystem is one system

The factory works across all Admetos repositories at once. A change to a shared contract ships with every consumer's update in the same change set, verified together. The product map decides which product owns a change, and a change that would build in one product what another owns is refused before work starts.

### 10. We are the first customer

The loop that set this goal, run by hand (audit, plan, parallel builders, independent review, fixes, merge), becomes a factory definition that runs itself on the Admetos ecosystem. Symbolic is not shipped to anyone else until it is the way we build ourselves, and its numbers are taken from that.

### 11. Enterprise from the first line

Sign-in, roles and agent identity come from Admetos. Policy, budgets and a kill switch exist per orchestrator. Secrets are referenced, never copied into an environment's image or a record. Every action is audited. Data stays in the region its environment provider is pinned to.

### 12. The 2030 test

Every decision is checked against one question: would it still be right when models are ten times better and ten times cheaper? Scaffolding that only patches a weakness of today's models is marked as such in the code and built to be deleted. What should survive is what gets more valuable as models improve: forkable environments, verification, the record, track records, policy and search.

## What is reused

The audit of 2026-12-14 found that Symbolic grades and records agent work well but never executes it itself: execution lives in Cadre and Burst. The factory is built by finishing what exists, not beside it.

| Job | Owner and code | How the factory uses it |
|---|---|---|
| Factory definitions | Symbolic Factories, Open Factory Spec (MIT, vendored) | Upgraded to the spec's v0.2 with a Symbolic profile for merge gates, deploy, budgets, audit and residency |
| Sessions | Symbolic's runner port (`packages/factory-runners`) | Extended into the typed session protocol; the Cadre runner stops parsing chat text |
| Computers and sandboxes | Cadre's `SandboxProvider` | Gains snapshot, fork and outbound-only workers; hosted sandbox adapters live there. Symbolic's own sandbox bridge is frozen |
| Local runner | Burst (`burst-device`, headless on Linux) | Driven as a separate process through the runner port |
| Verification | Poggle's `verify` gate, the Admetos conformance kit, overkill-setup's Preflight, the Admetos benchmark | Assembled per change; Symbolic gets its own job cards |
| Durable execution | Symbolic's Postgres step claims | The one engine; Convex Flow and the in-memory worker queue move onto it |
| Agent identity, spend, audit | Admetos agent registry, residents and Govern (mandates, fitness ledger, audit ledger) | Orchestrators are registered agents; budgets are mandates |
| Claims and track records | Admetos claim events, Operate's calibration | Every merged change is a claim graded after it ships |
| Work items | Operate | Flow issues mirror there; no second tracker |
| Workflows | Pipes | Factories are published to Pipes as system graphs, not rebuilt as generic workflows |
| Deploy and source | Admetos GitHub, Vercel and Cloudflare connectors | Replace Symbolic's own GitHub app |
| Run record | Symbolic Recordings | GunkHub's duplicate recorder retires; its triage, cause, patterns, fleet and budget tools move into Symbolic's SDK |
| Events | Admetos outbox and bus | Run lifecycle is published, so other products see the factory without new screens |

Warp's client is AGPL and its server is closed, so nothing of it is copied. Its MIT repositories (the Open Factory Spec, its examples and its agent worker) may be used with attribution, and its ideas (a control plane apart from the execution plane, workers that only dial out, per-agent secret allowlists, blueprints with human gates) are rebuilt in our own code.

## Order of work

No dates. Everything that can run in parallel does.

1. **Foundation**: the session protocol, the first adapters with the conformance suite, the orchestrator runtime on the record, and the environment port with one cloud provider and Burst.
2. **Evidence**: the assembled verification gate, cross-family review, and search across forks.
3. **Ourselves**: the ecosystem's own engineering runs through the factory, and the baseline and the number are measured from it.
4. **Judgement**: track records from graded claims, and routing by them.
5. **Reach**: every harness and model on the list, and Symbolic usable from inside each of them.
