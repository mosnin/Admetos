# 0148 Size an independent trial before a release decision

Branch decision, 27 December 2026. Extends [the gateway health reader](0103-mcp-telemetry.md). See [the operator procedure](../runbooks/mcp-health.md#plan-a-fixed-trial), [the implementation](../../integrations/mcp/health/sample.mjs) and [the independent checks](../testing/mcp-evidence.md#fixed-sample-verification).

A release with no observed server failures in 512 requests can still have a true failure probability of one per thousand. At that rate the probability of zero observed failures is about 60%. A gate comparing the empirical fraction with a rate threshold answers only a question about the export. A predeclared trial can answer a second question about evidence for a lower rate under explicit assumptions.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D369 | Keep version 1 budgets descriptive. Require a separate version 2 budget for fixed-size trials with an explicit population, risk limit and maximum count per selected rate. | An ordinary operational stream can be bursty, correlated and censored. A fixed trial is useful only where the owner can independently justify its design. |
| D370 | Use a one-sided binomial test at the declared boundary. Require a positive threshold strictly below one million ppm. Keep a separate observed-zero rule for events or rates with a zero ceiling. | No finite count proves a zero underlying error probability. The calculation uses discrete outcomes even for rare events. It controls false acceptance under the stated model, with no guaranteed power at lower rates. |
| D371 | Use one operation and one denominator per trial. Split the risk limit equally among the selected rates. Choose one common count at least as large as every certified minimum and the operator's floor. | The union bound applies even when a request contributes to several metrics. It can require more traffic. Do not mix a conditional page population with all requests or pool independent release decisions. |
| D372 | Factor the binomial tail into one exact integer polynomial and one bounded power. Round both ways at each multiplication. Resolve short overlapping intervals by exact powers and reject other unresolved plans. | Work grows with the failure allowance and the logarithm of the trial count. No floating-point underflow or approximate quantile can turn an insufficient sample into a pass. Unsupported cases require review. |
| D373 | Search between a known failure and a known success. Limit allowed bad outcomes to 64 per rate, total planned observations to one million and the selected family risk to 1 through 100,000 ppm. | The desktop and CLI have a small input and arithmetic budget. An infeasible plan cannot be made feasible by truncating the count. Transport limits and other records can reduce actual capacity. |
| D374 | Require the planned denominator exactly, each maximum bad count, every empirical rule, all event limits and a complete parse. | Taking additional observations until the test passes changes its error probability. Counts cannot establish independence, chronology, integrity, collection coverage or the absence of earlier trials. Verify those separately. |
| D375 | Bind the file-based plan and report to SHA-256 over the exact target bytes. Use shared validation, a CLI digest comparison and a single in-memory selection for the offline page. | A formatted copy can change the digest. Require a controlled record to establish prior approval. A digest obtained from the log or the same unreviewed bundle cannot establish when the choices were made. |
| D376 | Check the integer implementation against direct sums and independent rational arithmetic, including both neighbors of the cutoff, exact ties and the record limit. | An independent formulation can detect the wrong tail or an off-by-one comparison. A finite test grid cannot prove that the assumed data-generating process holds in a deployment. |

## Trial model

For each selected rate, suppose the observations are independent Bernoulli trials with a common bad-outcome probability `p`. Fix the population, sample size `n`, threshold `p₀` and allowed count `k` before looking at any data. A metric passes the extra check when its count `X` is at most `k`. For `p ≥ p₀` the largest probability of passing occurs at `p₀`. To see this, use the same independent uniform draw per trial and mark it bad when it falls below `p`. Increasing `p` can only increase the count. Adding an observation can likewise only increase the count. This proves the monotonicity used in the binary search.

Let `M = 1,000,000`, `P = M p₀`, `Q = M − P`, `R` the risk in ppm and `m` the number of selected rates. For `n > k` the required inequality is

```text
Pr[X ≤ k at p₀] = (Q/M)^(n−k) / M^k × Σ(i=0..k) C(n,i) P^i Q^(k−i)
                 ≤ R / (M × m)
```

The integer recurrence multiplies the previous term by `(n−i+1) P` and divides exactly by `i` to obtain `C(n,i) P^i`. Multiplying the accumulated sum by `Q` and adding that term gives the next polynomial. After moving the positive denominators to opposite sides, the only fractional power needed is `(Q/M)^(n−k)`. Enclose the base by floor and ceiling on a binary grid. Every factor is nonnegative, so multiplying the lower endpoints with downward rounding and the upper endpoints with upward rounding preserves containment. Squaring uses the same argument. The scale includes the bit length of the left integer coefficient plus 128 guard bits. Acceptance requires the **upper** product to meet the inequality. Rejection during search requires the **lower** product to exceed it. If the bounds overlap, direct integer comparison through 4,096 trials decides equality exactly. At larger sizes the planner can return no plan.

The combined count is the largest minimum, including the operator's floor. For any selected rates whose true probabilities meet or exceed their ceilings, the probability that at least one incorrectly passes is at most the sum of their risk allocations, at most `R/M`. Passing every additional empirical check cannot increase that probability. No independence **between** metrics is needed. This argument gives no bound on a series of separately chosen trials, post-hoc metrics, changing traffic mixtures, client retries sharing an outage, incomplete observations or selection after the results are known. It makes no latency, security or causal claim.
