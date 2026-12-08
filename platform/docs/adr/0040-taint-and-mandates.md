# 0040 Taint as a policy fact, and the first slice of mandates

Status: accepted (2026-12-08). Amends ADR 0031: decisions 1, 3, 5 and 6 are accepted for the slice described here, with the gaps below closed; decisions 8 and 9 are accepted as amended in "Since" below; decision 4 and the calendar window remain proposed. Reads `ToolPolicyDeclaration.output`, which ADR 0031 added with nothing reading it.

## Context

An agent that reads an inbox, a web page or a ticket a customer wrote is reading text someone outside the workspace chose. That text can tell the agent to send an email, delete a record or hand over a key, and the agent may do it: the floor (ADR 0025) judges each call on its own declaration and never knew what the agent had just read. Every tool already says whether its output is `trusted` or `untrusted` (ADR 0031, absent counts as untrusted), so the gateway knows exactly when a principal has been handed outside content.

The obvious answer, holding every external call after any untrusted read, collides with the work mandates exist for: an outreach agent reads a reply and then sends the next email. The two have to land together, or the taint rule turns into the approval flood ADR 0031 was written to end.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **The gateway labels the caller when it returns untrusted output.** When a forwarded call's tool is declared `output: "untrusted"` (or declares nothing), the gateway records a label `{since, app, tool}` for the caller before returning the answer. It does so for an error answer too, since an error can carry the same text. If the label cannot be recorded, the answer is withheld and the caller is told the call ran but its answer was withheld; the call is not repeated (ADR 0038). | The interface is the only party that saw the content go by and cannot be talked out of it. An answer that reaches the model without a label is exactly the hole this closes. |
| 2 | **The label is keyed by the principal chain, not the MCP session.** Org, principal kind and id, and the delegation chain. **Amends 0031**: "per session" in the brief would let a caller drop the label by opening a new session. Labels live in a Durable Object (`TaintLabelStore`, binding `TAINT`), keep the newer label, and are kept for 24 hours. | Sessions are cheap to the caller; the principal is not. |
| 3 | **Nobody but the gateway sets it.** The label is not an argument, not `_meta`, not a header; nothing a model or caller sends is read into it. The gateway sends it in `context.taint` on the policy request; Govern reads the window. | A label the tainted party can clear is decoration. |
| 4 | **The window is 15 minutes by default, per org in Govern** (`workspaces.admetos_taint_window_seconds`, 60 to 86 400). A label in the future counts as tainted. | Govern owns org policy; the gateway only reports when the label was set. |
| 5 | **The fact is `taint.untrusted_input`.** In the window, an agent-driven call that is `external` or `destructive`, or whose areas include `auth` or `secrets`, gets an obligation of one person's approval, the requester excluded, unless a mandate covers it. The gateway cannot read the label: the call is refused (`POLICY_UNAVAILABLE`), not allowed. Reads and reversible writes are untouched. | The calls an injected instruction is after. One person is enough: the question is "did a person mean this", not separation of duties. |
| 6 | **A mandate is named by the caller, in `_meta["com.admetos/mandate"]`** (or `mandate` on `admetos_call`), and sent as `context.mandate`. **Closes a 0031 gap**: 0031 said the gateway names it but not where it learns which one. A malformed id is refused with -32602. | The agent knows which envelope it is working under; the gateway only passes it on, and Govern checks it all. |
| 7 | **A mandate is applied only when the call is then allowed.** Govern decides with the mandate; if the answer is allow, budget is consumed in one update against named CHECKs and the receipt names the mandate (`mandate.applied`). Otherwise the call is decided as if no mandate were named, and when the mandate was the reason (expired, revoked, out of budget, wrong agent or version, constraints not met) the reason `mandate.unusable` names the failed limits. A lost race reloads the mandate and decides again; if it would still apply, Govern answers 503. | A held or denied call never spends budget, and nothing is ever partly allowed (0031 decision 7). |
| 8 | **A mandate lifts exactly two rules**: `floor.irreversible_two_agents` and `taint.untrusted_input`. Never for an `auth` or `secrets` tool, never `floor.agent_production_write` or a sensitive-approval rule, never an org policy. A held call is not lifted later by a mandate granted after it. | 0031 decision 6, unchanged, plus the taint rule, which is the reason to accept both now. |
| 9 | **Slice 1 holds less than 0031.** No calendar `window` (a grant naming one is refused). No `credits` budget, so a `billing` tool is never covered (limit `billing`) until credits are metered. Grants are made through Govern's API by a person who is an owner or admin of the workspace (`POST /api/v1/mandates`, revoke at `/api/v1/mandates/<id>/revoke`); an API key cannot grant. The agent's version is its `provider/model`, recorded at grant. A call naming a mandate is never served from the decision cache (`maxAgeSeconds: 0`). | The smallest mandate store that is safe: scoped grant, expiry, revocation, atomic budget. The waitpoint grant of 0031 decision 4 and its events come next. |

## Rejected

- **A label the model can clear by summarising** ("I have read it, it is safe"). The model is the party being steered.
- **Holding every call after an untrusted read.** Reads and reversible writes are how an agent works out what to do; holding them makes the rule unusable and teaches people to turn it off.
- **Keying the label by MCP session.** See decision 2.
- **Taint by content inspection.** Classifiers can be talked past; a declaration cannot.

## Consequences

- Contracts: `FLOOR_RULES.untrustedInput`, `TaintLabel`, `isTainted`, `taintReaches`, `MandateId`, `MANDATE_META`, `floorRules(req, {tainted, mandate})`, and `mandates.ts` (`Mandate`, `MandateGrant`, `mandateProblems`).
- Gateway: `taint.ts` (memory and Durable Object stores), the label in the decision cache key, `wrangler.toml` migration v3.
- Govern: the Cedar floor gains `context.tainted` and `context.mandate`; `admetos_mandates` with named CHECKs; the routes above.
- Conformance kit 0.4.2 adds `policy.untrusted-output-declared`: a tool that says it reaches the open world (`openWorldHint`) may not declare its output `trusted`.
- Every product whose tools read outside content and leaves `output` undeclared now taints its callers. That is the intended default; a product that knows a tool's output is its own declares it `trusted`.

## Since

- **Mandate events (0031 decision 8), 2026-12-08.** Govern publishes `com.admetos.govern.mandate.granted`, `.revoked` and `.exhausted` (`MANDATE_EVENT_TYPES`), subject `mandateUrn(id)`, data `MandateEventData`: the mandate, agent, app and tool ids, the budget and what it has used, the expiry, and on `revoked` the `reason` (`revoked` or `version_changed`), on `exhausted` the `limits` reached. Never the constraints, the purpose or who granted it; the schema is strict so a field carrying them is refused. Narrower than 0031 asked: `.requested` and `.expired` are not published, because nothing requests a mandate yet and an expiry is in every event already. Each event is a state of the mandate's row, recorded by the statement that makes it (the grant, the revocation, the use that reached a limit); Govern publishes what is recorded and not yet published right after the change and from its events cron, and the event id is derived from the mandate, so a retry publishes once. `exhausted` is published once per mandate, for the first limit reached. The card is `{is: "document"}`; the manifest declares the `mandate` kind.
- **A new version voids its mandates (0031 decision 9), 2026-12-08.** When an agent's provider or model changes in Govern, a trigger on Govern's `agents` table revokes every mandate the agent holds in the same statement, with reason `version_changed`, and `mandate.revoked` is published with that reason. A trigger rather than application code, so every writer of agents revokes. Govern's agent versions are still `provider/model`; a prompt change is not a version until Govern versions prompts.

## Follow-ups

Waitpoint grants (0031 decision 4), credits metering and with it billing coverage, the calendar window, and taint for people acting through MCP clients (the rule today applies to agent-driven calls).
