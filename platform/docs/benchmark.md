# The Admetos benchmark

Set 2026-12-14. One general benchmark for every product and for the ecosystem as a whole, plus a specialized test for each product. It grades the products; it does not decide what they are. The owner's direction is in [goal.md](goal.md), under "Rules for this goal".

## Why our own

Existing benchmarks measure a product against the products around it, so the best they can say is "near the middle". This one never compares Admetos with another company. Every number is measured against a limit that does not depend on what anyone else has built:

- **The limit of the job.** The fewest decisions a person must make to get something done is a property of the job, not of any product. Anything past that is cost the product added.
- **The limit of the person.** How fast people perceive and how a screen's controls serve what they came to do.
- **Zero.** Defects, leaks, duplicated jobs, re-typed facts and dead ends have a limit of none.

A product at the limit cannot be beaten on that measure, only matched. That is what "far outside the distribution" means here: not 10% better than the field, but at the floor the field never looks for.

## Three rules that keep it honest

1. **The graded team never writes its own denominator.** Job cards are written by the platform team, not the product's, versioned and hashed. Counts that could be inflated or shrunk (decisions, destructive acts, faults, journeys) are derived by the harness from fixtures, state diffs, manifests and emitted events, never typed in.
2. **The product is measured as a stranger meets it.** Jobs are run by a computer-use agent that is given only the job sentence and the screen: no selectors, no hints. Anything hidden costs what it costs a person, in wrong turns and scrolls. The model and its version are pinned, results are reported per model, and when the pinned model changes every product is re-baselined before any comparison.
3. **A change is a change only outside the noise.** Every job card runs five times per persona on fixed hardware and a fixed network profile (a throttled mid-tier phone on 4G); deterministic checks run once. A measure has fallen only when it lands outside the 95% bootstrap interval of the baseline runs and does so again on a re-run. With about forty measures, a single unconfirmed fall would block a harmless change more often than not; the confirming re-run brings that under one in thirty. "Holds" means within the interval.

## Job cards

Each product has a job card for every job the product map assigns it, kept in one registry (`jobs.json`) in which each job has exactly one owning product. A card holds:

- the job in one sentence, as a person would say it;
- at least three persona fixtures (different people, different data);
- a machine-checkable end-state assertion.

**A content field** is one whose value is the person's own words or data (a title, a message, a file), typed or pasted once. **A decision** is a free variable of the end state: a field whose value differs across the personas and cannot be computed from data that existed before the job started. The harness derives the decision count from the fixtures. A default that is right for one persona and wrong for another fails that persona's assertion, so defaults are rewarded only when they are right.

Every product has one card for its **first run**: from sign-up on a fresh account to the first completed core job.

About 30% of cards are **held out**: their sentences and fixtures are kept from product teams (their existence is not), they are run for the fitting check at release, and they are rotated each release.

## How a score is computed

- A **cost measure** (interactions, time) scores the limit divided by what was measured. A **coverage measure** scores the clean or covered share. Every ratio is clipped at 1.
- A **defect measure** scores 1 when there are no defects, and otherwise (clean units + 0.5) / (units + 1). The units are the screen states the core jobs visit, a set fixed by the job cards, so adding trivial screens cannot dilute a defect. The 0.5 is Laplace smoothing, so one console error does not zero a product.
- A **dimension** score is the geometric mean of its measures. A **product score** is the geometric mean of its dimension scores, with equal weights. Weights change only by a written decision in this file, never to raise a score.
- The geometric mean is deliberate: a brilliant engine cannot make up for broken brakes. Because a mean of ten still forgives one weak dimension, the report always gives **the score and the weakest dimension**, and a release is gated on the weakest dimension: it may not fall outside the noise band. No fixed floor is set, because none can be derived; the floor is wherever the product already is.
- The **ecosystem score** is the square root of (the geometric mean of the product scores × the ecosystem dimension), so connection weighs as much as every product put together.

**Gates.** Some failures are not a low score but a stop. The product is reported as BLOCKED, not as zero, until they are gone:

- invented data on any screen;
- success shown for something the server refused, and never corrected (a control that shows itself on and visibly rolls back when refused is honest);
- a core job that cannot finish: no run, by the stranger agent or the scripted path, reaches its end state (partial failure is scored in Effort and Reliability);
- data from another workspace reachable by a cross-tenant probe;
- an outbound request to a host the manifest does not declare;
- a request that succeeds without the permission it needs;
- money spent that nobody authorized.

## The general benchmark

| # | Dimension | Measured | Limit | How |
|---|---|---|---|---|
| 1 | **Effort** | interactions to finish each job: every pointer activation, key command, field focus and scroll, wrong turns included | (decisions + content fields) per job | the stranger agent runs each card, five times per persona; the team's scripted runs stay as regression checks and are not scored |
| 2 | **Speed** | response to input (INP) and time until the next control the job needs is interactive with no layout shift after it | 100 ms and 1 s, the thresholds at which people stop feeling direct manipulation and then lose flow; skeletons and optimistic UI do not count as a response | browser traces during the job runs, on the fixed profile |
| 3 | **Calm** | on each screen state, the controls used by any job in the registry (held-out included) over the controls visible, with findings naming only the visible controls no job uses, never the needed set; words that are content or the name of a needed control over all words | 1 | the DOM at each screen state the jobs visit |
| 4 | **Truth** | screen states with an internal term in copy (one platform-owned word list), a console error, or a state that claims what is not so | 0 defects | the eval's detectors and the copy lint |
| 5 | **Craft** | screen states with a design-system break (raw colour, off-scale radius or type, a non-squircle corner, a dot, a wrapped label, layout shift) or that overflow or clip at 375 and 1440 in light and dark | 0 defects | the eval's backstop, both themes, both widths |
| 6 | **Access** | screen states with WCAG 2.2 AA violations; jobs that cannot be finished by keyboard alone | 0 defects | axe on every state; each card also run keyboard-only |
| 7 | **Forgiveness** | acts that lose state not restorable from the interface, out of every act the manifest declares destructive plus every destructive control a crawl of the product finds | every reversible act has undo; confirmation or a delayed send is accepted only for acts irreversible in the world (a sent message, a payment), and its clicks count in Effort | run every act and diff the state |
| 8 | **Agent reach** | jobs an agent finishes from the natural-language sentence alone, through the one Admetos connection and within its permissions; tool calls taken; tools in the catalog that no job needs; job-shaped tools (one call satisfies the end-state assertion while fewer of the job's decisions are passed to it as arguments than the job has, so the tool makes decisions the agent should) | all jobs; tool calls equal to the state-changing writes in the end-state diff; no unneeded tools; no job-shaped tools | the agent runs every card that is not held out on every pull request, and the held-out cards at release |
| 9 | **Reliability** | jobs that end correct, or end honestly degraded (checked by Truth), under every fault | all | the fault matrix: every external dependency in the manifest × {down, +3 s, duplicate delivery, 5xx} |
| 10 | **Security** | known-vulnerable dependencies in production builds; secrets or tokens readable by the client; sessions or tokens without expiry; sign-in, key and admin routes without rate limits (cross-tenant reads, undeclared hosts and permission-less requests are gates, above) | 0 defects | dependency audit against an advisory snapshot pinned with the baseline, bundle scan, token inspection and probes during the job runs; advisories published after the snapshot go to a daily report that raises work orders but never blocks a merge |
| 11 | **Portability** | record kinds that export to an open format and re-import to an identical end state | all | a round-trip test per record kind |
| 12 | **Taste** | the seven gates (Job, Ecosystem, Structure, System, Components, Detail, Fit) | 7 of 7 | two independent reviewers per gate who did not build the work, using Heat Ray's design-review rubric; every finding tied to a named screenshot and a quoted note; a gate fails if either reviewer fails it with evidence |

How Effort counts, in the runner: a double-click is one pointer activation; a field the page focuses within a second of the person's last press or key is the page's answer, not another focus; typing over text the page already selected needs no select-all; and a tab or radio that is already the chosen one is not clicked. Before the measured passes, each start page is visited once, unmeasured, so a cold build cannot fail a job.

Taste is the one judged dimension. Its reliability is measured too: Cohen's kappa between the reviewers is reported per gate each release, and a gate below 0.6 (the conventional boundary of substantial agreement, a convention rather than a derived limit) is ambiguous and is rewritten before its score counts.

**Reported, not scored:** cost per completed job in micro-dollars, as a trend; no limit for it can be derived. **Subtraction** is tracked per product: navigation items, routes and agent tools over time. A merge that adds one removes one, or argues the exception in writing.

## The ecosystem dimension: what nature measures

There is no benchmark for an ecosystem of products, so this one is taken from the properties ecologists use to tell a healthy ecosystem from a collection of species. Each is counted from what the products already declare.

| Property | In nature | Here | Limit |
|---|---|---|---|
| **Niche separation** | two species on one niche means one dies out | routes or agent tools outside a job's owner that produce the same end-state assertion; any second writer of a record kind without a `same_as` link | 0 |
| **Cycling** | nutrients are used again, not re-made | on a fixed cross-product journey with a fixed set of facts, fields typed whose value already exists in the Graph | 0 |
| **Keystones** | a few species hold the whole web together | for each product, the shared services (account, workspace, wallet, Drive, memory, agent connection, events) the product map says apply to it, that it uses instead of its own | all that apply |
| **Connectance** | how much of the possible web is linked | every cross-product link type declared in manifests and emitted events (`from`, `about`, `part_of`, `same_as`), plus every record kind a product references whose owner, by the product map, is another product, declared or not: the share that open the linked record in one step | all |
| **Seamlessness** | one body, one skin | re-authentication prompts when moving between products | 0 |
| **Resilience** | the web survives losing one member | core jobs in other products that still finish, or degrade honestly, while one product is down | all |
| **Identity** | one family, unmistakably different members | crops with names and logos removed, mixed with decoys from products outside Admetos, exactly 30 per product: accuracy at naming the product, and at telling Admetos from not; each scored as the lower bound of its 95% Wilson interval divided by the bound a perfect 30 of 30 gives | 1 and 1 |

Connectance is where the power law should come from: value from separate products grows with the number of products, value from connected products with the connections between them. That is a hypothesis owed to reality, not a measured fact, and it is checked as below.

## Every finding is a work order

Each finding carries: the job and step (or screen state), a screenshot, the measure, its limit, the measured value, and **the marginal gain**: how much the product score rises if it is fixed. The report is sorted by marginal gain, so agents and people take the finding worth most first. A score alone tells nobody what to do; a sorted list of work orders does.

## Testing the benchmark

A benchmark that does not move when the product gets worse is decoration.

1. **Mutation.** The harness carries deliberate regressions: an extra navigation item, a job's control moved two menus deep, a 300 ms delay, a duplicated page, a dot, an internal term in copy, a destructive act without undo, a job-shaped agent tool, an undeclared outbound host. Each must lower the score on the dimension it belongs to, outside the noise band, and nowhere else. A mutation the benchmark misses is a bug in the benchmark, fixed before anything else.
2. **Held-out jobs.** Fitting to the test is defined as the gap between the tuned and held-out scores exceeding the noise band. When it appears, the tuned work is reviewed before it ships.
3. **Reality.** Once people use the products, the score must predict three things: time to first value, jobs finished without help, and people still active after 30 days. The benchmark is falsified if a product's score rises across a release while those fall, each change outside its noise band. Until there is use to measure, every report says so.

Limits only tighten. A limit changes when we find the true floor is lower, never because a product cannot reach it.

## The loop

The order matters, because speeding up a loop on an unsound structure only spreads the damage faster.

1. **Subtract.** First remove what should not be there: the consolidation from the sprawl audit (duplicate jobs folded into their owner, navigation cut to each product's places). Most of the first gains in Effort, Calm and Niche separation come from deletion.
2. **Baseline.** Run the benchmark on every product and the ecosystem; publish the scores, the weakest dimensions and the work orders.
3. **Close the loop in parallel.** Every product improves at once. A change merges only when no dimension in its product falls outside the noise band and the score rises or holds; the ecosystem score is computed on every merge.
4. **Shorten the cycle.** The time from a finding to its merged fix is measured and driven down: the harness runs in CI on every pull request, and agents take work orders straight from the report in order of marginal gain.
5. **Automate.** Once a measure is stable it runs unattended. Agents work the orders; people review taste and direction.

## Where the harness comes from

Repurposed, not rewritten: Heat Ray's product eval (`scripts/evals/` in overkill-team: capture at both widths and themes, the backstop detectors, the scripted jobs that become regression checks), its design-review rubric for Taste, the Admetos conformance kit and MCP gateway for Agent reach and Security, the app manifests for dependencies, hosts and link types, emitted events for Connectance, and the product map for the job registry. It becomes one package in this repository that any product's CI can run against its preview.
