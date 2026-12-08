# 0032 Compensations and undo: every write says how it is taken back

Status: proposed (2026-12-08). Extends ADR 0025 (tool declarations) and follows the pattern of ADR 0022 (reversals as compensating lines). The declaration half of decision 1 (`compensation` and `observe` in `ToolPolicyDeclaration`) is in the contracts already and read by nothing; the rest waits for acceptance.

## Context

Of the 472 tools declared across six manifests, 200 are writes. A write is not gated by the floor (correctly: most writes are reversible), but "reversible" is an assumption nothing records. No declaration says how a write is reversed, the gateway keeps no journal of what an agent changed, and there is no way to take back "everything agent X did since 14:00". When an agent goes wrong at machine speed (120 calls a minute is the rate limit, ADR 0023), recovery is a person reading audit logs product by product and fixing records by hand.

The pieces exist in parts. Billing reverses a ledger line with a new line that names it, bounded so it can never give back more than it moved (ADR 0022). Company OS declares `document_revert`, `merge_revert` and `dataset_row_revert`, forward operations that undo, but labels them `destructive`. Operate keeps page revisions and restores as an ordinary edit. The gateway already holds every call's receipt and trace id. What is missing is the link from a call to the call that takes it back, and one place that can run those in order.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **A tool declaration may say how a call is taken back, and how its record is observed.** `compensation` is `"none"` (it cannot be), `"manual"` (a person must), or `{tool, arguments}`: a tool of the same app, with each of its parameters mapped to a JSON pointer into the original call's arguments or result (`{"id": "/result/id"}`, `{"revision": "/result/previousRevision"}`). `observe` is the same shape naming a `read` tool that returns the record's current version. A declaration without `compensation` is non-compensable. Neither appears on a read. | The app is the only party that knows how its records are taken back. Pointers into the arguments and result mean the gateway can build the compensating call without understanding the app. Saying `none` or `manual` outright is what lets the undo report be exact (decision 6). |
| 2 | **A new effect, `compensate`.** A tool declared `compensate` is evaluated as a `write`, never irreversible, whatever it deletes, and may only be called with a journal reference (decision 4) or by a person. Company OS's revert tools are relabelled `compensate`. Until this is accepted, an inverse tool is a `write` or `destructive` tool of the same manifest, never a read or an external tool. | Taking an agent's work back must never need the two-principal approval that the work itself did not need; otherwise undo is slower than harm. Restricting who may call it stops `compensate` being a back door to deletion. |
| 3 | **The gateway keeps an action journal.** For every allowed call by an agent or through an agent hop whose tool declares a compensation, the gateway writes a journal entry (a Durable Object per agent per UTC day, the same storage pattern as `HeldCallStore`): trace id, receipt id, app, tool, the compensating call fully built from the pointers, the observed version before the call (if `observe` is declared), and the time. Arguments are kept only as the compensating call needs them, at most 16 KiB; larger entries are recorded as non-compensable. Entries are kept 30 days. | The journal is what makes undo a query rather than an investigation. Building the compensating call at the time of the original call is what makes it correct later, when the result is gone from memory. |
| 4 | **`admetos_undo` is a core tool**, with one of `{call: traceId}`, `{trace: traceId}` (every call in that trace, which ADR 0029 makes span products), or `{agent, since}`. It runs compensations newest first. Each compensating call goes through policy like any call (it is a `write`), its receipt names the journal entry, and it is claimed exactly once (journal entry from `recorded` to `compensating` atomically, the way ADR 0026 claims a run). It may be called by a person with `org:admin`, by the agent's owner, or by an org policy (a Cedar rule on a breach, such as a budget's shadow meter tripping). | One verb for the moment that matters most. Running through policy keeps a compromised undo from being a privilege escalation. |
| 5 | **Undo never overwrites later work.** Before compensating, the gateway calls `observe`; if the record's version is not the one the journal recorded after the call, the entry is reported `conflict` with both versions and skipped. Nothing is merged. | A person who edited the record after the agent did must not lose their edit to an undo of the agent. A reported conflict is a smaller harm than a silent overwrite. |
| 6 | **What cannot be taken back is said plainly.** Undo over a range returns, for every call in it, `compensated`, `conflict`, `failed` or `cannot_be_taken_back`, and for the last group the tool, the effect and the targets (from `target` declarations). External and destructive calls without a compensation, and calls declared `none` or `manual`, are always in that group. | The worst recovery is the one that reports success. The list of what remains is the person's work queue, and it is exact. |
| 7 | **Event**: `com.admetos.mcp.call.compensated`, with `subject` the compensated record's URN when declared, `causationid` the original call's event if one was published, the journal entry and the outcome. Products may also publish their own events for the compensating write; ADR 0024 lineage ties them. | Every product that reacted to the original write can react to its reversal, through the bus that already carries lineage. |
| 8 | **Conformance proves it.** For each tool declaring a compensation, the conformance kit runs call, observe, compensate, observe against the app's sandbox and fails unless the final observation equals the first. | A declared compensation that does not restore the record is worse than none, because the console will count it as recoverable. |

**Amended (2026-12-08), decisions 1 and 4: an inverse runs as the caller.** A compensating call runs as the principal that made the original call, and as no one else; it is never run as the gateway, the app or an admin. One declaration covers every principal the app serves the tool to, and an app may serve the inverse to some of them only (Operate serves `create_task` to agents and to people, `delete_task` to agents only). For a principal the app does not serve the inverse tool to (what the app's `tools/list` answers that principal), the step is `manual`: undo reports it in decision 6's last group, and the autonomy meters do not count it as compensable. The rule is `compensationFor` in `@admetos/contracts`, applied by the gateway's meters today and by the journal (decision 3) once it is built. Running the inverse as someone with more reach would make undo a way around what the app chose to serve that principal, the escalation decision 4 rules out.

## Rejected

- **Snapshots of app data by the platform.** The platform would hold every customer's records; ADR 0002's boundary and ADR 0020's data rights both say no.
- **Generic "inverse" inference** from effect and arguments. Wrong in exactly the cases that matter (merges, sends, side effects).
- **Undo inside each product.** Operate's page restore and Company OS's reverts already exist and none can take back a run that touched three products. The trace is the unit of harm, and only the gateway sees the whole trace.

## Consequences

- Contracts (in place since this ADR was proposed): `ToolCompensation`, `ToolCallTemplate`, `CallPointer`, `ToolPolicyDeclaration.compensation` and `.observe`. `manifestProblems` refuses an inverse or observing tool missing from `mcp.tools` or of the wrong effect. Pinning (ADR 0026) lets a compensation be dropped or given up (`none`, `manual`) at once, and holds a swap to another call or a changed observer for an org admin. Conformance kit 0.4.0 checks that every pointer under `/arguments` names an argument the tool takes and every mapped parameter is the inverse's own (`policy.declarations-match-tools`); decision 8's round trip waits for acceptance.
- Time to recover from an agent's bad run goes from hours of manual repair to one call for the share of writes that declare a compensation; that share is the number to grow and is reported per app in the console.
- Destructive tools that are really soft deletes can be redeclared as compensable writes, moving them out of the two-principal gate.
- Journal storage: about 2 KiB per compensable call; at 10,000 calls a day per org, about 20 MiB a day, 600 MiB per org over 30 days at worst.
- Products declare compensations tool by tool, starting with Operate's most used writes.

## Open risks

- A compensation can itself fail halfway across several records. Entries are per call, so a failure stops at one entry and is reported; a multi-record compensation should be one app-level tool that is atomic inside the app.
- Undo can be used to erase evidence. The original receipts are never touched; undo adds receipts, it does not remove any.

## Open questions

1. Whether an org policy may run undo automatically on a breach (this draft: yes, through policy, reported to admins at once) or only a person.
2. Journal retention: 30 days (this draft) or tied to the receipts' retention.
