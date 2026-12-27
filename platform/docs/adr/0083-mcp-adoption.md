# 0083 Adopting an existing product without changing its authority

Branch decision, 2026-12-26. Extends [0058](0058-any-ai-connects-once.md), [0079](0079-global-mcp.md) and [0080](0080-mcp-authority.md). See the [owner procedure](../specs/mcp-product-guide.md) and [ecosystem map](../specs/mcp-ecosystem.md).

A product can have a valid version 1 manifest, an initialize-era endpoint and established tool names that include periods. Renaming the tools at the product would change installation reviews, approvals, operation ids, saved references, inverse actions and continuity. Replacing periods with underscores alone merges distinct tools.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D37 | Give dotted names a reversible client spelling where it fits. | A client with a 64-character alphabet constraint can advertise them directly. A longer name remains available through the small surface on a compatible installation. New products need a portable direct name to pass the release check. |
| D38 | Keep a single canonical identity below the client transport. | Resolve the alias before authorization and status checks. Never treat a second spelling as a new operation. Keep cursor ordering by app id and actual native name, including on a page ending inside an app. |
| D39 | Bind migration decisions to one complete source document. | A review for another branch or an earlier endpoint must fail. An automatic guess based on tool names or effects could expose data or grant a write. The owner needs to supply the missing scope and principal decisions. |
| D40 | Require the stateless protocol and explicit access on deployed enterprise routes. | URL admission alone is insufficient to trust older handlers with a product bearer. This requires older products to implement bound permits and undergo review. Client negotiation remains independent. |
| D41 | Rehearse multiple applications together without contacting owners' endpoints. | A product-local check cannot discover lost native pages or aliases across apps. The simulation can identify integration work while each owner still has to demonstrate a real endpoint, narrow grants, effect classification and live ACLs. |

## Names and identity

An app id is a lowercase slug without underscores. A canonical name is `app + "_" + tool` and splits at the first underscore. For canonical names that already fit `[A-Za-z0-9_-]{1,64}` the client sees the original name. Otherwise a tool containing a period may have an alias of the form `D_<app>_<encoded local name>`. Scan the original local name once.

| Input | Emission |
| --- | --- |
| `.` | `_` |
| `_` | `-u` |
| `-` | `--` |
| ASCII letters and digits | unchanged |

Example values are `D_stored_memory_save` for `stored_memory.save` and `stored_memory_save` for `stored_memory_save`. The capital `D_` cannot begin the name of a real app. The delimiter after the slug cannot occur in the slug. Within the encoded suffix only the two two-character sequences start with `-`. All other emissions are distinct one-character codes. Decoding therefore has a unique next token at every position. By induction the decoded suffix is unique. Re-encoding must recover the original spelling. Invalid escapes and aliases of already portable names are rejected. Encoding costs linear time and uses no lookup table or hash. It adds two characters plus one per original underscore or hyphen. Overflow never truncates a name.

The [implementation](../../packages/contracts/src/mcp.ts) round-trips all 19,530 nonempty strings of length at most six over the five-character test alphabet in the [bounded check](../../packages/contracts/test/mcp-names.test.ts). The argument above covers any accepted length. [Gateway tests](../../apps/mcp/test/gateway.test.ts) exercise one durable operation across spellings, live removal and exact product dispatch. [Page tests](../../apps/mcp/test/directory.test.ts) cross tool and app boundaries. No cursor is an access token.

## Adoption and rollback

The [offline worksheet](../../packages/conformance/src/mcp-adoption.ts) records a digest of canonical JSON, two scope ceilings, effects, credential and operation requirements and a row per declaration. A digest detects stale input. Anyone able to change both documents can compute a new one. Protect ownership and review through normal source control. Protect the worksheet like source metadata.

Only missing `access` objects may be completed. The preparation step checks an independently rendered combined listing before writing a new candidate. Existing declarations, grant ceilings, extension fields and endpoint are retained. A protocol change must correspond to deployed code. The worksheet never changes an installed product or fabricates a valid endpoint. Use the ordinary full manifest review for any role, scope, destination or effect change.

Release a single reviewed revision per id. The deployed Worker requires an operator route table. The gateway refuses to issue list or call requests on these routes when the visible registration lacks the declared protocol or access. This also affects approval follow-up and undo. Remove a route before rolling back an incompatible product. Reconcile outstanding operations, preserve command records and keep authorization restrictions in place. Development simulators with an injected directory and no deployment routes can examine legacy names and handshakes. Their counts cannot establish release readiness.
