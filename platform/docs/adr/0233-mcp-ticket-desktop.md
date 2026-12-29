# 0233 Ticketed desktop OAuth

29 December 2026. Extends [desktop OAuth](0132-mcp-oauth-hosts.md) and [ticket clients](0232-mcp-ticket-clients.md).

Some organizations require proof-bound personal sign-in and do not issue access keys. A generic stdio connector can open a session on an ordinary grant. A user may also approve several tools in Accounts and want a particular desktop to use just one. A local restriction can reduce what the desktop sends. The issuer, gateway, policy service and product still enforce the entire authorization chain.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1630 | Accept the explicit literal `requireTickets: true` on SDK sign-in. Keep registration independent. | The client can require a class of grant without choosing the user's consent. Invalid values fail before discovery. |
| D1631 | Check the verified issuer lineage after token, identity and proof checks and before releasing a session. Require the identical grant identifier on rotation. | Ordinary authorization, selected reusable reads and one-time reads can have identical OAuth scopes. Scope inspection alone cannot establish a ticket. |
| D1632 | Apply the shared exclusion of product-specific fields in the OAuth verifier, including empty or null values. | The resource and SDK must agree on the credential class. Only delegated credentials may carry a product selection, input commitment or product ticket. |
| D1633 | Attempt to revoke the refresh credential of an incompatible but verified sign-in. Report a distinct stage when the issuer cannot confirm cleanup. | This can add an issuer request on refusal. It cannot cancel other sessions or remove a saved consent. No protected method is sent. |
| D1634 | Build a dedicated desktop executable with `--profile ticketed`. Pin the issuer and gateway at build time and use a separate server label, registration name and profile format. | A launch argument or model request cannot select a different authority or change the role. The operator maintains a separate build. |
| D1635 | Retain local version negotiation for disposable SDK probes. Disclose only the protocol, the intended workflow and the sign-in requirement. | A protocol probe can finish without requesting consent. It gives no information about the signed-in user or the deployment. |
| D1636 | Require a fresh proof key and interactive authorization for each connected process. Request neither refresh nor a bearer fallback. | Background reconnection becomes a human decision. Closing the process does not replenish spent tickets. |
| D1637 | Allow a nonempty list of eligible read scopes on the core address. Refuse expanded addresses, repeated scopes, unknown or paid scopes, and the refresh scope. | The eligible set is the explicit contract set. Some eligible scopes have other uses, so server enforcement remains essential. |
| D1638 | Alternatively, take a personal `admetos.read-list/v1` file and derive the exact sorted scope union. Reject a mixture of file and scope flags. | A manual addition could silently widen the requested permissions. An incomplete file may require a new enrollment. |
| D1639 | Reuse the contract parser and canonical formatter. Restrict the input to a bounded private regular file with one link. | A list is sensitive metadata. The loader opens a single file descriptor, rejects changes in size and checks ownership and private modes where supported. |
| D1640 | Keep the canonical list in the owner-only profile. Send the issuer scopes during registration. Exclude read names, inputs and secrets from the command line. | The operator can inspect the launcher and file separately. Real arguments remain part of the Accounts decision and individual calls. |
| D1641 | Place a SHA-256 pin of the exact enrolled profile bytes in the local launcher. Recheck it at every startup before opening the browser or contacting the issuer. | Editing the workspace, issuer, client, redirect, gateway or names invalidates the original launch. Protect both files from replacement. |
| D1642 | Reconstruct the canonical profile and scope union even if the pin matches. Reject inconsistent files, extra fields, duplicate singleton options and other roles. | A correct digest cannot make an invalid profile coherent. Reformatting also changes the identity. |
| D1643 | Share one local request and metadata filter across the key and proof-bound hosts. Inject forwarding separately. | Both paths use the same live menu check, optional features and static guide. The policy never needs the OAuth proof key or refresh token. |
| D1644 | For a bound file, require every named search, describe or read target to belong to the local set. Check all members before forwarding a group. | An allowed member cannot pull in an omitted one. Core descriptions remain available independently. |
| D1645 | Suppress the inventory prompt and open-ended search when the local list is present. Tell the agent to supply exact names. | General discovery could disclose metadata for a different tool the user approved on the same OAuth connection. |
| D1646 | Carry a reviewed static copy of the ticket skill in the executable distribution and embed the same digest as the plugin release. | The user can inspect it independently. Loading a modified server resource stops the adapter. |
| D1647 | Use Accounts to control exact arguments, live authorization, required groups, spend and deadline. | An approved read list contains names and scopes only. A locally complete request can still fail at the issuer, gateway or product. |
| D1648 | Exercise the same registration through both official clients, including a second sign-in on the original approval, then simulate denial. | The probe should prompt no sign-in. A repeat sign-in shares the original deadline and ticket ledger. |
| D1649 | Enumerate the complete nonempty subset relation over eight names, plus all bounded single and group choices in that domain. Check launch integrity separately. | These finite controls give precise counts. They say nothing about approval of an input, product behavior, platform availability or a compromised machine. |

## Residual risks and withdrawal

A local operator or process that can replace the approved executable, launcher and profile can also replace the local checks. Keep a private, independently verified release. A direct HTTP client is outside these local restrictions. Require the [issuer minima and guarded menu](../runbooks/mcp.md#guarded-menu-rollout) across all reachable paths. Inspect existing consents before enabling access.

A mistaken approval can leave a valid issuer record even when this local host refuses it. Inspect and revoke it in Accounts. For withdrawal, stop the host, check in-flight requests, disconnect the client, revoke obsolete registrations, and remove the launcher and private profile. See the [desktop guide](../../integrations/mcp/README.md#guarded-desktop-oauth) and [tests](../testing/mcp-evidence.md#desktop-ticket-authorization).
