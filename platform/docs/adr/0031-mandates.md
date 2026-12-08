# 0031 Mandates: approve an envelope once, not every call inside it

Status: proposed (2026-12-08). Depends on ADR 0030 only for the record shown at grant time. Would amend ADR 0025 decision 2. The declaration half of decision 2 (`facts` in `ToolPolicyDeclaration`) is in the contracts already and read by nothing; the rest waits for acceptance.

## Context

The floor (ADR 0025, `floorRules` in `packages/contracts/src/policy.ts`) gives every irreversible call an agent asks for an obligation of two distinct principals, and ADR 0026 made that obligation answerable: the gateway holds the call, Govern keeps the approval, people answer in Operate's Inbox. It works per call.

Across the six manifests, 71 tools are irreversible to an agent (29 destructive, 42 external), and most of the external ones are the repetitive work agents exist for: Scalar's outreach sends, Marketer's posts, Podium's texts and calls. An agent that sends 50 outreach emails a day under one campaign creates 50 approval tasks, each needing two people, each showing one recipient and one hash. People will either stop agents from doing the work or approve without reading. Both outcomes defeat the floor.

What a person can judge is the envelope: this agent, this tool, these recipients (a segment, a domain allowlist), this template, at most this many, until this date, for at most this much money. That is one decision a person can actually make well. Today there is no object to approve it as, and the policy request carries nothing a policy could check an envelope against: `action` holds the effect and the arguments' hash, never what the call is about (ADR 0025 decision 2).

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **A mandate is a contract type** (`Mandate` in `@admetos/contracts`, `version: 1`): `id` (`mnd_` plus 26 characters, URN `urn:admetos:govern:mandate:<id>`), `org`, `grantee` (one agent, and the agent version it was granted to), `app` and `tools` (one app, at least one tool), `constraints` (decision 3), `budget` (`calls`, `records`, `recipients`, `credits`; each optional, at least one set), `window` (calendar limits such as weekdays and hours, optional), `expiresAt` (at most 30 days), `purpose` (one line, shown to approvers and on every call it covers). | An envelope a person can read in one screen. Thirty days bounds how stale a decision can get; one agent and one app bound how far it can spread. |
| 2 | **Calls declare facts; the request carries them, to Govern only.** A tool's declaration may name `facts`: up to 8, each `{name, argument, type, values?}`, read from one top-level argument and typed `urn`, `id`, `domain`, `count`, `amount` or `enum` (an `enum` lists its values), such as `recipientDomain`, `templateId`, `segment`, `count`. No type is free text. The gateway extracts them and sends them in `action.facts`, each at most 256 bytes. Declared facts go to the decision point (Govern) and into the org's own receipts and audit, and nowhere else: never onto an event, never to another app. Anything a product wants kept private is not declared. This amends ADR 0025 decision 2, which sent only the hash. | A policy cannot check "only to these domains" without the domain. Declared, typed, bounded facts are the smallest move from "nothing" that makes an envelope checkable, and the app decides what leaves; the org decides nothing else sees it. |
| 3 | **Constraints are Cedar conditions over declared facts and the action**, such as `action.facts.recipientDomain in ["example.com", ...]`, `action.facts.templateId == "tpl_..."`, `action.facts.count <= 25`. Govern validates them against the tools' declared facts at request time; a constraint naming an undeclared fact is refused. | Cedar is already the engine (ADR 0025); constraints written in it can be analysed for which calls they admit, which is how decision 4 shows sampled calls. |
| 4 | **A mandate is requested by the agent (or a person for it) and granted through the waitpoint, with the same obligations a single call inside it would carry.** `admetos_mandate {request}` opens a Govern approval exactly like a held call (ADR 0026): an Operate Inbox task, answered by people only, requester and delegation chain excluded, distinct roles. The approver sees the purpose, the constraints in words, the budget, the expiry, the agent's record from ADR 0030 if any, and up to 10 recent calls by this agent that the mandate would have admitted (from the receipts store). | A mandate is not a way around the floor; it is the floor's obligation answered for a set of calls instead of one. Showing real calls the envelope admits is what makes the approval a judgment rather than a signature. |
| 5 | **The gateway names a mandate in the request; Govern consumes it atomically.** For a call by the grantee to a covered tool, the gateway puts `context.mandate` (the id) in the `PolicyRequest`. Govern checks the mandate is granted, unexpired, in window, the grantee and version match, the constraints hold for this request, and then consumes budget in one statement against counters with named CHECK constraints (`mandate_calls`, `mandate_records`, `mandate_recipients`, `mandate_credits`), the way billing guards budgets. Records and recipients are counted from the tool's declared `cardinality`. Only then does `floor.irreversible_two_agents` count as satisfied, and the receipt names the mandate. | Exactly the pattern that already keeps a wallet from going negative under concurrency. The receipt naming the mandate keeps every call attributable to the decision that allowed it. |
| 6 | **A mandate satisfies only the two-principal floor rule, and never for credentials.** It never covers a tool in the `auth` or `secrets` area, and never satisfies `floor.sensitive_human_approval` for them. It covers a `billing` tool only when `budget.credits` is set. It never lifts `floor.agent_production_write`. Org policies may require more but never less. | Mandates are for repetitive work, which is where approval volume is. Credentials and secrets are not repetitive work, and money only moves under a cap someone read. |
| 7 | **A call outside the envelope is held exactly as today.** A constraint failure, an exhausted budget, an expired mandate or a version change answers `require_approval` with the usual obligation, and the reason names which limit failed. Nothing is ever partially allowed. | The envelope is a fast path, not a new failure mode. The reason tells the agent whether to ask for a new mandate or for one call. |
| 8 | **Events**: `com.admetos.govern.mandate.requested`, `.granted`, `.exhausted` (a budget reached its limit), `.revoked` (by any org admin or by the approver, at once), `.expired`. Each carries the mandate's URN, the grantee, the app and tools, and the budget used; never constraint values or facts (they may name customers). Operate shows a granted mandate as a card with its use. | Revocation has to be one action and visible everywhere the agent works. |
| 9 | **A new agent version voids its mandates.** Govern's agent versions are the key; a model or prompt change publishes `.revoked` with reason `version_changed`. | The thing that was trusted is the thing that changed. |

## Rejected

- **Standing auto-approval by tool** ("this agent may always send email"). No bound on volume, recipients or time; it is the 200 unbounded write tools again, for external effects.
- **Mandates enforced by the product.** Nine product-local approval surfaces already exist and none composes; the choke point is the gateway and the record is Govern's.
- **Sending full arguments to Govern** to check constraints. Facts are declared and bounded; arguments may hold customer content Govern should not see.
- **Facts read by JSON pointer, typed `string` or `number`.** A pointer reaches into nested content the app did not mean to expose, and an untyped string is free text by another name. A fact names one top-level argument with a closed type; an app that needs a nested value exposes it as an argument.
- **Facts on events, for other apps to react to.** Facts are what an org shows its own policy; another app has no part in that.

## Consequences

- Contracts (in place since this ADR was proposed): `ToolFact`, `FACT_TYPES`, `ToolCardinality` and `ToolPolicyDeclaration.facts` and `.cardinality`. Pinning (ADR 0026) treats a fact added or changed as a loosening, because a fact is data leaving the gateway: it waits for an org admin, and until then only the facts the pin and the app agree on count. Conformance kit 0.4.0 checks that every fact names an argument the tool takes (`policy.declarations-match-tools`).
- Products add `facts` to the declarations of the tools mandates will cover, starting with the high-volume external ones (Scalar outreach, Marketer posts, Podium texts).
- `ToolPolicyDeclaration.output` (`trusted` or `untrusted`, absent counts as `untrusted`) lands with the same fields: whether a tool's result can carry content from outside the workspace. Nothing reads it yet; a later decision on agents reading untrusted content will.
- For a reference org sending 350 repetitive external calls a day, approvals go from 700 to a handful of mandate grants a week plus exceptions; the estimate depends on how much external work is repetitive, which is measured first.

## Open risks

- Approvers may grant wide envelopes. The approval screen shows the number of past calls the constraints admit and the budget in plain numbers; org policy can cap budgets and expiry.
- A fact the app extracts wrongly makes a constraint check the wrong thing. Facts are read by the gateway from arguments, not reported by the app at call time, and conformance checks the arguments exist.

## Open question

Maximum expiry: 30 days (this draft) or 7.
