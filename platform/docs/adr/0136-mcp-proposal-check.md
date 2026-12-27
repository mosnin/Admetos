# 0136 Reproduce a reviewed product proposal before promotion

Branch decision, 27 December 2026. Extends the [product release record](0114-mcp-product-upgrades.md).

An unchanged wire registry can accompany a change to who may act. Conversely, a single product release can remain identical while another product has advanced the shared registry. Comparing only the new release or only the registry misses one of these cases.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D297 | Give each addition and upgrade a separate `proposalId` over the complete deterministic report. Include both registry digests and the new release. An upgrade includes the previous release id. | The protected approval can identify exactly one reviewed change, including authority changes with no new tool schema. Even a report format change may require a fresh review. |
| D298 | Verify with a pinned toolchain, the current registry, the proposed registry, both product artifacts for each release involved and an independently retained proposal id. Recompute the report. | A submitted report cannot supply its own evidence. Other changes to the registry invalidate the original proposal. This may serialize promotions to one registry. |
| D299 | Use one implementation of stage or upgrade in both modes. Restrict verification to local files and print only the identity, comparison outcome and status flags. | CI can check the exact addition or upgrade without writing a second file or contacting a registry. A successful check cannot establish who authorized it. |
| D300 | Require promotion against the checked base, using a conditional repository or controller update. Repeat review when the base changes. Keep registration changes subject to independent authorization. | Comparing two offline snapshots cannot make a later remote update atomic. |

## Verification rule

Let `H` be SHA-256 over the UTF-8 canonical JSON used by the SDK. Let `F` be the version-pinned proposal procedure on the current base, reviewed artifacts and explicit route or prior release id. It either refuses the request or returns candidate `C` and report `R` before adding its proposal id. For retained id `E` and separately supplied candidate `Q` the check accepts exactly when

```text
F succeeds
AND E = H(["admetos.mcp-proposal/v1", R])
AND Q satisfies the strict version 2 registry contract
AND H(Q) = R.candidateDigest = H(C)
```

The report contains the digest of the complete base, including disabled products and array order. JSON formatting and object-key order have no effect. Listing order is normalized by tool name. The identities describe the reviewed semantic inputs, including the manifest's extension fields. Retain a separate source revision and build provenance for the actual implementation.

Store the approved id with its target environment, revision, toolchain, reviewers and validity period in the organization's controlled change record. Read it from there during verification. A digest is public and conveys no authority. The operator still owns the live base check, deployment, registration, policy review and rollback.

See [operator procedure](../specs/mcp-product-guide.md#reproduce-the-reviewed-proposal), [implementation](../../packages/conformance/src/mcp-proposal.ts), [tests](../../packages/conformance/test/mcp-stage.test.ts) and [packaged CLI exercise](../../../.github/scripts/consumer-smoke.sh).
