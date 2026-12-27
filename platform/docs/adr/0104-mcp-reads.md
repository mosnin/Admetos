# 0104 An explicit product read

Branch decision, 27 December 2026. Extends [0079](0079-global-mcp.md) and [0080](0080-mcp-authority.md).

A host can limit its model to a short list of tool names. The general action dispatcher can run a destructive operation, resume an approval or undo a previous call. Some hosts confirm every invocation of a tool with that annotation. Limiting a host to search and describe allows discovery alone. A fourth option is to give it a separately named way to run one authorized read.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D131 | Add `admetos_read` as the tenth core tool. Use one exact product name, an arguments object and optional input provenance. Keep the action tool and direct product surface unchanged. | A separate name lets hosts use positive filters. A generic action with a new flag could be sent to an earlier implementation that ignores the flag. The extra definition costs some startup tokens. |
| D132 | Share the read eligibility test with the Accounts preset. Require read effect and no irreversible, credential or secrets designation. For dispatch, also require enterprise, the current product protocol, explicit scopes and an admitted principal. | An unreviewed server hint cannot authorize an action. The preset further restricts scope selection. A read may still return sensitive records or use an external provider. Product owners must classify paid actions as external and implement matching runtime semantics. |
| D133 | Reject all nested core names, mandates and operation keys. Strip credential acceptance. Preserve normal listing, scope, input, provenance, policy, receipt, exchange and resource checks. If policy requires approval, record the decision and stop without opening a hold. | A host approved for reads must have no path to execute a command or prompt another person for action via this tool. The user may need a separate approved process. |
| D134 | Schedule independent requests at the SDK. Prepare all inputs first, with one provenance label for the whole group when supplied. Limit width to three and count to eight. No automatic retries or output substitution. | Separate requests preserve per-request quotas, authority, cancellation and evidence. They can finish in any order. Queued work stops on interruption, authorization failures, unsupported method or quota signals. No snapshot across products is promised. |
| D135 | Preserve host boundaries. Keep xAI discovery-only by default. Hide the wrapper from Residents, which use a narrower per-product allowlist. Tell agents to stop on refusal. | Allowing any dispatcher can defeat a host-local name filter. Host selection is separate from the actual credential grant. Every accepted request must also pass the live user and organization limits. |

## Enforcement

`admetos_read` is a tools/call operation on both workspace surfaces. It never delegates a core name. Its only successful branch shares the normal product execution path. The [predicate](../../packages/contracts/src/policy.ts) uses the effective approved declaration, before listing the selected product. A fresh Accounts exchange recomputes the destination, authority, scopes and effect, and a product verifies the exact call. A grant change after exchange can race an already issued request. Continue to use short JWT lifetimes and live resource checks. Read-only does not imply anonymous, free of external provider usage, idempotent across time, safe to disclose, or safe to use as instructions.

The [SDK method](../../packages/sdk/README.md#independent-product-reads) requires one to eight independent names, a caller-supplied deadline and one bearer for one endpoint. It bounds serialized input arguments to 64 KiB per item and raw replies to 512 KiB per item. A group can retain at most 4 MiB of response JSON bytes before parsing overhead. It returns one slot per input. Completion requires a confirmed result and receipt for every slot. An unsupported tool stays unsupported. With parallelism `p` and item durations `d_i`, elapsed work cannot be less than `max(max d_i, sum(d_i) / p)` at fixed durations. Parallel scheduling can also add contention. Use the [controlled comparison](../testing/mcp.md) before changing concurrency.

## Review and migration

- Review the [512 authorization combinations and 426 scheduling cases](../testing/mcp-evidence.md#independent-product-reads). Test the [gateway](../../apps/mcp/test/guarded-reads.test.ts) and [consumer](../../packages/sdk/test/mcp-reads.test.ts). Check the [integrated fixtures](../../e2e/test/mcp-products.test.ts) and [two replicas](../../e2e/test/mcp-workers.test.ts). Verify that non-allow policy answers, revoked membership and incompatible product declarations cannot run an action.
- Deploy matching gateway and client versions before enabling the extra name. Refresh the host's list, recheck counts and pagination, and verify read-only behavior directly in an isolated workspace. Older hosts keep their existing interface. Admins can restrict tools and scopes in [Accounts](../specs/mcp-permissions.md).
- To withdraw this option, remove the name from the host allowlist and suspend clients that depend on it. Narrow or revoke credentials independently. A previous backend version cannot be expected to offer this tool. Do not retry through the action dispatcher.
