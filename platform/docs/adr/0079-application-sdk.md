# 0079 Application SDK, ordered records and stable placement

**Proposed on 26 December 2026.** Design [v1.0](../sdk/v1/README.md). Implementation preview 0.9.0. The platform and product owners still need to approve release and operational commitments.

## Context

A team building an installed product must assemble an app manifest, an Accounts integration, a gateway tool set, workspace checks, product authorization, recovery after an uncertain call and event delivery. A person and an agent can target the same record. Growth can put many records into one workspace. Changing the grouping of requests cannot move the evidence of a prior write out of reach.

Preserve ADRs 0002, 0004 and 0010 for tenancy, registration and installation, 0019 and 0020 for actors and rights, 0024 and 0060 for delivery, 0025–0026 and 0040 for policy and untrusted input, 0030 for names, 0032 for compensation and 0062 for limits. [Research](../sdk/v1/research.md) relates each choice to the code and external standards.

## Decision

1. **Extend the three existing packages.** A product describes tools, effects, target and input once. Emit the manifest, MCP discovery and types from that contract. Expose new surfaces through explicit SDK subpaths. Ship a generator and offline conformance in the existing test package. Exercise a packed consumer in CI.
2. **Keep existing authorities.** Accounts grants, the gateway enforces platform policy, and the product checks its own current permissions at the writer. Human, agent and machine identities remain distinct. A host can narrow one agent's tools and review its exact action. It cannot satisfy a platform approval. A policy receipt, observation, layout, key or route stamp confers no permission.
3. **Order one product record at a time.** For a given workspace and full URN, choose one physical transaction owner. The stable 24-bit home is a routing coordinate. Retain exact keys. Hold an expected version and operation key, enforce the current installation lifetime and commit the new version, operation receipt and queued event atomically. Only a fresh, authorized read may recover a lost reply. Absence leaves the outcome unresolved.
4. **Carry the caller's intent through interruption.** Reserve the operation and expected receipt at a durable caller before sending. Preserve the validated key in held gateway calls. Restrict automatic retry to safe reads and delivery protocols with their own identity. Use explicit reconciliation for uncertain external effects.
5. **Separate membership from ownership.** Start with a single owner and local enrollment. At larger scales, support a partitioned private directory and time-bounded installation copies. Document the withdrawal gap. Require current installation and product policy again at commit. A system needing immediate revocation must put the relevant authority in the transaction or fence work.
6. **Change the load cut independently.** Prefix groups can split, merge and be reviewed offline. For multiple resources require an ordered cover of one trusted snapshot, separate ceilings and a joint refinement. Keep an ordered control journal. Project active charges onto a proposed cut before local adoption. A change in groups neither transfers a physical writer nor changes the operation scope. Use explicit, fenced migrations for physical movement.
7. **Retire physical writers explicitly.** The [local SQLite procedure](../sdk/v1/owners.md) checks the exact binding on every transaction. It moves only a closed set of supported rows and commits the child copies and permanent parent decision together. Remote storage requires its own ownership protocol.
8. **Require executable compatibility evidence.** Preserve the versioned wire structures, placement vectors, receipt examples, schema checks, declaration inventory, negative controls, load runs and the bounded transition model with the release. [Compatibility and history](../sdk/v1/versions.md) records the version policy and migration obligations.
9. **Make receipt retirement explicit.** Allow a nonce and predecessor binding under a reserved operation-key prefix. Retain ordinary keys by default. Every writer must reject reuse of a prepared key at another installation, grant or position even if its detailed evidence has been removed. A lost result can remain unknown forever.
10. **Cover local delivery before committing work.** On an exclusive actor, confirm a durable recovery alarm before a producer can write. Serialize only the timer adjustments and their local checks. Preserve a wake across overlapping work, bound each maintenance pass and disarm an idle owner. Keep private recovery for host retry exhaustion. Other deployments need an independent durable scheduler.
11. **Review application changes independently of policy approval.** Save the complete unfiltered [build declaration](../sdk/v1/versions.md) in private release storage. Compare both deployment directions, reuse the platform's policy rules and require review on any drift. Keep ADR 0026 as the owner of installation pin decisions. Unchanged declarations cannot establish unchanged behavior.
12. **Check the whole replacement interval.** Use one fixed [fleet budget](../sdk/v1/fleet.md) and count the greatest permitted contribution of each gate to each prefix. Include both generations when they can coexist. Two exclusive stages need an observed barrier and a supervisor that prevents duplicate positions. Keep the runtime counter local.

## Alternatives considered

- A new identity, authorization system or agent runtime would duplicate an existing authority and create different paths for first- and third-party products.
- One owner per workspace makes a very large organization one ordered stream. One owner per caller sends a shared record to different writers. Modulo changes relabel unrelated groups. A fixed home with exact keys retains the desired locality.
- A simple expiry time allows an old identifier to be reused for a later version. Permanent operation rows remain the default. Prepared positions trade storage work and finite evidence for bounded retirement under a stronger migration rule.
- Blind resubmission after a timeout can repeat an effect. A request id or a successful policy decision alone cannot establish what a product wrote.
- Duplicating every roster at every writer multiplies state and withdrawal work. Private lookups introduce latency and a bounded observation gap. Keep both options explicit.
- Automatic splitting on instantaneous demand can oscillate and cannot rescue a single hot ordered record. The current planner offers advice against a closed window with stated limits.

## Consequences and tests

The [protocol](../sdk/v1/protocol.md) is a profile of existing protocols with narrowly scoped new data shapes. An unmodified product can continue using the existing SDK helpers. A product that adopts the record path gains testable behavior under retry, reply loss and local rollback, and takes responsibility for storage, recovery, current grants, retention and event operations. There is no general transaction across products.

[Verification](../sdk/v1/verification.md) records the billion-profile census, counterexamples, active admission enumeration, contention trials, independent vectors, in-process installation and Workers restart. The distribution of addresses alone cannot predict concurrent demand, cost or availability. [Operations](../sdk/v1/operations.md) defines the evidence needed to grow. Reopen this decision if a production workload requires cross-owner ordering, stronger revocation, a different placement algorithm, another language binding or additional authority for delegated actions.
