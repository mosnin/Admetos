# 0115 Reuse verified product declarations

Branch decision, 27 December 2026. Extends [0107](0107-mcp-sparse.md) and [0111](0111-mcp-authority-snapshot.md).

A popular product can be present in many workspaces. Most unchanged installations pin the same public tool declarations that the operator registered. Parsing, validating and combining those same JSON documents on every directory request and exchange repeats work.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D182 | Reuse only first-party stateless metadata that serializes identically after validation. Require an exact second comparison against the stored installation tool pin. | A different pin, absent field, partially approved release or unrecognized extension takes the ordinary path. Even harmless whitespace can cost a hit. |
| D183 | Compile only declaration facts, including the effective policy intersection. Freeze all returned objects and arrays. | All workspaces with the same inputs can reuse the pure result. Storage contains no workspace or subject grants, OAuth client secrets, business data or decisions. |
| D184 | Re-read the current installation, scope grants, active registration, destination review, agent grant, caller and limits on every authorization. | No TTL or invalidation message determines access. Both input comparisons must be true at the same lookup. |
| D185 | Admit 8–500 tools per product. Retain one version per app, at most 32 apps, 2,048 tools and 1 MiB of serialized comparisons charged at two bytes per code unit in a Worker isolate. Evict oldest admissions first. | Small products skip retention. The string budget bounds stored comparisons. JS objects and map bookkeeping use additional memory. |

## Correctness and cost

Let `C(R,P)` parse registration `R` and pin `P` and compute the policy intersection for one product. A retained value was built only where the validated declarations exactly serialized to `P` and the validated record serialized to `R`. Both input strings must match the live database result on reuse. A match yields the same pure `C(R,P)` for the lifetime of this code revision. The [directory](../../apps/accounts/src/mcp-directory.ts) applies current installation and subject limits after this step. Comparing large equal strings still costs up to their combined length.

The [tests](../../apps/accounts/test/mcp-declarations.test.ts) compare the original independent parsers through 324 ordered changes and restorations, check the three retention bounds and verify live changes across two workspaces. The [product fixture](../../e2e/test/mcp-products.test.ts) uses actual registration and installation serialization from all eight services. Run `pnpm mcp:bench:declarations` for paired local computation times. [Exchange snapshot](0116-mcp-exchange-snapshot.md) checks both comparisons against a bounded model.

Recovery is local to Accounts. Instantiate the [reader](../../apps/accounts/src/mcp-declarations.ts) with a zero budget to force independent validation, rerun the same tests and deploy through the ordinary review. No stored data or permission migration is involved.
