# 0201 Require single-use tickets on selected product reads

29 December 2026. See the [release procedure](../specs/mcp-product-guide.md#require-read-tickets), [key form](../specs/mcp-permissions.md#when-a-product-requires-a-ticket), [adapter exercise](../specs/mcp-local.md#test-ticketed-adapters) and [checks](../testing/mcp-evidence.md#product-ticket-minimum).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1089 | Give each eligible read an optional `readTicket` minimum. | Some records need replay protection even when other reads on the same service can use general credentials. |
| D1090 | Require the current stateless protocol, explicit access across the product and a read eligible for selection. | Excludes paid, secret and credential operations, writes and grants that cannot be reliably narrowed. |
| D1091 | A personal limited key or a one-ticket-per-tool agent run can meet `single-use`. | Limits issuance separately from consumption. An ordinary OAuth connection, an unmetered key and a general agent cannot obtain these reads. |
| D1092 | `fixed-single-use` additionally requires the original argument proof. | Protects record selection. One fixed argument approval alone cannot prevent reuse. |
| D1093 | Preserve the stronger of the installed and published minimum. | A rollback cannot remove a pinned requirement. Changing a guarded read into an action or the reverse blocks it pending review. |
| D1094 | Keep separate account projections for choosing a future credential and authorizing a current one. | Editors can prepare a narrow key. Live discovery and exchange never call the future-credential projection. |
| D1095 | Check a proposed fixed key with its actual digest, end time, grant limit and argument commitments. | A deficient selection fails before confirmation. No preview or partial grant silently drops inaccessible tools. |
| D1096 | Filter again at the private issuer and reject inconsistent gateway grants before using a listing cache. | Directory drift or a stale credential cannot supply the missing ticket class. |
| D1097 | Bind the entire registered ticket policy to the signed listing namespace when any read needs a ticket. | Old readers disagree safely. A change to one minimum temporarily interrupts the product's entire listing, including narrow selections. |
| D1098 | Store each minimum independently in the operator definition record. | A policy change alters the reviewed release even if wire schemas stay identical. |
| D1099 | Verify signed ticket and proof at the service before local authorization, then claim the ticket after authorization. | Weak grants cannot reach the ACL. Competing valid presentations may check access, but only the committed winner enters a handler. |
| D1100 | Require a redemption store at guarded SDK startup. Guarded `productAdapter` deployments require gateway delegation for listing and invocation. | Avoid accepting calls on an unprepared replica. Install the durable writer before activating the registration. |
| D1101 | Default new offline console pilots to single use with exact arguments. Keep CLI selection explicit and leave access choices empty. | A person sees the compatibility and storage requirements before export. No existing product or grant changes automatically. |
| D1102 | Record the minimum in the worksheet, generated references and reproduction evidence. | Approvers can distinguish two pilots with the same names and permissions. Editing the candidate clears earlier guide checks. |
| D1103 | Verify weaker signed calls and replay separately from domain revocation in the fixture issuer. | Tests the admission boundary even when a live issuer would never mint the weaker call. Synthetic replay state is insufficient evidence of durability. |
| D1104 | Race two readers through independent SQLite connections, lose a commit acknowledgment and reopen on a third connection. | Exercises duplicate delivery and uncertain outcomes without a production credential, network or business payload. |
| D1105 | Keep customer ACL evidence and infrastructure failover as release requirements. | Local agreement cannot establish the consistency of an operator's store, the safety of a restored backup or the current state of a production link. |

## Invariant

For an eligible read, let each requirement be a set of checks. The three possible values are ∅, {unique ticket}, and {unique ticket, fixed arguments}. The required set is the union of the installed and registered sets. This join is the **least** set containing both, so no weaker requirement can satisfy both policies. The effective class is independent of order and repeated constraints. Admission requires that verified evidence contain every required check, in addition to every existing scope, role, credential, policy and product condition. Issuers compare the credential profile. Products independently check signed evidence on the actual request.

There are three distinguishable requirements. The empty evidence set distinguishes the first from the other two. A ticket without an argument commitment distinguishes the latter two. Any lossless fixed-width representation needs at least two bits per independent setting. The manifest uses readable strings to avoid coupling releases to a bit layout.

For a valid ticket `t`, the shared writer has at most one successful committed transition from absent to spent while the ticket can be presented. Handler entry implies that transition. A deadline, lost acknowledgment, failed ACL or unavailable writer can yield **zero** entries. Each new ticket has its own identity. An issuer limit of `L` therefore bounds entries from one key by `L` under the assumptions in the [redemption contract](0175-mcp-redemptions.md#invariant). This bound says nothing about bytes, record count or repeated fresh keys. Native routes outside the SDK require separate product controls.
