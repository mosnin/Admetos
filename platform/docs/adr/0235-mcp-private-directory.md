# 0235 Private directory transfer

29 December 2026. Extends [private read resolution](0166-mcp-private-resolution.md) and [the gateway contract](../specs/mcp-gateway.md#private-directory-transfer).

Accounts often sends identical policy declarations for many tools on one product grant. This cost survives a warm metadata cache because the gateway still needs live authorization. In particular, an exact provider read can depend on a product-side link outside Accounts. Reusing an earlier identity, grant or product decision to save transfer would have different security implications.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1670 | Keep ordinary JSON as the default. Add one optional gateway setting. | Operators can stage and reverse the change independently of batching, issuer flags, host profiles and credentials. |
| D1671 | Allow `compact` only on the enterprise gateway with private delegated subjects and a required access version. | A new service representation needs a known identity channel and version. |
| D1672 | Negotiate with one exact Accept value and a versioned media type. | A mixed installation can return ordinary JSON in one round trip. A broken private reply must fail without a retry. |
| D1673 | Leave public issuers, browse and product paths on their existing wire contracts. | Browsing has no repeated policy fields. External hosts need no new capability. |
| D1674 | Pack only the final authorized directory, including a POST snapshot if present. | Scope filtering, approval, nonce checks, selection and ledger ownership stay in their original places. |
| D1675 | Reuse the private read-resolution declaration code. | A single implementation accounts for literals and references in both formats. The surrounding resolution token envelope is unchanged. |
| D1676 | Preserve every declaration field except the name in a complete literal. | Clients can distinguish explicit and omitted values. Semantically similar declarations with different serialization may take extra bytes. |
| D1677 | Use only a direct index into a preceding literal within the same product. | No chains, aliases across products or persistent compression state. |
| D1678 | Select the first matching index. | It has minimum digit width among available indices. Repeating it as a new literal cannot make a later index shorter. |
| D1679 | Keep ordinary JSON below 512 bytes, above 3 MiB, outside the supported shapes or with less than 128 bytes saved. | Account for per-request negotiation and response headers. This threshold is a deployment choice. |
| D1680 | Preserve the ordinary pre-encoding byte check for selected replies. | A response that would have failed the selection cap must still fail, even if it would compress well. |
| D1681 | Check the actual wire length and the expanded length independently. | A small frame can repeat a large policy many times. The two limits constrain different costs. |
| D1682 | Require bounded UTF-8, normal JSON depth and exact reserialization before applying the byte ledger. | Otherwise whitespace, escaping, duplicate keys or alternate numbers could invalidate a size proof. |
| D1683 | Use the same strict grant schema for the packed directory and combined discovery. | Unknown product and top-level tool fields, duplicate names or scopes and non-MCP scopes require a compatible release. |
| D1684 | Bind the exact requested workspace, projection, ordered targets, page and check purpose on receipt. | Reject replies for a different request even if their transport is valid. |
| D1685 | Reparse policies into independent application values. | Expanding one entry cannot let a later mutation alter a sibling grant. Validation still costs CPU. |
| D1686 | Keep credential, grant and review digests over the expanded data. | Changing the representation cannot partition or merge authority. |
| D1687 | Review the setting in the target compiler and comparison report. | Release identity includes the transfer choice. Validate omissions on older configurations. |
| D1688 | Reconstruct the minimum for a finite two-policy problem, then compare paired real issuer responses and application outcomes. | Separate the mathematical scope of the reference rule from observed reductions in a particular workload. |
| D1689 | Compare cold and repeated discovery in both orders, including a product-side withdrawal. | A transfer saving can coexist with worse tail latency. Audit grant counts independently of the host result. |

See the [byte derivation, trial data and limits](../testing/mcp-evidence.md#directory-transfer) and [operator procedure](../runbooks/mcp.md#private-directory-rollout).
