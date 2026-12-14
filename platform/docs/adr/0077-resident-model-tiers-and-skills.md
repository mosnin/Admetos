# 0077 Residents: model tiers and reflection into skills

Status: accepted (2026-12-14). Amends ADR 0054 (always-on agents: decisions 1, 6, 9 and 13) and ADR 0048 (change proposals: decision 5, who accepts). Builds on ADR 0068 (the fitness ledger, unchanged), ADR 0071 (wakes and asking), ADR 0075 (scrubbing) and Cadre's Agent Skills format.

## Context

A resident (ADR 0054) has one model route, so every step of every turn runs on it. Most wakes need no work: a task was created that is not the resident's business, a schedule fired on a quiet day. A resident strong enough to write well pays that model's price to decide it has nothing to do. People who set a five dollar day budget get fewer useful turns than they should.

A resident also learns nothing it can keep except 8 KB of memory (ADR 0054 decision 13). When it works out how to do something well, for example how this workspace wants follow ups filed, that method is gone at the end of the turn unless it squeezes a note into memory. Writing the method down as a playbook a person can read, correct and approve is the durable form, and ADR 0048 already defines how something that steers an agent may change: proposed, offered, accepted by a person, versioned. Nothing should ever change a resident's behaviour without a person seeing it.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **Two tiers: `triage` and `work`** (`MODEL_TIERS`, `packages/contracts/src/resident-skills.ts`). `ResidentSpec.model` is the work route, as it has always been. A new optional `ResidentSpec.triage` names a cheaper route, a `ModelRoute` under exactly the same rules (an Admetos route metered against the wallet, or a BYOK credential alias in AI Gateway; never a key). | Two is the smallest set that pays. A third tier would need a rule for every pair. Keeping `model` as the work route means no definition changes meaning. |
| 2 | **One route is today's behaviour byte for byte.** With no `triage`, every step runs on `model` with today's tools, today's system prompt, no tier record on the turn, the record or the event, and the same spec hash (absent optional fields do not enter the canonical JSON). | Nothing a person uses today changes. A test holds the tools, prompt and records of a one-route turn to what they were. |
| 3 | **Where a turn starts.** A turn starts on triage when the resident names a triage route and no person woke it: `event`, `schedule` and `quiet` wakes. A `summons`, `mention` or `answer` in the batch starts it on work (`startingTier`), because a person is waiting on the reply and a weaker first pass only adds delay. | Triage is for deciding whether there is anything to do. A person asking is already the answer to that. |
| 4 | **What triage may do, and how it escalates.** On triage the model is offered the gateway's read-only tools, `remember`, `read_skill` when it has skills, and the host's `escalate` tool. It is not offered writes or `ask`. It either ends the turn (nothing to do, or a summary) or calls `escalate`, after which the rest of the turn runs on the work route with every tool it is offered and the same transcript, so the work model starts from what triage read. Escalation is one way within a turn. A call to a write named in a triage reply is never sent, even when the same reply also escalated: tools are checked against the tier the reply was made on. | The cheap model never acts. The strong model is called only when there is something to do, and does not pay to read again what triage read. |
| 5 | **Budget per tier.** Both tiers spend from the one day budget (`microsPerDay`) and the one wallet hold per turn; each model call is priced by its own route (an unpriced Admetos route on either tier fails the turn before any call, as today). The turn records `tiers` (`{triage, work}`, steps and micro-dollars each), the record keeps `tiersToday` (reset with the day), `turn.completed` carries `tiers`, and the view shows `usage.tiers`. All of it only for a resident with a triage route. No separate cap per tier. | A cap on the cheap tier only pushes work to the expensive one; one budget is what a person reasons about. The split is shown so they can see whether triage is earning its keep. |
| 6 | **The fitness ledger is not read yet.** ADR 0068 is unchanged. Later, routing could read a resident's fitness: start on work when its triage decisions are often followed by a person's correction, or offer a cheaper work route to a resident whose claims are reliably met. The tier record above is what such a rule would be measured against. | Routing on a score before there is evidence that tiers help would be guessing. |
| 7 | **A skill is an Agent Skill.** `ResidentSkill` is `{name, description, body}`: the `SKILL.md` shape Cadre persists (`packages/core/src/agent-skill.ts`), with the Agent Skills name grammar (lowercase letters, digits and single hyphens, at most 64), a description of at most 1024 characters and a body of at most 4000. `skillMd` and `parseSkillMd` turn one into the document and back. A resident holds at most 8, at most 16384 characters together, names unique (`skillsProblems`, checked by `ResidentSpec`). | One format across the ecosystem: a skill a resident earns can be read by Cadre and anything else that reads `SKILL.md`. |
| 8 | **Accepted skills are a list it loads, not part of its instructions.** The system prompt lists each skill by name and description; the body arrives only when the resident calls `read_skill`, as a tool result framed as guidance that never widens its tools or autonomy and loses to its instructions. `read_skill` is a host tool: nothing leaves the host and it does not count as a tool call. | Bodies stay out of every turn's context until they fit, which is what keeps 8 skills cheap. A playbook that rewrote the instructions would be a resident editing its own system prompt. |
| 9 | **Reflection is opt in and bounded.** `ResidentSpec.reflect: true` turns it on; absent, nothing changes and no extra model call is made. It runs after a turn that `completed` with at least 3 tool calls (`REFLECT_MIN_TOOL_CALLS`), not when the turn ended by asking a person, at most once a UTC day (`lastReflectionDay`, written before the call, so a failed or empty reflection spends the day and never repeats), while fewer than 3 of its skill proposals wait on a person and it holds fewer than 8 skills, and only when the turn has a step and money left. It is one more model call on the work route, inside the turn's hold, offered only `propose_skill`, and asked to describe the method, not the case. | A playbook persists and steers later turns, so it is written by the stronger model. One call a day per resident is a cost a person can predict. |
| 10 | **A proposal, never a change.** A valid `propose_skill` becomes a `ChangeProposal` (ADR 0048) with target `{kind: "skill", ref: <resident URN>, from: <hash of its skill set, null for none>}`, `to` the hash of the set with the skill added (`skillSetHash`, order free), proposer the resident (`agent`), reason `requested`, a summary computed by the host (`Adds the skill <name>`), and a replay report that samples nothing (`skillReplay`): a skill has no recorded decisions to be replayed against, and the report says so. It is stored on the resident's record with the candidate skill and published as `com.admetos.agents.proposal.offered`. The resident's definition does not change. | The consent shape ADR 0048 already gives every product. Storing it on the record keeps it in the one compare and set that already guards the resident. |
| 11 | **Only a person accepts it.** ADR 0048 decision 5 gains a rule: a change to a `skill` or a `prompt` (`PERSON_ONLY_TARGETS`) is never accepted by an agent, under any mandate, because nothing can show it only tightens what an agent does. The resident API (`POST /v1/residents/:id/proposals/:p/accept` or `dismiss`) is for the people who manage the resident. Accepting is a compare and set on the skill set: if it changed since (a person's edit, another accepted skill), the proposal becomes `superseded` and 409 is returned. An accepted skill is appended to the definition, a new resident version with a new spec hash, and a `ChangeVersion` is kept on the record (the last 20). Offers expire after 14 days. Events: `proposal.offered`, `accepted` (with the version), `dismissed` and `expired`, each checked by `proposalEventProblems`. | Delegating a looser change is a person's call, always. A skill is the archetype of a change no replay can grade. |
| 12 | **The proposal's text is scrubbed and untrusted.** The description and body are scrubbed (ADR 0075) of the turn's agent token and every credential shape before they are stored; the name must already be in the skill grammar. Duplicate names (an accepted skill or a waiting proposal) are dropped. A proposal made while the resident held input from outside the workspace within the taint window is marked `tainted`. Events carry ids, hashes and the generated summary, never the description or body; the API shows the skill only to its managers, as fields and as `SKILL.md`, and a reader renders it as text, never markup. | The words came from a model that read workspace data. The person who accepts it is the check, and they are told where the words came from. |

## Alternatives

- **Route by a classifier call before the turn.** A separate yes or no call costs one extra call on every wake, including the ones that need work, and cannot read anything. Letting triage read and then escalate decides with evidence and passes that evidence on.
- **Let triage write and escalate only on failure.** The cheap model would be the one acting, which is the opposite of the point.
- **Put skills into the instructions on acceptance.** Every turn would pay for every body, and the resident's instructions would grow by machine-written text a person would then edit by hand.
- **Self-apply skills above a confidence bar.** Rejected by ADR 0048 decision 2: the system never changes itself silently.
- **Keep proposals in a separate store.** Another port and another adapter for a handful of rows that belong to one resident and must move with its version.

## Invariants, as tests

| Invariant | Test |
|---|---|
| A one-route resident runs exactly as before | `packages/residents/test/routing-skills.test.ts` "runs a one-route resident exactly as before"; the whole of `host.test.ts` unchanged |
| Triage reads, ends or escalates; the work route then has every tool; spend per tier | routing-skills "starts an event wake on triage...", "escalates to the work route..." |
| A write named on triage is never sent | routing-skills "never sends a write named on triage, even after an escalate in the same reply" |
| A person's wake starts on work; an unpriced triage route fails before any call | routing-skills "goes straight to work when a person woke it", "refuses an unpriced triage route..." |
| No reflection unless asked; at most once a day; not after a short turn | routing-skills "does not reflect unless the definition asks", "reflects at most once a day..." |
| A proposal changes nothing until a person accepts; events are valid and carry no skill text | routing-skills "proposes a skill after finished work..." |
| Scrubbed, bounded, deduplicated; stale proposals superseded; dismiss and expiry | routing-skills "scrubs what it proposes...", "supersedes a proposal...", "expires an offer after fourteen days" |
| Skill grammar, bounds, `SKILL.md` round trip (property, seed 20261214), order free hash; no agent accepts a skill | `packages/contracts/test/resident-skills.test.ts` |

## Security boundary

- Residents still hold no keys. A triage route is a `ModelRoute`: an Admetos route or a BYOK credential alias resolved by the model adapter in AI Gateway.
- The triage tier is strictly narrower than the work tier: no writes, no `ask`.
- A skill never widens a resident's tools or autonomy; Govern and the floor apply to every call as before.
- Only a person who manages the resident sees, accepts or dismisses its proposals; no agent accepts a skill under any mandate.

## Solo account

Nothing new is asked. A person who wants a cheaper first look adds a triage route; one who wants playbooks sets `reflect`. Each proposal is one accept or dismiss.

## Migration

Additive. New optional fields on `ResidentSpec` (`triage`, `skills`, `reflect`), `TurnEventData` (`tiers`), `ResidentView` and the record; a new contracts module; two new routes and two `residentsClient` methods. ADR 0048's acceptance rule gains `PERSON_ONLY_TARGETS`, which only refuses agents on targets no product uses yet. No stored resident changes meaning.

## Not yet

- No reading of the fitness ledger for routing (decision 6).
- No UI for skill proposals in the Admetos app; the API and the bus card are how a person sees one.
- A skill is removed or edited by a person editing the definition (`PUT`), which is not yet recorded as a version (ADR 0048's same gap for hand edits).
- The `agents` app's manifest must declare `proposal` and the four proposal event types it now publishes.
