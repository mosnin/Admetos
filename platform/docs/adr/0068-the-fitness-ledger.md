# 0068 The fitness ledger

Status: accepted (2026-12-13)

## Context

Agents already publish what they claim and products already grade it: `claim.made` and `claim.graded` (ADR 0030), a person's correction as a refuted claim (ADR 0056), Poggle's gates as `verification.passed` and `verification.failed`, billing's ledger lines naming the agent that spent, and each source's own spend on the agent's card (ADR 0055). Govern keeps scorecards per agent version and capability from the claims it receives (ADR 0047).

What nobody has is one answer to "how good is this agent, and what does it cost" across every product. Autonomy, budget and routing (the next wave) all need that answer, from the same evidence, computed the same way wherever it is read.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **The ledger is a read over the bus's `events`, `objects` and `links`.** No table, no write on publish. Migration 0011 adds one partial index, `events (orgid, received_at)` over evidence types only, so the read is bounded without slowing every other publish. | The log is the only truth. A correction published today changes the ledger at once, and nothing can drift from what products said. |
| 2 | **Evidence counts only from the product that owns it, in the org's own installations.** A claim event counts when its publisher, type, claim URN and subject all name the same app, the claim parses and the verdict passes `verdictProblems` (no self-grading, ADR 0030). Verification counts when the run is the publisher's own record. Spend counts from billing alone. `publisher_org` must be the org, so consent to publish into an org cannot write an agent's record there. | The bus accepts claim events without checking their content. The ledger is what grants autonomy later, so it must not be writable by any installed app. |
| 3 | **An agent is a node of the Graph** (ADR 0067): records joined by `same_as`. Its Admetos ids are the `agt_...` ids its URNs name (Govern's record, the agent layer's), which is how claimants and billing name it. The ranked list groups every candidate in one `same_as` walk (`identities`, a batch form of the Graph's closure). | One agent, one record, whichever product the reader starts from. One naming rule across registry, Graph and ledger. |
| 4 | **The counts.** Per window (1 to 365 days ending now, by when the bus received each event): claims made, still open, and the latest verdict per claim (`met`, `missed`, `refuted`, `unevaluable`), overall and per capability (`<app>_<tool>`, else the claim's app, ADR 0030 decision 9); verification runs passed and failed, per suite, attributed when the run is about one of the agent's records or a record it claimed about in the window; spend as billing's net charges in the window and the cards' spend this month. | The same vocabulary as claims and scorecards. Per capability, so a safe tool cannot launder a risky one. |
| 5 | **The score.** Evidence = claims' verdicts plus gates (a pass is `met`, a fail is `missed`, never `refuted`). `fitness = lower bound of the 95% Wilson interval of met / (met + missed + 2 x refuted)` over that evidence, `unevaluable` ignored (`scoreOf`, ADR 0047), four places; null with no evidence. `insufficient` below 10 graded outcomes, `scored` from 10. `calibration` is the same score over claims alone. Pure, in `@admetos/contracts` (`fitnessOf`). | The lower bound is what the evidence supports: one lucky claim scores about 0.21, thirty held claims about 0.89. That is the prior: an agent starts unproven and earns its number, with no free parameter to argue about. The same function as scorecards, so Govern's comparison and the ledger never disagree. A gate failing is "did not achieve it", which is `missed`. |
| 6 | **Cost is beside the score, not in it.** `costPerHeld` = window spend / (claims met + gates passed), whole micros, null when nothing held. The ranking (`compareFitness`) is scored before insufficient, then score, then cheaper held outcome, then id. | Spend comes in several currencies and windows; folding it into one number would need a conversion and an opinion on how much quality a dollar buys. The reader that allocates budget (wave 3) makes that call with both numbers in front of it. |
| 7 | **Two reads under `events:read`, bound to the token's org**: `GET /v1/fitness/agents/:urn` (any URN of the agent; 404 when the node is not an agent) and `GET /v1/fitness/agents` (agents with evidence, ranked, at most 100). Each takes at most 5,000 evidence rows per query, newest first, and says `truncated`. Lists go to SQL as one JSON array (`json_each`), never one parameter per item. | Same scope as the Graph; the ledger is ids, counts and money, which every member may already see as activity and billing events. D1 refuses more than 100 parameters a query. |
| 8 | **`admetos_fitness {urn?, days?, limit?}` is the ninth core tool at the gateway**, read-only: one agent's entry, or a compact ranked list (at most 50). | An agent or a person asks "who is good at this" in one call, with the same graph token as `admetos_brief`. |

## Rejected

- **A ledger table updated on publish.** It would have to replay verdict order, corrections and `same_as` changes in the publish batch, for a read that is cheap at these bounds.
- **A Beta prior with tuned parameters.** Equivalent in spirit, but every reader would have to agree on the parameters; the Wilson bound is already the platform's score.
- **Counting cost into the score.** See decision 6.
- **Following an Operate task's assignee to attribute gates.** A card's assignee changes; a claim is the agent's own statement about the work. Left until a product needs it.

## Open risks

- **Gaming by easy claims.** Refutations count double and people's corrections land as refutations, but claims are not yet weighted by difficulty. The right weight needs real graded data.
- **Double counting.** A gate about work the agent also claimed counts twice if the claim is graded by the same probe. Products should not grade a claim with the gate that already published a verification.
- **Window by receipt.** Windows use when the bus received an event, not the verdict's own time, so a late-published verdict lands in the window it arrived in.
- **Large orgs.** At 5,000 evidence rows a query the counts become a floor (`truncated`). The store question in ADR 0067 applies here too.

## Migration path

Additive: `0011_fitness_evidence.sql` is one partial index; the reads still answer without it, scanning instead. Products publish nothing new. Govern's autonomy dials, budget allocation and routing read the ledger in later waves; nothing here changes what an agent may do.

## Security boundary

The ledger holds ids, counts, scores and money: never a claim's statement, a verdict's evidence or a person's name. Every query names one org and only that org's own publications count, so neither another org nor an app that does not own the evidence can move an agent's score.
