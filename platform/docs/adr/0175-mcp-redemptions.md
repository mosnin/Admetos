# 0175 Require a committed product ticket for each budgeted read

Branch decision, 28 December 2026. Extends [0167](0167-mcp-read-grants.md) and [0169](0169-mcp-fixed-inputs.md). The original quota counts grants. Even a body-bound credential could arrive twice at a product within its lifetime. A repeated invocation could see different data and cost the workspace more.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D695 | Apply the rule to every product read issued against a fixed key with a lifetime read limit. Keep listings free. | Enforce the owner's budget down to the product read handler. Ordinary reads keep their existing latency and storage behavior. |
| D696 | Carry only `admetos_metered_read: true` on the gateway subject and verify exact agreement with current limit presence at Accounts. | Let the gateway independently require a marked call. No product needs the allowance, remaining count, key ID or usage history. |
| D697 | Reject the marker in a requested permit. Add `singleUse: true` inside the signed product permit only after the issuer's atomic debit. | A gateway cannot nominate a ticket, opt out or choose a different admission class. Strict earlier product verifiers reject the new field. |
| D698 | Bind to a current protocol, product receipt, app audience, positive request ID, signed action, actual arguments and a person using an access key. | The existing signature, time, destination and request checks still apply. This permission grants no listing, mutation, status or discovery method. |
| D699 | Derive an opaque ticket at the verified product using the versioned tuple of issuer, product and signed random token identifier. | Repeated arrivals have the same identity, even on different processes or adapters. Reusing an identifier fails closed for that product. |
| D700 | Require atomic, unique, durable insertion on one authoritative product primary. Reject missing storage, duplicates, uncertainty, cancellation and expiry. | One extra write at the product per qualifying dispatch. Multi-primary stores without a linearizable uniqueness constraint cannot provide the same guarantee. |
| D701 | Check the clock at the verifier, primary and again before dispatch. No product ticket lives longer than its JWT. | Prevent delayed work from starting after expiry. Allow at most the existing five seconds of future issue skew and require synchronized clocks. |
| D702 | Keep single-use records through ten minutes after expiry. Reclaim up to eight expired rows on an admission. | Protect recent tombstones during delays and minor skew. Idle tables can retain expired rows. An operator can remove only sufficiently old rows. |
| D703 | Share [one SQLite statement](../../packages/sdk/src/mcp-redemptions.ts) across D1 and Node, with identical insert conditions in Python. | Require an independent writable database when business records must stay read-only. Reject an open Node transaction. Python opens a primary connection per admission. |
| D704 | Use one PostgreSQL autocommit statement and dedicated row policies. | The non-owner runtime role cannot alter a ticket or delete a recent one. The database owner and backup process remain trusted. |
| D705 | On Convex read the full keyed index range in the same internal mutation as the insert. Spread cleanup across sixteen fingerprint prefixes. | Transactions for unrelated tickets can usually proceed independently. Retriable code cannot run the product handler. |
| D706 | Keep product-local role, membership, input and record checks mandatory. Preserve fixed-argument proofs. | The ticket is a replay control. Authorization and object-level isolation remain independent. |
| D707 | Require a separate ticket for every group member. Retain a consumed ticket after any exception or lost reply. | Different products do not share a commit protocol. An interrupted group can spend more grants than the number of visible results. |
| D708 | Include the schema and a disposable multi-client test in the product SDK and store generators. | A test with private process-local maps must fail. Review the actual deployment, transaction configuration and failover contract separately. |
| D709 | Stage database, product, gateway and issuer changes in that order. Drain earlier credentials. | Enabling a limited key too early can spend a grant at a product without a compatible store. Keep the same store on rollback. |
| D710 | Document the scope of at-most-once admission, unlimited credentials and failures explicitly in setup and recovery skills. | Account balances describe grants. Delivery, the number of records, nested backend operations and provider billing can differ. |

## Invariant

Let `L` be the key's original lifetime limit, `D` the committed debits, `T` the distinct eligible tickets, `A` the acknowledged first insertions and `H` the number of handler admissions. Assume trusted issuer and product processes, immutable verified signed claims, one durable primary with unique insertion per product, no restored stale state, bounded clock error and a non-reentrant adapter that invokes the handler once after a confirmed first claim.

1. [The issuer](../../apps/accounts/src/mcp.ts) commits before signing. It creates at most one action credential for that debit. By the conditional counter and audit, `T ≤ D ≤ L`.
2. [Every ingress](../../packages/sdk/src/mcp-context.ts) derives the same identity from the same credential. While a token can be accepted, its first successful insertion prevents every subsequent insertion. The primary rejects an expired token even when the application clock is behind. Cleanup occurs beyond its acceptance interval. Thus `A ≤ T`.
3. A dispatch requires a confirmed first insertion and a final live check. Cancellation or failure can remove a dispatch opportunity. Hence `H ≤ A ≤ T ≤ D ≤ L`.

This bound counts admissions across a key's grant lifetime, after full rollout. There is no lower bound on delivery. A database that loses acknowledged commits, an unreviewed custom adapter, a clock rollback beyond the retention margin or loading a stale backup invalidates the assumptions. Pause issuance and follow the [rollout and recovery procedure](../runbooks/mcp.md#single-use-read-rollout).

[Tests and limitations](../testing/mcp-evidence.md#single-use-read-evidence) cover the release paths and the finite model. [Product integration](../specs/mcp-product-guide.md#single-use-reads) describes the storage interface.
