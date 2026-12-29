# 0232 Personal ticket clients

29 December 2026. Follows [the guarded menu](0231-mcp-personal-ticket-menu.md) and [installation by role](0230-mcp-skill-installation.md).

The shared package includes seven skills covering discovery, records, changes and recovery. A host that should check and spend personal tickets needs much less context. It can also retain tool descriptions after switching credentials. Package selection, authenticated menu checks and enforceable grant restrictions have different jobs.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1610 | Add `--profile ticketed` to the common renderer. Keep `standard` as the default. | All hosts and the offline page share the same role choice. A build must opt in explicitly. |
| D1611 | Reuse the workspace address with the core surface. Reject expanded addresses when packaging this role. | One resource identifier works with the existing OAuth and proof checks. A third route would add another audience and client configuration. |
| D1612 | Name the separate plugin and server `admetos-tickets`. Use `admetos_tickets` as the API label. | Host caches and operators need to distinguish similarly named installations. These labels confer no permissions. |
| D1613 | Ship precisely the personal ticket skill in every profile and release entry. Omit shared workflow recipes and all app guides. | Instructions to make changes, use a different mode or recover an ordinary action are inappropriate on this connection. |
| D1614 | Reject a product selection, private set or fingerprint for this role. Check the rendered inventory again before adding a private set. | A previously verified file or an address shared between profiles cannot widen the guide set. |
| D1615 | Scope the ChatGPT manifest to Read and the dedicated onboarding skill. Retain exact DCR, server and issuer settings. | Provider approval and workspace registration remain external checks. A declared capability does not constrain an OAuth grant. |
| D1616 | Retain Claude and Cursor layouts, including both Grok entry points, and a minimal Agent Plugins 1.0 profile. | Compatible host parsers need their own filenames. Every server still checks the individual principal. |
| D1617 | Set positive tool lists for Codex and Gemini CLI. Keep Gemini confirmations on. | A client can further narrow a reviewed list. It may refresh, ignore or cache configuration independently. |
| D1618 | Let the trusted xAI adapter request a distinct nonempty subset of the four tools, defaulting to search and describe. | Result reads need an explicit host choice. Never expose the returned object, which includes the key, to model input or logs. |
| D1619 | Require the operator to enforce one-time OAuth or per-tool keys for dedicated installations. Block unused credential classes. | A host connecting directly to the resource can see an ordinary menu with a broader credential. Existing grants require review during rollout. |
| D1620 | For local key clients, reuse the bounded stdio framing, numeric and string correlations, credential filter, timeout and no-redirect fetch. | A small local policy interposes before forwarding a call. It adds no token service, browser listener or durable key store. |
| D1621 | Require an unpaged, live four-tool menu on this process before forwarding calls. Suspend calls while rechecking. | A preloaded client cache cannot prime the adapter. The client must send `tools/list` even when it knows the names. |
| D1622 | Check the exact role names, read-only annotations, guard fields, group width, discovery effect and describe inputs. Check optional features independently. | Older configurations without grouped grants can continue using ordinary guarded reads. Never silently emulate a missing whole-group debit. |
| D1623 | Locally deny unsupported methods, direct names, unguarded wrappers, duplicate group members and forwarded notifications. | The model cannot activate a change path through this adapter. The gateway validates the current guard value and full input policy on every dispatch. |
| D1624 | Allow the one inventory prompt and the release-pinned skill resource. Remove interactive viewer metadata in the local adapter. | An ordinary local client has no need for another renderer or resource loader. Direct HTTP clients can negotiate the optional search page. |
| D1625 | Check discovery and resource responses separately up to 96 KiB. Require proper correlation, UTF-8, media type, size and the actual skill digest. Stop on disagreement. | Current static metadata fits inside this limit. Future growth requires review of both ends. No skill is trusted solely because the server lists it. |
| D1626 | Never replay an interrupted call. Require reconciliation of the ticket ledger before any new attempt. | A grant can be spent without a response. Local request checks cannot tell whether the product delivered a result. |
| D1627 | Use a distinct archive prefix and require independent profile selection during an exact rebuild. | The received ZIP supplies no verifier settings. Mixing the two packages at the same URL fails byte comparison. |
| D1628 | Clear and invalidate accepted and pending app guides when the personal role is selected. Compare all settings again after asynchronous work. | A previously selected file, restored form value or slow comparison cannot silently label a different package as approved. Switching back requires fresh selection. |
| D1629 | Exercise the released templates with both official TypeScript client generations, controlled inconsistencies and an independent offline packer. | These checks can demonstrate protocol and package compatibility in the fixtures. Each actual client, registration, token mode and deployment still needs acceptance testing. |

## Operations

Use the [build instructions](../../integrations/mcp/README.md#personal-ticket-clients) and [ticket rollout](../runbooks/mcp.md#guarded-menu-rollout). For rollback first stop the client and reconcile in-flight calls. Revoke the credential where necessary, remove the installation, clear host metadata and validate a replacement against an independently approved target. Reverting an installation never refunds a ticket.

The [local evidence](../testing/mcp-evidence.md#personal-ticket-clients) covers specific menus and protocol versions. A compromised build, resource server or provider is outside this compatibility check. Control distribution, issuer trust, endpoint ownership and data handling independently.
