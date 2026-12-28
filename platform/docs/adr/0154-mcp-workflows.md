# 0154 Plan comparisons with an independent set of product reads

Branch decision, 28 December 2026. See [operator and host guidance](../specs/mcp-workflows.md), [source](../../integrations/mcp/workflows.json) and [tests](../testing/mcp-evidence.md#read-workflow-verification).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D424 | Publish a small set of read comparisons spanning the eight built-in product services. | Questions that cross application boundaries need independent evidence. Each comparison must fit one bounded metadata check. |
| D425 | Require two to six unique canonical reads across at least two products. Store only approved prose and names in the authoring format. | No templates, endpoints, result routing or executable logic can be attached. Users supply each product's inputs independently. Human review must still catch misleading prose. |
| D426 | Intersect eligible actors across all steps. Within each app take the union of the required scope sets. | Empty intersections cannot run. No role hierarchy or cross-product grant is assumed. Scope sharing makes the exact tool restriction essential. |
| D427 | Permit a portable list only if every read qualifies. Require manual review of mixed spending authority even on a status lookup. | A partial list can make a task appear ready when critical evidence is absent. Manual review takes longer and may result in refusing the task. |
| D428 | Derive local release records from verified product fixtures, signed discovery evidence, operator definitions and guide pins. | A change of meaning, registration, included release or guidance requires a new review. Digest agreement depends on the independent trustworthiness of the operator's record. |
| D429 | Pin the order of reads and the complete discovery projection, sorting permission sets. Exclude just the provider-owned input when the operator explicitly permits that variation. | Dynamic provider input must always receive fresh review. Changing input ownership, static schemas, supported principals, output or required access cannot pass as an ordinary match. |
| D430 | Verify the expected server and workflow review ID in the SDK before any network request, including OAuth refresh. Send only canonical names in the check. | Reusing approvals from another deployment or an edited script could mislead a host. Operators must retain a separate trusted pin. |
| D431 | Distinguish a match, required provider input review and a blocked comparison. Keep metadata checks separate from execution and from permission management. | No check grants authority, transfers records or makes an atomic claim. Hosts must obtain the intended arguments and handle denial at call time. |
| D432 | Generate a sixth shared skill, one optional planning prompt and one direct host index. Retain the existing ten gateway tools. | A single guide and selection mechanism serve all seven client profiles. Users of minimal hosts can check the names manually. Version the gateway and plugins at 0.3.0. |
| D433 | Show the complete comparison in the offline builder. Require an explicit action and an empty caller draft to start a portable read list. | No task can silently replace an existing choice. Manual changes leave the caller responsible for reviewing the final set. |

## What is minimal

Let `T` be the set of named reads, `A(t)` the set of eligible actors, and `R(t)` the required scopes of read `t`. All reads in one comparison share a caller. Its eligible set is `⋂ A(t)`. For a product `p`, any usable selection must contain every `R(t)` for reads of that product. Their union `U(p)` contains them all and is contained in every such selection. It is the unique minimum under set inclusion for these fixed declarations.

This argument concerns the chosen reads and this release. It cannot establish that the user actually needs each read, that a different workflow cannot answer the question with less disclosure, or that a product will return the requested data. The console shows other effects sharing a scope. A host must still enforce the chosen names, respect the actual caller and honor denials. In particular, viewing a workspace budget does not authorize spending.

## Review identity

Use the contracts' `mcpDigest` of the complete validated object without `reviewId`. Its `format` separates the domain. Each projection digest covers `["admetos.read-projection/v1", name, providerInput, details]`. Only top-level permission set order is normalized. Omit `inputSchema` from that projection exclusively when `providerInput` is true. The product release still includes the original complete listing. Changing a provider schema therefore requires live inspection even with an unchanged projection. The host's trusted pair is the exact workspace server URL and expected review ID. A projection match cannot attest to the running code behind a remote service.
