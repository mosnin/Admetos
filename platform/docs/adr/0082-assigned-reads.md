# 0082 One transaction for native and MCP reads

**Proposed 31 December 2026 · SDK architecture 1.27 · Rust 0.1.0-preview.2**

[Previous decision](0081-native-application-sdk.md) · [Architecture](../sdk/rust/architecture-1.27.md) · [Rollout](../sdk/rust/migration-1.27.md)

## Context

An application team wants to read a job from a Rust worker and expose the same operation to a person or a Govern agent. An in-process caller should not need a loopback server. The product must retain the same live authorization, record selection and response rules on both paths.

A separate problem arises under load. One slow owner can occupy multiple request slots. Changing a cell boundary moves a routing label. It does nothing to shorten the lock on that job. A host that constrains requests by placement alone can also couple unrelated records.

## Decision

Use one reviewed declaration, one service binding per stable verifier view and one owner transaction implementation. Add a typed unkeyed read to the existing native status service. Preserve the external contract, existing MCP profiles and installed TypeScript and Python paths. The backend can bind the verifier and profile once and reuse the resulting [service](../../rust/sdk/src/status/service.rs) across workers.

The trusted host chooses the full address independently of user and model input. Each request still needs its own authenticated credential. The owner serializes installation, grant, enrollment, current policy, attempt checks, read and finalization. Return only the reviewed projection after a confirmed finish and a valid closing clock. Keep the private attempt key on the existing MCP path when required.

Keep process, workspace and cell ceilings. Allow an additional, explicit per-record ceiling on one shared process gate. Count the exact pair of workspace and URN. Check and refund under one lock. An overlap between layouts preserves the charge. Only active records occupy the extra index. Keep this option disabled by default.

## Alternatives considered

| Choice | Benefit | Reason for the decision |
|---|---|---|
| Always call the product through MCP | One established external entry point | Adds transport and JSON for local Rust workers. Retain it for existing clients and keyed reads. |
| Implement a second Rust handler in each product | Flexible product-specific return values | Makes policy, absence and rollback behavior easy to change independently. Share the transaction and let the product implement the store. |
| Let a host supply an authenticated user ID | Simple call sites | Cannot prove the credential, its issuer, membership revision, enrollment or current grant. Require the original credential for a native read. |
| Add a queue at every owner | May absorb a short burst | Queue lifetime, cancellation, memory and fairness need separate budgets. Reject excess work synchronously in this release. |
| Count by home or URN | Smaller key | A shared home couples different records. A URN alone couples different workspaces. Neither preserves the required decision. |
| Make one the default record limit | Simple serial behavior | Sacrifices valid work where the owner supports overlap. Keep the decision local and measured. |

## Evidence

The [read cases](../../rust/inventory/reads-1.27.jsonl) exposed a disagreement at a deadline. The original native draft returned a capacity decision immediately when a record was full. MCP withheld that result when the closing time check failed. Both now withhold it. All four affected combinations of actor and row presence are part of the comparison.

A bounded model found three-request sets for which every pair fit independently. Accounting must check the whole current state with each transition. The [capacity study](../sdk/rust/capacity-1.27.md) covers the finite model, exact address collisions, controlled concurrency and costs.

## Consequences

- The type system ties the service lifetime to trusted configuration. The product still owns key refresh, durable retirement and prompt revocation. A shared verifier identity matters even when two independent views have identical public bytes.
- The new owner path is limited to a reviewed local status read. A write, broader discovery, new identity class or delegated external action needs its own design, authorization and recovery review.
- A record index retains full keys until the final reservation leaves. Budget for this memory, avoid per-record telemetry and protect process dumps. High cardinality remains bounded by in-flight work.
- A gate is process-local. A rolling deployment with multiple processes needs an independent aggregate limit and a current writer fence. Nothing here elects a writer or creates a global quota.

## When to revisit

Review the boundary before adding keyed native calls, an async store, a second effect, independent read replicas or cross-process scheduling. Require comparable evidence for authorization, occupancy, cancellation, outcome uncertainty and rollback. A faster happy path alone cannot justify a second policy implementation.
