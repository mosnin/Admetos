# 0123 Exercise a reviewed SDK read before and after revocation

Branch decision, 27 December 2026. Extends [0092](0092-mcp-product-discovery.md) and the read-only pilot handler contract.

A listing establishes which definition a caller can discover. It cannot show that the right record is returned, that revocation is checked again, or that a refused request stops before the business handler. A product owner can test those properties locally without using a live credential.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D221 | Keep discovery and execution tests distinct. Accept only a reviewed, entirely pilot-eligible SDK catalog with an exact policy and listing match. | Listing checks retain their promise never to run business code. Ordinary products with writes, trusted output, spend or mixed scopes need their own execution fixtures. |
| D222 | Require at least one positive case for every declared tool and principal pair. Reject the whole plan on unknown names, actors, invalid argument keys or missing coverage before starting a factory. | A narrow example cannot stand in for support across the release. Role and data coverage still require human review. |
| D223 | Create one local issuer with an ephemeral key per run. Request exact signed read grants and use the real stateless session and SDK inside the process. | No external transport option, operator secret, signer export, product command store or deployed identity. The supplied implementation must be trusted, isolated and backed by synthetic data. |
| D224 | Check exact structured and text results and any version tag. Invoke a distinct denied object when supplied. Remove access and repeat the original read with fresh authority on the same instance. Count entries to the handler. | A malformed argument, wrong record, silent result, handler error or stale authorization must fail. Checking the optional denial before removing access distinguishes record controls from revocation. |
| D225 | Limit an example to 128 KiB, the suite to 4 MiB and 1,000 examples, and each example to 8 seconds. Keep only review digests, app, tool, principal type, role and control outcomes. | The test can cover two principals for every one of 500 tools. Record contents and fixture exceptions stay private. A report has no signature and grants no access. |

## Acceptance rule

Let `P` be the set of all declared `(tool, principal type)` pairs. Let `C` be the planned cases. Require `pairs(C) = P` and at least one pair. Validate every case before constructing a local handler.

For each case, the SDK's validated implementation entry count must follow `0 → 1 → 1` for success followed by revocation. A separate inaccessible record, when supplied, adds a middle `1`. The two refusal responses must exactly match the SDK's generic authorization denial. Signing a fresh, valid request for each step avoids counting expiry or transport errors as live access enforcement. The report keeps a separate `objectDenial` flag per example.

The fixture is arbitrary trusted test code. An in-process timer cannot interrupt a CPU loop or prevent a callback from using an external dependency. Run with disposable storage, no network egress or credentials and a CI job timeout. The assertions count SDK dispatches. They cannot prove absence of side effects in the callback, universal object isolation, correct production wiring or live availability. Keep domain, issuer, gateway and canary tests.

## Evidence

[Helper](../../packages/conformance/src/mcp-reads.ts), [case matrix](../../packages/conformance/test/mcp-reads.test.ts), [generated starter](../../packages/conformance/src/scaffold.ts), [packed consumer](../../../.github/scripts/consumer-smoke.sh) and [product owner instructions](../specs/mcp-product-guide.md#test-a-signed-read-and-revocation).
