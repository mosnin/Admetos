# 0162 Guarded read groups

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D512 | Expose an optional `admetos_read_group` enterprise tool as the eleventh core entry. | A single typed call amortizes host and directory work. Old hosts can keep using separate reads. The default list grows by one definition. |
| D513 | Accept two or three distinct, canonical product reads for one caller, workspace and input source. | The width matches the SDK concurrency cap. Wider plans, dependencies, distinct sources and multiple queries to the same tool stay separate. |
| D514 | Require a previous condition per member. Compare every condition against fresh metadata before policy. | A single mismatch stops the group. Hosts must keep a private, complete version 2 check and review the inputs. |
| D515 | Use the direct tool path exclusively. Reject nested routing, operation keys, mandates and credential acceptance. | One path accounts for the full width. Product reads with conflicting reserved argument names need another path. |
| D516 | Charge the full group width against both rate limits before discovery. | Consolidation preserves per-action quotas. A later refusal can still consume the budget. |
| D517 | Share one live directory lookup and one wave of selected listings. Bypass retained catalog entries. | Multiple reads from a product can share listing work. Every selected product still sees a separate scoped listing request. |
| D518 | Check names and required keys at the gateway, retain product validation and object checks. | A stale interface stops admission. A bad value or late change in record access can still cause a partial result. |
| D519 | Apply shared provenance before requesting any decisions. | A failed label write stops the group. Downstream policy can see a label even when all actions stop. |
| D520 | Require all policy decisions to allow, with distinct valid receipts. Never create an approval through this path. | A denial, missing receipt or ambiguity prevents dispatch of every member. Decision audits can exist without product activity. |
| D521 | Exchange and dispatch each allowed member independently, with no automatic fallback. | A late loss of authority can affect one member. The host may see partial or uncertain delivery. The operation has no transaction or replay guarantee. |
| D522 | Return ordered outcomes linked to a digest of the validated request. Keep receipts on the rows. | A host can detect a wrong response, order or input. The digest is deterministic, private and conveys no authority. A receipt proves a decision only. |
| D523 | Limit each member to 64 KiB of arguments, 128 KiB of product reply and 32 KiB of delivered JSON. | Resource limits stay deterministic regardless of completion order. A large result can be omitted. |
| D524 | Allow at most 256 text blocks per outcome and 48 nested containers in a product object. Exclude resource links, control metadata and error bodies. | This bounds representation and avoids promoting product data into host controls. File and rich-media requests stay separate. |
| D525 | Carry exact labels on successful untrusted outputs and the newest label at the top level. | A generic host sees provenance and a structured host can track every member. Losing a required label prevents delivery. |
| D526 | Mark incomplete results as tool errors. Distinguish refusal, product error, omission and uncertainty. | Ordinary clients receive a failure signal. Hosts must read each outcome before making claims or considering a further request. |
| D527 | Mirror structured results as text by default. Allow structured clients to request summary text with version 1 metadata. | Text-only clients can see results. The SDK avoids paying twice for encoded content. Compact clients must retain structured data. |
| D528 | Make the SDK copy the reviewed inputs before async work and validate the digest, conditions, receipts, labels and order. | This prevents later mutations from changing the reviewed plan. A mismatched envelope leaves the result unconfirmed. |
| D529 | Gate the optimization on admission and delivery tests, mixed-tenant local Worker trials and paired measurements. | Grouping can save time and bytes on small reads. Tail regressions, cost, consent, independent inputs and host capability keep the choice explicit. |

[Protocol and host responsibilities](../specs/mcp-gateway.md#run-a-guarded-read-group) · [Evidence and limits](../testing/mcp-evidence.md#guarded-read-groups) · [Quota model](0161-mcp-persistent-quota.md)
