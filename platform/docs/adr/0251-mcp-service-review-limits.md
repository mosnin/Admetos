# 0251 Review a deployment with more than twelve private services

31 December 2026. Extends [service composition](0214-mcp-service-composition.md), [owner targets](0216-mcp-owner-targets.md) and the [workspace rehearsal](0211-mcp-workspace-rehearsal.md).

A private service release and a person's permission list answer different questions. The controller must account for every service in the proposed deployment. The user can choose a few operations or decline all of them. Tying both limits to twelve apps made a fourteenth independent service require another deployment review over a different base.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1874 | Give the private deployment review its own ceiling of 64 services. | Each service needs at least one reviewed tool. The existing 64-tool ceiling already bounds the count. |
| D1875 | Preserve the application, row and byte ceilings on an individual read list. | A larger release must never enlarge what a client can ask a user to approve in one step. |
| D1876 | Require v1 pins for 1–12 services and v2 pins for 13–64. | Each size has a single representation. Old verifiers refuse expanded sets. |
| D1877 | Preserve the original single-list API and the v1 proposal encoding. | Existing callers retain their response type, checks and review IDs. New controllers can use the deployment API for both versions. |
| D1878 | Reproduce every independent proposal against the same complete base. | Incrementally changing the base would invalidate another owner's evidence. |
| D1879 | Retain one canonical encoding of each deployment row, then digest at most one large projection at a time. | Reusing encoded rows bounds live intermediates. The total bytes processed still grow with the base and number of proposals. |
| D1880 | Check app IDs, publisher classes, hosts, service routes, definitions and tickets across the full set before emitting results. | Partitioning must never hide a conflict between two owners. |
| D1881 | Sort by app ID and split only between products. | The result is stable under changes to file order. A person's view of a product stays together. |
| D1882 | Bind every list, release ID, binding, member proposal and registry digest into one proposal ID. | Even a manifest change that preserves routing and tool definitions requires another review. |
| D1883 | Treat every emitted list as material for a human review. | Each operation still needs a current installation, workspace policy, client grant, exact input, subject permission and local authorization. |
| D1884 | Version the owner target envelope by the total number of additions. Version the pin set at each stage by that stage's service count. | Managed record services still precede the owner stage. Their own release procedure stays bounded at twelve. |
| D1885 | Preserve resource isolation and all byte budgets, including the combined input limit. | A target with large inventories or URLs can reach a size budget before reaching the count ceiling. |
| D1886 | Permit up to 64 preverified local Worker modules under a shared 192 MiB test budget. | This keeps the previous worst-case size of the copied module bytes. Production quotas require separate evidence. |
| D1887 | Exercise the original and expanded workspace fixtures through two gateway instances with independent state. | The test covers both listing strategies while holding policy and caller identities fixed. |
| D1888 | In expanded tests, require every member credential to hide a private service from another selection. | Checking the product count alone would miss a cross-credential disclosure. |
| D1889 | Check the actual spent-ticket ledger for each service, including separately owned disposable stores. | A successful RPC alone cannot show whether the store charged once or a lost reply can be replayed. |
| D1890 | Rehearse withdrawal during a call, after preparation and across replicas. | An issued ticket may be lost. A previous listing cannot restore local authorization. |
| D1891 | Keep the rollout conditional on the verified base and the entire reviewed artifact set. | Older controllers need a separately reviewed compatible target. Rollback preserves all access revisions and spend ledgers. |

## Bounds

For `n` distinct private apps with at most 64 tools altogether, let `a = 12` be the per-list app bound. Every covering family needs at least `ceil(n / a)` lists. In ascending app order, assign application number `i`, starting at zero, to list `floor(i / a)`. Distinct consecutive groups contain at most `a` apps, and every group's row count is bounded by the total number of tools. The construction reaches the lower bound whenever the serialized lists pass their byte checks. An invalid serialization blocks the proposal. There is no fallback to another permission model.

The registry projection rule follows from stable insertion. Deleting all new products recovers the original sequence. Deleting all additions except one recovers the individually staged position for that product, even when existing rows were unsorted. The verifier computes the base, full candidate and each singleton digest over these sequences. The number of singleton projections is linear in the number of additions. Digesting a large shared base repeatedly is an offline review cost. Gateway requests do none of this work.

The result concerns complete review coverage. It establishes no minimum number of user grants, maximum production throughput or guarantee that a later record lookup will succeed. See the [controller workflow](../specs/mcp-service-composition.md#choose-the-service-pin-version), [target versions](../runbooks/mcp-owner-targets.md#size-a-private-release) and [checks](../testing/mcp-evidence.md#expanded-private-service-review).
