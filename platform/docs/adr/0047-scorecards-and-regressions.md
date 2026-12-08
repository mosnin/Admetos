# 0047 Scorecards and regressions

Status: accepted (2026-12-08). Builds on ADR 0030 (claims and verdicts), ADR 0041 (replayable decisions) and Operate's situations (the dead band). ADR 0048 is what a regression opens.

## Context

Admetos grades work. A claim names what an agent's work should cause, a grader returns `met`, `missed`, `refuted` or `unevaluable` (ADR 0030), and Govern keeps a track record per agent version and capability. Nothing reads that record to act on it. A new agent version that does worse work through one tool keeps the same autonomy until a person happens to look. Operate grades decisions (calibration), Podium replays corrected decisions by hand (`pnpm eval:decisions`), and Pipes measures loops, but each says "this got worse" its own way, if at all, so no proposal anywhere can carry evidence another product can read.

Saying "this got worse" well is hard in two places. With little evidence any comparison is noise, and a rule on a threshold flaps: a subject sitting on the line opens and closes an alarm with every verdict, which teaches people to ignore it (Operate's situations learned this).

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **A scorecard** (`@admetos/contracts` `Scorecard`) counts verdicts for one subject at one version over a window: `{subject: {kind, ref, version, capability?}, window, counts, open, score}`. Subject kinds are `agent`, `policy`, `routing`, `prompt`, `skill`, `loop`: each is something a proposal (ADR 0048) can change. An agent is scored per capability (`<app>_<tool>`). | ADR 0030 decision 9: a safe capability must not launder a risky one. The owning product keeps the scorecard; the shape is shared so the evidence means the same thing in every proposal. |
| 2 | **The score** is `met / (met + missed + 2 x refuted)` with its 95% Wilson interval, rounded to four places. `unevaluable` never counts. | Work that was wrong costs more than work that did nothing (ADR 0030). Wilson is honest at small counts and at 0 or 1. Rounding makes the same counts the same bytes in every product. |
| 3 | **The comparison** (`compareScores`) is `insufficient` when either side has fewer than 20 graded verdicts; `regressed` when the current interval lies wholly below the baseline's, and, once regressed, until the current upper bound reaches the baseline's rate; `improved` when it lies wholly above; else `steady`. | Too little evidence is never a regression. The gap between entering (below the lower bound) and leaving (up to the rate) is a dead band, so a subject on the line does not flap. |
| 4 | **The baseline** is the version the subject replaced, when it has at least 20 graded verdicts on the same capability; else the same subject over the window before (30 days each). | A version change is the commonest cause of a regression and the cleanest comparison; the window fallback still catches drift. |
| 5 | **A proposal opens on entering `regressed`** (`opensProposal`), never on staying there. The product persists the last state per subject. | One regression, one proposal. A regression that persists past the proposal's 14 days opens a fresh one only after it recovers and regresses again. |

## Alternatives and failure modes

- **A fixed drop threshold** (rate fell by 10 points): flaps at the line and fires on three verdicts. Rejected for decision 3.
- **A sequential test (SPRT, CUSUM).** Better power, but harder to explain on a card and to reproduce in another product from counts alone. The Wilson rule is reproducible from the four counts a scorecard carries.
- **Scoring agents across capabilities.** Hides the one tool that got worse behind the nine that did not.
- **An OLAP store for scorecards.** The counts are small (one row per subject, recomputed from claims Govern already keeps). Not needed; noted in the gap audit.
- Failure modes: graders that never grade (the subject stays `insufficient`, which is correct and visible as `open`); a grader that grades everything `refuted` (ADR 0030's independence rule already refuses a grader in the claimant's own role); clock skew between products (windows are on the verdict's own time).

## Invariants, as tests

- `packages/contracts/test/improvement.test.ts` (seed 20261208): the interval contains the rate and stays in [0, 1]; the score is deterministic; fewer than 20 graded verdicts is never `regressed`; a subject never regresses against itself; more refuted never raises the score; over an oscillating stream at the entry line the dead band opens one proposal where a plain threshold opens more than three.
- Govern `src/lib/improvement/improvement.test.ts`: Govern's copy scores as the contract does; a new version compared with the one it replaced opens once and not again; the window fallback works when there is no earlier version.

## Migration path

Additive. Products that do not score publish nothing new. Govern computes scorecards from `admetos_claims` it already keeps and stores the last state per subject in `admetos_score_states` (migration `20261223_admetos_improvement_loop`). Podium's eval and Operate's calibration can emit the same `Scorecard` shape later without a contract change.

## Security boundary

A scorecard holds ids, counts and times: never the claim's content, the work's arguments or a person's name. Scoring reads only one workspace's claims. A regression changes nothing by itself: it opens a proposal (ADR 0048), which a person accepts.

## Solo account

Nothing to set up. A person with one agent gets scorecards as soon as graders return 20 verdicts on a capability; until then the subject is `insufficient` and nothing is offered.

## Product adoption

Govern, end to end: scorecards per agent version and capability from its claims, hourly from the existing `admetos-events` cron. The scorecards ride on the proposal events of ADR 0048 (`reason.baseline`, `reason.current`), so any product reading `com.admetos.*.proposal.*` reads the evidence.

## Owner steps

- Apply Govern migration `20261223_admetos_improvement_loop.sql` (rollback in `.down.sql`). No new environment variables.
