# 0160 Check signed, revocable evidence for one target release

Branch decision, 28 December 2026. Builds on [reproducing product proposals](0136-mcp-proposal-check.md) and [measured targets](0159-mcp-target-materials.md). See the [reviewer procedure](../runbooks/mcp-release-evidence.md) and [model tests](../testing/mcp-evidence.md#signed-release-evidence).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D489 | Keep evidence verification offline and separate from serving requests. | Review work can be expensive. It adds no credential, network call or verification step to a product read. The release controller must enforce the check and run emergency containment independently. |
| D490 | Bind the measured target ID, tier, build ID, sorted active product releases, role assignment, clocks and public keys in one pinned plan. | A result for staging, a different dependency build, an earlier policy or an alternative route set cannot be replayed under the approved plan. Even a small change requires fresh review. |
| D491 | Require platform, security and every enabled product. Define independent key sets and quorums for each. | A global majority can omit an entire product. A release with unreachable owners can remain blocked. A new target must explicitly suspend any product taken out of scope. |
| D492 | Separate the journal custodian from all reviewers. Disallow repeated key coordinates and repeated aliases. | The journal keeper can establish order and receipt. That role cannot supply an assessment. A key alone cannot establish an individual's identity or organizational independence. |
| D493 | Use standard compact JWS with Ed25519, fixed purpose headers and locally pinned public keys. | Verifiers work offline and accept no algorithm negotiation, embedded keys or remote key selection. Signers need compatible trusted key storage. The CLI never requests a private key. |
| D494 | Bind each update to the plan and previous global head. Apply one distinct update per reviewer in a checkpoint. | The order is unambiguous. Concurrent attempts to extend different histories require reconciliation and fresh signatures. |
| D495 | Treat identical copies within a checkpoint as one observation. Refuse reuse of the same review receipt digest in any other observation. | Duplicate copies cannot count toward quorum or refresh support. Each decision needs a distinct, retained receipt. Independent reviewers may refer to the same underlying build. |
| D496 | A withdrawal retracts the signer's own support. A hold vetoes the group until that same reviewer explicitly supports a resolution with a new record. | Additional positive votes and elapsed time cannot silently erase an objection. A lost or compromised key requires an independently authorized new plan. |
| D497 | Require a complete, bounded, ordered history ending at the separately authenticated current head. Optionally require an earlier trusted checkpoint on the same branch. | Omitting a withdrawal, dropping a prefix or substituting another fork fails verification against the required pins. The controller must maintain the latest head and prevent rollback. |
| D498 | Use the system clock on verification. Give support a bounded age and each checkpoint a separate silence limit. | Renewing the checkpoint cannot renew evidence. Future entries and a clock reversal during verification fail closed. Independent clock assurance and timely intake remain necessary. |
| D499 | Report the exact earliest loss of the combined quorum assuming no new event or policy change. | Expiry of surplus support may be harmless. Assuming every positive lasts until the newest vote expires can instead include an unauthorized interval. |
| D500 | Suppress private identifiers and signatures from the decision summary. Keep counts per obligation with a distinct invalid result. | Operators can tell which group needs review without collecting supporting documents in a public CI log. The group list and hashes are still controlled metadata. |
| D501 | Require the platform operator to compare release pins again when applying a change. | An offline check observes one moment and cannot prevent later withdrawal, key compromise or a concurrent rollout. No result represents approval, live verification, deployment or user consent. |

## Decision and time model

Let `G` be platform, security and one group per active product. Each group's disjoint roster has quorum `q_g`. For each reviewer use the latest valid update on the authenticated branch. An omitted signer has no vote. The verifier rejects a withdrawal without prior support, two different updates by one signer in a checkpoint, repeated record digests and events outside the covered time interval. Checkpoints are totally ordered even when timestamps tie.

At time `t` a group is covered if it has no open hold and at least `q_g` reviewers whose latest verdict is support with `at + maxAgeSeconds > t`. Support validity uses a half-open interval. The release needs all groups and a checkpoint with `checkpointAt + maxSilenceSeconds > t`. One negative vote therefore blocks any number of supporting votes in another product.

**Exact horizon.** Within a covered group sort valid expiry times from largest to smallest. Let `h_g` be element `q_g`, using one-based indexing. At any instant before `h_g` at least the first `q_g` intervals remain live. At `h_g` at most `q_g − 1` remain, even when several intervals end together. All groups are required, so the first possible loss in an unchanged record is exactly

```text
min(checkpointAt + maxSilenceSeconds, min(h_g for g in G))
```

One earlier withdrawal may reduce that horizon without losing the quorum. Every new head invalidates a cached conclusion. The time bound is conditional on no new events, valid upstream evidence and a trustworthy clock. It is never a lease on a running product.

**Trusted inputs.** The gate can verify signatures, ordering, timing and association with a plan. It cannot tell whether two keys belong to different people, whether a test was actually run, whether a custodian withheld an update, or whether a digest identifies adequate evidence. Keep reviewer identity and source verification, authenticated head storage, independent monitoring of overdue observations, incident response and deployment enforcement outside the journal. Treat the absence of the current trusted records as a stop.

**Cost.** For `S` signers, `E` unique observations and `C` checkpoints, replay verifies `C + E` signatures, imports each used key once and evaluates the final votes in `O(S)` work with groups capped at 16. Batch sorting costs `O(b log b)` per checkpoint for `b` selected observations with bounded strings. History storage is linear. At most eight distinct observations are verified together. Appending replays the existing history, which favors bounded release windows over long-lived, high-rate telemetry. Keep histories per plan and rotate through explicit review.
