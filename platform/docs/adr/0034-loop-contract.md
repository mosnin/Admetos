# 0034 The loop contract: a goal, a measure and a pinned procedure, versioned in Pipes

Status: accepted (2026-12-08) for what Pipes ships: decisions 1, 2, 6 and 7, manual and schedule triggers from 4, and `loop.created`, `loop.version_published` and `loop.activated` from 9. Proposed for the rest. Builds on ADR 0030 (claims and verdicts) for grading, ADR 0024 (event safety) for triggers, ADR 0025 and 0026 for calls and held approvals, and ADR 0015 for nouns.

## Context

Products in Admetos pursue standing goals with repeatable procedures: a specialist's playbook, a Pipes workflow, an SOP in Company OS. None of them stores the goal next to the procedure, so nothing says whether a procedure works. Google's Stitch Loop (experimental, announced 2026-11-18) stores the goal and its metrics and improvises the procedure; Pipes stores the procedure and had no goal. The product map gives Pipes "the procedures people and agents follow, and their runs". This ADR makes Pipes the registry and runtime for loops: a goal, a measure and a pinned procedure, versioned, and graded through the claims of ADR 0030.

Pipes already ships the first part (Pipes `docs/loops.md`): loops with immutable, content-addressed versions; a pinned workflow version whose hash is the run's `versionId`; drafts only from agents; activation only by a person with `loops.manage`; `loop.created`, `loop.version_published` and `loop.activated` through the outbox; five MCP tools declared with their effects.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | A loop is a Pipes noun `loop`, `is: document`, URN `urn:admetos:pipes:loop:<id>`. Its content lives in immutable `loop_version` records (`is: document`) whose id is the hash of the loop id and the canonical content. An iteration is a `run` (`is: run`) linked `part_of` the loop; anything waiting on a person is an `approval_step` (`is: work`). | No new kind is needed (ADR 0015). Immutable versions make every run and verdict point at what actually ran. |
| 2 | A loop version holds: objective, up to five measures, a pinned workflow version (id `wfv_` plus the first 128 bits of the frozen snapshot's sha256, with the full hash beside it), triggers, an autonomy ceiling (`propose`, `act_with_approval`, `act`), rails and skills. Changing the objective makes a new loop. A run of the loop uses the pinned snapshot, never the live design, and refuses one whose content no longer matches its hash. | A history graded against one objective must not silently become a history against another, and replay is only meaningful against what ran. |
| 3 | **A loop's measure is an ADR 0030 `measure` check, and grading is ADR 0030, not a Pipes format.** A measure names a gateway tool with effect `read`, its arguments, a path to one number, a direction (`up`, `down`, `at_most`, `at_least`, `unchanged`), an optional threshold and a horizon. When a run of an agent-performed loop starts, Pipes measures the baseline and makes one claim per measure: subject the run's URN, claimant the performing agent, `dueAt` the start plus the horizon. Pipes grades it at `dueAt` with its own measurement as the `probe` grader and publishes `claim.made` and `claim.graded`; it declares `{kind: "claim", is: "claim"}`. A run performed only by people makes no claim (ADR 0030 decision 10). | One shape for "did it work" lets Govern count a loop agent's record next to every other agent's, and the independence rule holds because the measurement, not the agent, grades. |
| 4 | Triggers are a closed set: manual, a schedule, an Admetos event type with equality filters, or a measure crossing a threshold. Every fire passes the SDK safety primitives (ADR 0024): processOnce, reaction budget, loop breaker, hop limit, causation id; threshold triggers use a dead band. Concurrency per loop defaults to one with coalescing. Pipes declares every event type a loop may subscribe to in `events.subscribes`, from a fixed allow-list. | Agents author loops; a loop that triggers itself is the first failure to expect. |
| 5 | Steps that act call tools through the org's gateway (ADR 0012) as a Govern-provisioned agent. A held call (ADR 0026) puts the run in waiting and becomes an `approval_step` card. The loop's autonomy ceiling is applied before the gateway and can only make a call stricter. A loop whose repeated calls need standing approval asks for a mandate (ADR 0031) rather than holding each call. | One policy point and one approval flow for every product; Pipes holds no tokens for other products. |
| 6 | Pipes declares one `mcp.url` and every tool's effect in its manifest (ADR 0025), held equal to `tools/list` by a test. | Undeclared tools are treated as destructive and irreversible. |
| 7 | Agents may create loops and propose versions; both are drafts. Activating, pausing and archiving need a person with manage permission, checked on the actor and not only the role (an agent token may carry the Owner's role). Setting autonomy `act` needs a person. The diff shown is computed from the two versions. | Same consent shape as propose-only playbooks (ADR 0027) and Operate's screen proposals. |
| 8 | Loops are shared by publishing a version to `org` or `public` (Clusters). Installing forks the version, with a `from` link to the source and an update notice; the fork starts as a draft. Secrets and memory never travel. | A loop acts; it must not change under its installer without consent. |
| 9 | Pipes publishes `loop.created`, `loop.version_published`, `loop.activated`, `loop.paused`, `loop.archived`, `run.started`, `run.completed`, `run.failed`, `approval_step.requested`, `approval_step.resolved`, and ADR 0030's `claim.made` and `claim.graded`, with ids and titles only (a claim's statement and numbers as ADR 0030 allows). | Other products react without reading Pipes' tables. There is no `run.graded`: a verdict is the grade. |
| 10 | Pipes does not host a long-running agent, a sandbox, code changes, an inbox, insight mining, tool policy or a track record. Those stay with agent-starter, Symbolic and Cadre, Operate, the owning products, and Govern (which keeps the record from `claim.graded`). Confirmed specialist playbooks are stored as loop versions in Pipes. | One owner per capability; Pipes adds the goal, the version and the measurement. |

## Consequences

- Done in Pipes: one trunk (the November runner with the Admetos integration merged in), run versions as content hashes, the manifest declaring `workflow`, `run`, `approval_step`, `loop`, `loop_version` and all 27 MCP tools on one endpoint (the older `/api/protocol/mcp` design endpoint was folded into `/api/mcp` and removed), loops slice 1.
- Next in Pipes: a gateway client and the measure read; claims and verdicts (decision 3); then event and condition triggers on the bus; then tool-call steps and held calls.
- Operate's Inbox gains `approval_step` cards from Pipes; Operate needs no Pipes-specific code beyond reading the card.
- Govern sees loop agents' records with no Pipes-specific consumer.
- Verdicts are honest about attribution: `met` says the number moved in the stated direction by the horizon, not that the run moved it.

## Rejected

- **Loops as objectives only, procedure improvised (the Stitch model).** Nothing to version or replay, and no way to tell a good procedure from a lucky model.
- **A Pipes `run.graded` event and grade format.** It would be a sixth way to say "did it work" the year ADR 0030 made one.
- **Loops as a new shared-model kind.** `document`, `run` and `work` already describe every part.
- **Shared loops as references, like Operate's shared panels.** A panel only draws; a loop acts, so an upstream edit would change what an agent does in another org.
- **Pipes calling other products with its own stored secrets.** It would bypass gateway policy and held approvals.
- **A Stitch adapter.** The API is experimental and has no export.

Specs: shared-model, app-manifest, events, mcp-gateway, sdk (safety), tokens, claims.
