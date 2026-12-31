# 0252 Bind private agent guides to a checked service deployment

31 December 2026. Extends [private client guides](0225-mcp-client-guides.md) and [service review limits](0251-mcp-service-review-limits.md).

An old skill can direct a person to a tool that now has a different schema or policy. A valid checksum on that skill alone cannot establish that it belongs to the current release. A reviewer also needs to keep the names of other private products out of a recipient's bundle.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1892 | Export guide targets only on an explicit successful check of the complete service proposal. | The independent proposal ID, base, membership and candidate have already been verified. A draft cannot supply this evidence. |
| D1893 | Derive the release, registration and listing digests from the same staging pass. | Reading owner files twice could mix snapshots. Existing singleton reviews already pay the cost of hashing. |
| D1894 | Leave the old verification API, proposal IDs and default CLI output intact. | Only callers requesting the new projection need to handle an extra artifact. |
| D1895 | Allow a closed, canonical UTF-8 record of at most 64 KiB with one final LF. | A reviewer can reproduce the exact bytes. Unknown fields, duplicate keys and alternative encodings fail. |
| D1896 | Match every member against exactly one independently pinned static guide. | An incomplete inventory cannot authorize distribution as a complete release. Existing individual packaging remains available. |
| D1897 | Compare app, registered binding, exact listing digest, tool count and number of listed principal pairs. | Each reviewed service is a fixed person read service. A different registration or a shared role guide needs another review. |
| D1898 | Keep editorial review and release authorization separate. | A file digest binds bytes. It cannot authenticate the publisher, guarantee safe instructions or decide whether the workflow still fits a manifest change. |
| D1899 | Pin the resulting catalog to one gateway URL, issuer, workspace and surface. | An operator must reproduce a different destination independently. Credentials and permission choices stay outside these files. |
| D1900 | Require an explicit selection of 1–12 distinct eligible products. | A large inventory should never silently add new instructions to an existing client. |
| D1901 | Reopen and check only those selected files, in app order. | This bounds client preparation and lets a delegated builder work with the minimum source files. The operator catalog is still sensitive. |
| D1902 | Reuse the existing private guide set encoding byte for byte. | No neighboring product name, release digest, catalog pin or change to the client protocol is required. Human review must check the instructions themselves for information leaks. |
| D1903 | Refuse to replace an output or follow a linked parent. Use operator-owned directories. | File mode and exclusive create protect local handoff. A hostile writer in the same directory remains outside the model. |
| D1904 | Give these artifacts no effect on runtime discovery, tickets, authorization or remote skills. | Live tool schemas and current permissions remain authoritative. A local copy cannot revoke itself. |
| D1905 | Test target reproduction, exact-set matching, privacy of projections and direct-build parity separately. | A successful installation alone would miss a stale guide or unintended disclosure. |

Run `pnpm mcp:verify:guide-catalog` from `platform` for the full-size selection test. The 64-app synthetic catalog exercises 64 individual products, 2,016 unordered pairs and 640 cyclic groups of 3–12 products. All 2,720 sets matched their expected bytes. The test checks a bounded set of cases. There are many more possible combinations.

## Cost and residual trust

For `n` target products and a selection of `k`, the catalog builder scans `n` sorted targets and opens `n` named files, one at a time. A projection scans the bounded catalog and rechecks `k` files. It never enumerates the guide directory. The existing bounds are `1 ≤ k ≤ min(n, 12)`, `n ≤ 64` and at most 64 tools in the stage. File size and total byte limits still apply. The selector needs the trusted catalog digest and the trusted catalog bytes. Keep both inside the release team. Send each recipient only their approved set or resulting client bundle.

See [service verification](../specs/mcp-service-composition.md#export-checked-guide-targets), [packaging](../../integrations/mcp/README.md#select-guides-from-a-checked-deployment) and [evidence](../testing/mcp-evidence.md#deployment-bound-guide-selection).
