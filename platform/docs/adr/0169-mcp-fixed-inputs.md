# 0169 Restrict fixed read keys to exact arguments

Branch decision, 28 December 2026. Builds on [fixed reads](0152-mcp-fixed-reads.md), [lifetime grants](0167-mcp-read-grants.md) and [approval verification](0168-mcp-exact-receipts.md). See the [user steps](../specs/mcp-permissions.md#restrict-the-read-arguments), [rollout](../runbooks/mcp.md#fixed-argument-rollout) and [verification](../testing/mcp-evidence.md#fixed-argument-verification).

A tool selection can authorize `drive_read_file` without limiting which accessible files the host may choose. The user may know the file ID and the maximum number of bytes required. A single exact argument object per selected tool lets the user limit that choice, even if the product supports many other arguments. The mechanism applies to person-owned fixed read keys. Other credential types retain their existing behavior.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D604 | Offer one complete literal for each selected read or leave all inputs under host control. Keep graph, spending and action grants outside this flow. | Partial maps can silently expose an unrestricted sibling. Several allowed objects for one tool need separate keys. There is no expression language to evaluate. |
| D605 | Limit setup to 12 entries, 8 KiB UTF-8 combined and the compact value subset below. | A signed table must fit the gateway identity and token paths. Wide lists without argument restrictions still allow 64 reads. |
| D606 | Compare object meaning with stable key order. Keep field presence, array order, types and strings significant. Apply no defaults. | A product owns defaults. Adding one changes the request even if the product currently treats it as implicit. |
| D607 | Derive commitments from a fresh random UUID per preview, product, canonical tool and complete arguments. Store hashes in sorted name order. | Reuse of one preview is visible within its trust domain. The random salt inhibits linking equal values across approvals. It cannot hide guessable arguments from someone holding the table. |
| D608 | Preview escaped values once and commit only the signed table on confirmation. Bind it to the existing user, session, time, key and approval through the complete boundary. | Prevent changes between steps. Protect form bodies, user devices and screenshots. Avoid persisting raw selectors in Accounts records. |
| D609 | Reuse the immutable revision-one boundary and receipt. Require the list commitment and exactly one distinct digest per slot. | No table backfill or second copy of the selectors. Older strict readers refuse the new field. |
| D610 | Resolve commitments at key redemption and sign them into the private gateway token. Compare the full table again during live authority resolution. | Gateway admission can stop a mismatch before policy or debit. A signed subject alone cannot make a changed selection current. |
| D611 | Exclude argument tables from the short comparison cache. For ordinary keys guard the optimized conditional write with a database check for a null fixed-key digest. | A proposed cache row can neither supply a table nor select the cheaper path for a fixed key. Fixed argument redemption takes the cold path. |
| D612 | Keep the verified claim on the authenticated caller only. Require a currently eligible read, match before policy, and recompute from the outgoing body. | Client parameters cannot supply this authority. Each group member must match before any dispatch. Hashing twice avoids trusting mutable input across asynchronous checks. |
| D613 | Require an exact slot on a call exchange. Enforce before a lifetime debit. Include only that tool’s proof in its signed product grant. | Accounts need not receive the argument body. Every product sees the shared salt and its own fingerprint. An authenticated gateway can still consume a grant and fail delivery. |
| D614 | Recompute both the initial approval and the current receipt-bound call in TypeScript and Python. Accept only a key-backed person, the intended app and stateless gateway metadata. | A new, correctly signed call can be inconsistent with the older approval. A valid approval can also accompany a stale call. Both comparisons are required. |
| D615 | Use one bounded, compact, UTF-8 request from the trusted gateway to the product. Check transport headers and JSON shape. | Ambiguous or rewritten encodings fail closed. A reserializing proxy can break these requests. Public hosts retain their normal protocol encoding. |
| D616 | Keep argument JSON separate from read lists, discovery results and generated client files. Draft locally with invalid null placeholders. | An accidental default empty object could authorize a broad query. The offline editor checks the literal format and names. Only the live product can validate the operation. |
| D617 | For exact key receipt expectations, require the complete original JSON if and only if the receipt binds arguments. Keep audit-only checks explicit. | Omitting a restriction or inventing one must not yield a successful exact check. Report only counts and flags. Treat different salts as incomparable in boundary comparisons. |
| D618 | Preserve runtime policy, product membership, record checks, projections and rate limits on every request. Retain the optional grant count and expiry. | A fixed selector can return new, larger or different data. It provides no snapshot, output classification or replay protection of its own. |
| D619 | Test issuer, gateway, each product runtime and offline tooling separately and together. Compare restricted and unrestricted fixed keys in one local issuer. | A successful schema test alone cannot establish product enforcement or measure redemption cost. No local result grants release approval. |

## Wire format and predicates

Let `N` be the distinct sorted canonical names on the immutable boundary. A valid restricted approval has `1 ≤ |N| ≤ 12`. For each `N[i] = app + "_" + tool`, define the following using [the contracts serializer](../../packages/contracts/src/mcp-digest.ts).

```text
H(x)   = "sha256:" + lowerHex(SHA256(UTF8(canonicalJson(x))))
slot(i, A) = H(["admetos.fixed-read-input/v1", nonce, app, tool, A])
table  = {v: 1, nonce, hashes: [slot(0, A0), …, slot(n-1, An-1)]}
proof  = {v: 1, nonce, app, digest: slot(i, A)}
```

The nonce is a lowercase UUIDv4. The tool and application are distinct fields. Relabeling one approved object as another tool changes the preimage. Accounts places `fixedReadInputs` on the private boundary. `admetos_read_inputs` carries the same table to the gateway. The gateway may test for membership in the table because the hash binds both names. Accounts checks the exact indexed slot on exchange and signs `admetos_mcp.fixedInput`. The product verifies the audience, tool, method, actor, proof and `mcpCallDigest(params, receipt)` on the request it receives.

Admission is the conjunction of all existing gates and these new predicates. Assuming a trusted issuer and gateway, protected transport, unchanged product verification and standard digest collision resistance, adding the restriction cannot grant a new call. It only excludes argument choices. Checks on candidates and grouping retain their previous semantics. No check transfers decision authority to the model. No theorem here establishes the meaning of the product code, complete noninterference or general security.

With `n` selected names and `B` total input bytes, setup adds bounded parse and hash work plus sorting the names and object keys. Each value tree has at most 128 nodes, branching at most 32 and depth at most five below the argument root. The resulting table has at most twelve 71-byte ASCII hash strings, one nonce and fixed JSON punctuation. Per call the gateway scans at most twelve fixed-size hashes. The product rechecks one slot and one call with no extra request. The downstream fixed-argument token contains no other product’s approval table.

## Literal compatibility

The [parser](../../packages/contracts/src/mcp-read-inputs.ts) permits JSON object parameters with simple ASCII field names, booleans, null, safe integers, NFC strings and arrays. The user submission must round-trip through JSON.stringify after removing JSON whitespace outside quoted strings. This excludes duplicate keys, noncanonical escapes, fractional numbers, exponent notation, negative zero and rounded integers. Use strings for larger identifiers when the product accepts them. Invisible controls, private-use or unassigned characters and line separators are refused. Field-name and credential-prefix checks are defense in depth. They cannot classify arbitrary secrets.

The trusted downstream route emits the compact form again with the gateway's protocol metadata, one positive numeric request ID and the decision receipt header. The purpose-bound permit is accepted only on `tools/call`. Use a separate listing permit. Never put raw approval files in telemetry. The user, approved host, ingress, Accounts setup handler, policy according to its contract, gateway and product may process sensitive data at their respective steps. Keep all in the reviewed data-handling boundary.

## Change and recovery

A disabled editor, unknown field or missing confirmation cannot change an existing approval. Revocation and replacement are the supported path. A new key has a new nonce. Stale commitments, wrong receipt, unknown client type, changed selector, invalid shape and absent live authority stop use. Independent group members can still fail after admission, including after a grant is spent. Reconcile remaining grants and outcomes before considering another request.
