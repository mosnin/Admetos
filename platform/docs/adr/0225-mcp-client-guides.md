# 0225 Reviewed product skills in private clients

29 December 2026. Accepted for [client packages](../../integrations/mcp/README.md#private-product-guides) 0.6.0. [The built-in registry](0144-mcp-guide-releases.md) has a separate publication path. The workspace release owner remains responsible for trusting operators, text, tenant and release.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1496 | Require [signed discovery and human instructions](../../packages/conformance/src/mcp-client-guide.ts) for the same reviewed product. | Unchecked descriptions from an app are unsuitable as agent instructions. The test factory runs in the owner's isolated environment. |
| D1497 | Snapshot the listing, manifest, supplied cases, factory reference and instructions before yielding. | Mid-review caller edits cannot substitute another input. The factory itself must be trusted. |
| D1498 | Require the complete reviewed listing and compare the app, registration, listing and tool count across checks. | A page with a cursor or a guide for a different schema cannot qualify. |
| D1499 | Publish only static text, identities, counts and a digest of the discovery report in an `admetos.client-guide/v1` file. | Each reviewer can reproduce the file. The factory, caller data, signing credentials, URLs and raw schemas stay with the owner. |
| D1500 | Use separate fingerprints for the guide, guide review, file and selection. | Reviewers can distinguish changed discovery evidence from changed text and a different destination. Digests convey no authority. |
| D1501 | Keep both `callsChecked` and `approved` false. | Discovery exercises list operations with test keys. A policy review, service acceptance and real operator approval remain necessary. |
| D1502 | Take one explicit app and independent file fingerprint per selection. Check each before parsing. | No directory scan, recursive include or selection by file content. Duplicate IDs, reserved names and shadowing of built-in guides fail. |
| D1503 | Read only bounded regular files with a single link. Compare identity, length and exact bytes. Use a trusted directory. | Reject symlinks, unexpected files and changed content. This does not isolate an operator from a compromised filesystem. |
| D1504 | Require canonical UTF-8, one final LF and exact field order and types. | One record has one byte representation. Generic JSON reformatters require a fresh export. |
| D1505 | Limit a selection to 12 independent guides, 16 KiB each as Markdown, 40 KiB per input and 512 KiB total. | Bounds fit the current private service limit with room for escaping and evidence. Revise limits with a measured rollout. |
| D1506 | Sort by product ID and bind the set to the exact server address, workspace, issuer and tool surface. | Seven packaging formats share one review. Switching to expanded tools needs a new set. |
| D1507 | Write only a new operator file with private permissions. Send the expected set fingerprint through separate authenticated change control. | A file and its own checksum cannot authenticate a publisher. The directory and final distribution need access control too. |
| D1508 | Share [one verifier](../../integrations/mcp/private-guides.mjs) across the command line and offline builder. | Fixed paths, digest checks and limits apply equally to both routes. No installer executes product code. |
| D1509 | Hold both ZIP actions until an incomplete private choice is checked or removed. Recheck at build time. | A pending or stale choice must never silently produce a different artifact. Ignore late reads after a change. |
| D1510 | Keep external skill text out of the DOM. Show only checked IDs and local status messages. | A chosen file cannot inject markup or turn into a network request. Human review of its agent instructions is still essential. |
| D1511 | Package the skills in each client and a local HTTP directory. Keep remote resources, server configuration, executable bridges and OAuth metadata unchanged. | Local distribution cannot add a remote resource, activate a product or change who can call a tool. |
| D1512 | Include an explicit notice, inventory, local index and recalculated file sums. | Offline operators can identify the exact selection and restrict who receives the ZIP. |
| D1513 | Compare a submitted ZIP byte for byte against a fresh local build from trusted inputs. | Never unpack, execute or infer settings from the received archive. |
| D1514 | Retest every nonempty subset of twelve products, all six mismatch dimensions, both private release variants and real browser actions. | [Evidence](../testing/mcp-evidence.md#private-client-guides) covers deterministic packaging and refusal. Product permissions, host acceptance and safe instruction content require separate validation. |

## Withdrawal

Disable the affected rights and service first. Withdraw the package from approved distribution, notify every holder and rebuild with a new reviewed selection. Removing a server grant cannot erase a downloaded guide. Retain the prior fingerprints and disposition with the release record.
