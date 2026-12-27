# 0091 Offline product access review

Branch decision, 27 December 2026. Extends [0083](0083-mcp-adoption.md). Product owners need to work through hundreds of missing declarations without putting private manifests in a hosted editor. Access depends on the handler. A tool marked read can still have a cost or return sensitive data.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D75 | Use a strict, versioned worksheet for one exact source revision. Permit incomplete drafts. | Owners can divide review over several sessions. A draft with no matching source cannot distinguish new answers from original declarations. |
| D76 | Keep prior answers locked until the original is matched. Then lock only the source declarations. Record one tool at a time. | Avoid silently changing an existing contract or assigning the same permission to unrelated operations. A large product needs separate human decisions. |
| D77 | Run the same adoption and listing checks in the browser and the release CLI. Keep files local and exclude private fields from the screen. | The single HTML file needs a schema validator and Web Crypto. A managed device may restrict local execution or downloads. |
| D78 | Only export a candidate after validating a complete worksheet and independent product listing. Invalidate the result on edits and rechecks. | A report is evidence of static consistency. Handlers, permissions, registration and rollout need separate checks. |

## Review invariant

Let `P(M)` be the [planner](../../packages/conformance/src/mcp-adoption.ts) for valid manifest `M`. It records the canonical digest of `M`, including extension fields. The [worksheet schema](../../schemas/mcp-plan.schema.json) checks shape. The [runtime validator](../../packages/contracts/src/mcp-adoption.ts) additionally checks unique names, derived client aliases, sorted scope sets, principal eligibility and operation-key requirements. Access is either absent as `null` or an explicit, nonempty principal set with a nonempty set of allowed scopes. A declaration including agents must use only scopes from the agent set.

For a supplied draft `D`, start with `P(M)`, fill only null access cells from the corresponding positions of `D`, then compare the entire canonical document with `D`. Any change to names, count, order, effects, metadata, protocol, digest or an original access object fails. With no source, no candidate is possible. When all answers exist, preserve the original JSON fields, apply just the missing access declarations and propose the target protocol. Check the candidate against the combined product listing using [reviewMcpProduct](../../packages/conformance/src/mcp-review.ts). This comparison is about JSON values. Whitespace and member order are immaterial. The digest cannot prove the manifest's provenance or authenticate an owner. Use an independently obtained, version-controlled source.

## Local handling

[App onboarding](../../integrations/mcp/console/review.mjs) accepts up to 4 MiB per UTF-8 JSON input. The SDK limits nesting. The listing also has a 2 MiB combined tool budget and a 64 KiB per-tool limit. Use the new candidate privately. Its contents include arbitrary original extensions. Do not open credentials, event data or production records. The screen renders text from constrained names, scope labels and status messages. The page has no network capability or persistent application storage. Users must save their own draft. Closing or reloading discards the working copy. Browser downloads, local backups and extensions remain outside the page's control.

Reviewers must use a trusted HTML build and check its checksum independently. Its inline script and style are pinned by CSP. Zod runs without dynamic code generation. [Browser tests](../../integrations/mcp/test/console.test.mjs) exercise resume in both orders, private field handling, mismatches, existing grants, missing tools, malformed inputs, downloads, invalidation and network restrictions. The [adoption tests](../../packages/conformance/test/mcp-adoption.test.ts) exercise the same planner, checks and exclusive CLI writes. A complete candidate still needs the [product integration procedure](../specs/mcp-product-guide.md).
