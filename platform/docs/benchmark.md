# The Admetos benchmark

Set 2026-12-14. One general benchmark for every product and for the ecosystem as a whole, plus a specialized test for each product. It grades the products; it does not decide what they are. The owner's direction is in [goal.md](goal.md), under "Rules for this goal".

## Why our own

Existing benchmarks measure a product against the products around it, so the best they can say is "near the middle". This one never compares Admetos with another company. Every number is measured against a limit that does not depend on what anyone else has built:

- **The limit of the job.** The fewest decisions a person must make to get something done is a property of the job, not of any product. Anything past that is cost the product added.
- **The limit of the person.** How fast people perceive, how many choices they can weigh, how far they can see and reach. These are properties of people, measured in research on perception and motor control, not industry averages.
- **Zero.** Defects, duplicated jobs, re-typed facts and dead ends have a limit of none.

A product at the limit cannot be beaten on that measure, only matched. That is what "far outside the distribution" means here: not 10% better than the field, but at the floor the field never looks for.

## How a score is computed

Each measure gives a **limit ratio** between 0 and 1: the limit divided by what was measured (for costs such as steps and time), or what was measured divided by the limit (for coverage such as agent parity). 1 means at the limit.

A dimension's score is the mean of its measures. The **product score** is the weighted geometric mean of its dimension scores, and the **ecosystem score** is the geometric mean of the product scores and the ecosystem dimension.

The geometric mean is deliberate. In an arithmetic mean a brilliant engine makes up for broken brakes; in a geometric mean it cannot. A dimension at 0.5 caps the whole score at roughly its share of 0.5, and a dimension at 0 makes the whole score 0. The only way to raise the score is to raise everything together, which is how a hypercar is built: the whole car, not one camshaft.

Dimension weights start equal. They change only by a written decision in this file, never to make a score go up.

## The general benchmark: ten dimensions

Every product is measured on the same ten. Each row says what is measured, its limit, and how the harness gets the number without anyone's opinion.

| # | Dimension | Measured | Limit | How |
|---|---|---|---|---|
| 1 | **Effort** | interactions (clicks, taps, keystrokes past the content itself) to finish each of the product's core jobs | the job's own decision count, written in its job card | a scripted person runs each job in a real browser and counts |
| 2 | **Speed** | input to visible response, p95; navigation to usable screen, p95 | 100 ms for a response, 1 s for a new place (the thresholds at which people stop feeling direct manipulation and then lose flow) | browser traces during the job runs |
| 3 | **Calm** | choices visible at once on each screen; words on screen that are not the person's own content; navigation items | a budget per screen kind, set in this file and only lowered: 7 primary actions, 6 menu items, the product's named places in its navigation | the DOM at each captured screen |
| 4 | **Truth** | screens showing invented data, success shown for a failure, an internal term in copy, a console error | 0 | the eval's detectors and a copy lint against the internal word list |
| 5 | **Craft** | design-system breaks (raw colour, off-scale radius or type, a non-squircle corner, a dot, a wrapped label, layout shift); renders that overflow or clip at 375 and 1440 in light and dark | 0 | the eval's backstop on every screen, both themes, both widths |
| 6 | **Access** | WCAG 2.2 AA violations; jobs that cannot be done by keyboard alone | 0 | axe on every screen; each job also run keyboard-only |
| 7 | **Forgiveness** | share of destructive or consequential acts that can be undone or are confirmed before they happen | 1 | the manifest's declared effects against the undo or confirm path, checked by running each one |
| 8 | **Agent reach** | share of the product's core jobs an agent finishes through the one Admetos connection, within its permissions, and the tool calls it took | 1, and the job's decision count | the same job cards run by an agent through the MCP gateway |
| 9 | **Reliability** | share of job runs that succeed when a dependency fails, is slow or answers twice | 1 | the job runs repeated under injected faults |
| 10 | **Taste** | the seven gates (Job, Ecosystem, Structure, System, Components, Detail, Fit), each passed or failed by reviewers who did not build the work | 7 of 7 | Heat Ray's design-review rubric, every finding tied to a named screenshot and a quoted note; a gate with no evidence fails |

Taste is the one judged dimension, and it is kept honest the same way the others are: a fixed written rubric, evidence for every finding, reviewers who did not build it, and a gate that fails without evidence rather than passing.

## The ecosystem dimension: what nature measures

There is no benchmark for an ecosystem of products, so this one is taken from the properties ecologists use to tell a healthy ecosystem from a collection of species. Each is countable.

| Property | In nature | Here | Limit |
|---|---|---|---|
| **Niche separation** | two species on one niche means one dies out | jobs claimed by more than one product, from the product map against each product's places and routes | 0 |
| **Cycling** | nutrients are used again, not re-made | facts a person types more than once across products (their name, a contact, a file, a goal) | 0 |
| **Keystones** | a few species hold the whole web together | products that use the shared account, workspace, wallet, Drive, memory and agent connection instead of their own | all |
| **Connectance** | how much of the possible web is actually linked | cross-product journeys that work in one step (open a record from another product, hand off work, follow a link), out of the journeys the product map says should exist | all |
| **Resilience** | the web survives losing one member | core jobs in other products that still work while one product is down | all |
| **Identity of each species** | one family, unmistakably different members | a blind test: a reviewer shown a cropped screen names the product; and names it as part of Admetos | 1 and 1 |

Connectance is where the power law comes from. Value from separate products grows with the number of products; value from connected products grows with the number of working connections between them, which for ten products is up to ninety ordered pairs. This is the measure no single-product company can win on.

## Specialized tests

Each product writes its job cards: its three to seven core jobs, each with a start, the decisions the person has to make, and the end state, so the effort limit is written down before anything is measured. Examples: Operate "capture a task and hand it to an agent", Podium "ask an agent a question in a call and get an answer", Drive "share a folder with someone outside the workspace", Scalar "find the right person at a company and start a conversation". The general dimensions run over these jobs; a product may add measures particular to it (a call's time to first agent word, a search's time to the right result), each with its limit.

## Testing the benchmark

A benchmark that does not move when the product gets worse is decoration. Three checks keep this one honest:

1. **Mutation.** The harness carries a set of deliberate regressions (an extra navigation item, an extra click in a job, a 300 ms delay, a duplicated page, a dot, an untranslated internal term, a destructive act without undo). Each must lower the score on the dimension it belongs to, and nowhere else by more than noise. A mutation the benchmark misses is a bug in the benchmark, fixed before anything else.
2. **Held-out jobs.** Some job cards are kept out of the loop while products are improved and run only at release. A product that improves on the jobs it was tuned on and not on the held-out ones is being fitted to the test.
3. **Reality.** Once people use the products, the score is checked against what it is meant to predict: time to first value, jobs finished without help, people still using it after a month. This is owed to reality, not asserted; until it is measured the report says so.

Limits only tighten. A limit is changed when we find the true floor is lower, never because a product cannot reach it.

## The loop

The order matters, because speeding up a loop on an unsound structure only spreads the damage faster.

1. **Subtract.** First remove what should not be there: the consolidation plan from the sprawl audit (duplicate jobs folded into their owner, navigation cut to each product's places). Most of the first gains in Effort, Calm and Niche separation come from deletion.
2. **Baseline.** Run the benchmark on every product and the ecosystem; publish the scores and the per-measure findings.
3. **Close the loop in parallel.** Every product improves at once. Every finding names its screen or job, its measure and its limit, so it is directly actionable. A change merges only when no dimension in its product falls and the product score rises or holds; the ecosystem score is computed on every merge.
4. **Shorten the cycle.** The time from a finding to its merged fix is measured too, and driven down: the harness runs in CI on every pull request, and agents take findings straight from the report.
5. **Automate.** Once a measure is stable it runs unattended, and agents work the findings with the person reviewing taste and direction.

## Where the harness comes from

Repurposed, not rewritten: Heat Ray's product eval (`scripts/evals/` in overkill-team: capture at both widths and themes, the backstop detectors, scripted jobs counting clicks), its design-review rubric for Taste, the Admetos conformance kit and MCP gateway for Agent reach, the app manifests for declared effects and Forgiveness, and the product map for Niche separation and Connectance. It becomes one package in this repository that any product's CI can run against its preview.
