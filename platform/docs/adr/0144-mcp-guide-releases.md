# 0144 Reproduce product instructions against a specific release

Branch decision, 27 December 2026. Extends [product guides](0135-mcp-product-guides.md) and [signed discovery evidence](0096-mcp-listing-record.md).

A change in one product's wire schema can leave a skill looking current. A provider can also supply persuasive text in a perfectly valid tool description. Preserve human control of the workflow and make the review depend on the exact listing, including changes that never appear in the Markdown.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D338 | Give the product team an offline generator for a new file and the operator a separate reproduction check. Use the same compiler in the inventory, signed discovery fixture and packaged library. | A product team can prepare an addition without a platform account. An operator still needs a trusted review ID and independent evidence from the product handler. |
| D339 | Require human-written instructions. Accept a deliberately limited front matter format and exact product skill name. Check code-formatted tool references against the gateway and product. Project only reviewed policy fields. | No provider description, prompt, arbitrary schema, hostname, URL or example result becomes an instruction through the compiler. Manual review still owns language, safety, scope and correctness. |
| D340 | Fit the whole workflow plus a complete table within 16 KiB. If needed, combine names with identical displayed columns, then try an explicitly labeled count summary with live discovery directions. Otherwise stop. | Preserve every row or none. The summary omits tool details. Grouping loses no displayed column information but says nothing about interchangeable semantics. |
| D341 | Bind the app, registered authority, complete listing digest, tool count, layout, byte size and exact UTF-8 digest into one versioned review ID. Include it in the signed discovery fixture's tracked evidence. | Changes to definitions or authority invalidate prior review even when the guide bytes match. The ID is a content commitment. It establishes neither signer identity nor authorization. |
| D342 | Read the optional guide list from the reviewed discovery record. Check the pin before rendering, installing, or embedding the selected product files. Keep the shared skills and release engineering skills separate. Embed only the registry fields used by the offline builder. | Adding a reviewed product needs no client-specific code or second manual allowlist. A new manifest, request, install, product response or source directory cannot add a guide on its own. |
| D343 | Follow the [Agent Skills name rules](https://agentskills.io/specification). Keep the exact app slug including its hyphens. Decline an optional guide if that slug contains consecutive hyphens. | The platform permits more names than portable Agent Skills. Normalizing a name can create an alias or collision. The common guides and authenticated calls remain available for such apps. |
| D344 | Keep the live template description bounded as the directory grows and serve only literal, prebuilt addresses. Keep the host's independent server and digest check. | Above 300 bytes of ASCII slugs the directory advertises the count. The host can choose from a trusted release index. The Worker bundle still grows with each reviewed file. |
| D345 | Offer the same offline compiler after a full listing or a read-only pilot passes static checks. Derive the inputs from the selected candidate and its exact listing. | Product owners see the scope of their draft. A pilot excludes deferred tools. An unsuccessful listing check offers no guide. |
| D346 | Display the draft as plain text. Forget the workflow, candidate, verification and file contents on any relevant edit, source replacement or failed build. | A workflow may be sensitive. No editor storage, Markdown execution or live connection is needed. Separately saved files remain under the operator's control. |
| D347 | Share `verifyMcpGuide` across the CLI, browser and Node library. Demand the original local evidence, separately chosen review ID and a byte comparison. | An independently recorded ID can detect a different listing even for the same file. No downloaded record, checked file or generated candidate can register a guide or activate a client profile. |

## Review model

Given a recorded registration `R` and order-independent complete listing digest `L`, build the exact file `B` using the [compiler](../../packages/conformance/src/mcp-guide.ts). Compute the review ID with `mcpDigest(["admetos.mcp-guide/v1", entry])`. The object `entry` contains `app`, `registeredBinding`, `listingDigest`, `tools`, `mode`, `size` and `digest`. The digest uses ordinary SHA-256 of `B`. Review evidence uses the platform canonical JSON operation. The [client-side check](../../integrations/mcp/guide-registry.mjs) independently serializes this fixed set of scalar keys in sorted order.

The local test issuer signs discovery traffic. The tracked JSON itself has no digital signature. Trust the controlled repository revision or an authenticated distribution and a separate release record. If an attacker can replace the compiler and the release at the same time, comparing the two provides no independent assurance. Protect branch review, CI, build provenance and distribution. Reproduce from another controlled environment.

The [offline review panel](../../integrations/mcp/console/guide.mjs) holds the current candidate inputs for the life of the candidate. The check itself makes a fresh copy of the received file and recompiles the guide before comparing. A comparison reports only a match or refusal. The reviewer is responsible for the independence and authenticity of the source of the ID.

For the eight reviewed guides, the compact registry uses 3,880 bytes of minified JSON, down from 22,015 for the full discovery record. The [builder](../../integrations/mcp/console/build.mjs) omits per-tool digests and case observations. Its test checks the retained review and release IDs and excludes every tool digest. The complete evidence remains in the release tree.

The projection costs one name sort and a linear pass over the emitted rows, plus up to three bounded layout attempts. Accepted manifests currently have at most 500 tools. Only the final file is added to the Worker. Large sets of products still require a Worker bundle budget and a staged load test. Individual customers may select fewer guides without changing server permissions.

See [operator steps](../specs/mcp-product-guide.md#optional-product-instructions) and [size and drift checks](../testing/mcp-evidence.md#product-guide-reproduction).
