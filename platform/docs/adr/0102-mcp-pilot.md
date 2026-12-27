# 0102 First read-only product release

Branch decision, 27 December 2026. Extends [0083](0083-mcp-adoption.md), [0091](0091-mcp-worksheets.md) and [0097](0097-mcp-definitions.md).

Some products expose different tools for a person and an agent. Others keep retired names callable for old clients while omitting them from discovery. A catalog may also mix cheap reads with purchases, content delivery or actions that change behavior according to an argument. Requiring every owner to migrate an entire product at once creates an incentive to guess permissions. A small first release gives a team a separate path to collect real evidence.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D122 | Provide a separate `--pilot-mcp` command and an opt-in checklist for an unversioned manifest without any existing tool grants. Require a nonempty proper subset of exact local names. | Full adoption still requires every decision. A partial worksheet cannot silently enter either flow. Changes to an existing release require the standard full comparison. |
| D123 | Keep only individually selected, reviewed reads. Exclude trusted output, credentials, irreversible actions and any scope outside an explicit set of non-spending reads. Require a positive read-only annotation and reject conflicting hints. | A read-sounding name or a `:read` suffix can still spend money. A narrower set can defer useful operations. Runtime inspection and domain tests remain necessary. |
| D124 | Verify the whole original against the worksheet and require an independent listing of precisely the selected names. Preserve all unrelated manifest fields and the original tool order. Return the two sets of names plus source, binding, candidate and definition digests. | Removing tools can affect compatibility. Approval reviewers can see every omission, including answered rows. The original OAuth ceiling is unchanged. A digest identifies bytes or a canonical document and cannot authenticate the submitter. |
| D125 | Separate pilot exports from the full plan. Reset checkboxes and previous results on a recorded change. Use exclusive file creation in the CLI. Never edit a deployment, route or installation. | A selection belongs to a particular review. A pilot needs normal signed discovery, operation tests, independent approvals and release checks. |

## Contract

Let `T` contain the local names in the matched original document, `R` the eligible reviewed reads and `S` the explicitly selected names. Let `L` be the union of tools returned by isolated discovery fixtures for the proposed gateway service, deduplicated for identical definitions only.

```text
0 < |S| < |T|,  S ⊆ R ⊆ T,  names(L) = S
selected ∩ deferred = ∅,  selected ∪ deferred = T
```

The [implementation](../../packages/conformance/src/mcp-adoption.ts) also requires each name once in the selection and once in the supplied union, closed schemas, supported scope metadata and exact per-name principal ceilings. Record only the original local names. A portable alias, wildcard or display name cannot stand in for a different name. Prove each principal and tool pair in the [signed discovery check](0092-mcp-product-discovery.md). A legacy endpoint’s compatibility rewrites must stay outside the new handler. An omitted name should be absent from both its registry and execution.

A pilot constrains the gateway’s declared tools. It cannot narrow an existing product’s separate OAuth access, make an arbitrary handler read-only or create an authority boundary in an external service. Inspect provider calls, quotas, record visibility, sensitive fields and all argument-dependent effects. Test changed authority between discovery and dispatch. Reject a tool that can ever incur a charge or cause a write. Use the [full product review](../specs/mcp-product-guide.md#4-add-writes-deliberately) for those effects.

See [the guide](../specs/mcp-product-guide.md#start-with-a-read-only-pilot). To abandon a draft, discard its candidate and keep the full worksheet private. For a live pilot, turn off the route and relevant permissions first. Follow the [rollback procedure](../runbooks/mcp.md) while preserving approvals, audit records and other products’ pending work.
