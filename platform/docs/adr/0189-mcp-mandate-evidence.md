# 0189 Require evidence of a consumed mandate

29 December 2026. Tightens [the gateway minimum](0188-mcp-policy-floor.md) using the current [mandate rules](0040-taint-and-mandates.md). See [the service contract](../specs/mcp-gateway.md#taint-labels-and-mandates) and [the finite check](../testing/mcp-evidence.md#independent-policy-check).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D906 | Treat a caller's mandate ID as a claim only. | Knowing an identifier establishes no authority or remaining budget. |
| D907 | Limit possible application to a verified agent identity and role. | A delegated person can be subject to agent rules. The mandate still belongs to one agent. |
| D908 | Share the action exclusions with `mandateProblems`. | Production changes, credential areas and billing remain ineligible. Future credit metering will require an explicit contract update. |
| D909 | Require exactly one `mandate.applied` reason to lift a rule. | The authenticated service attests to consumption. No parsing of free text or inference from a missing obligation. |
| D910 | Reject contradictory or unrequested application evidence and application on a hold or denial. | The gateway cannot safely repair an inconsistent receipt. A consumed authorization may need reconciliation even if delivery never started. |
| D911 | Check the full minimum without any lift for decisions without evidence. | A bare allow remains possible when no mandatory rule needs lifting. |
| D912 | Keep the sensitive-area and production rules and all user-selected approval requirements. | Mandates can lift only the irreversible-action and untrusted-input requirements specified by the shared policy. |
| D913 | Require `maxAgeSeconds` equal to zero on every enterprise answer to a named mandate. | A service that invites reuse disagrees with the spending protocol. Check staging compatibility before rollout. |
| D914 | Skip the optional in-process decision cache for mandates and approval checks in both directions. | Offline callers also need one live answer per use. Ordinary cached answers cannot cross the boundary. |
| D915 | Reject a mandate combined with a mandatory Accounts vote before asking the service to spend it. | Govern cannot see the extra minimum when it makes its initial decision. A mandatory hold cannot use a grant. |
| D916 | Check the conflict in an inline preview and again on submission. Have the SDK check an opaque preview locally. | A private commitment hides the claim from the gateway until dispatch. The original proposal stays intact. |
| D917 | Leave the mandate out of approval rechecks. Keep the original operation and commitment bindings. | Approval can complete only with currently valid evidence. A grant obtained after the hold cannot replace ballots or spend another unit. |
| D918 | Keep grant creation, revocation, model versions, counters, constraints and expiry authoritative in Govern. | The gateway can establish necessary conditions only. It cannot prove an actual spend, undo it or tell whether a lost reply consumed a unit. |
| D919 | Check the full finite matrix against the independent eligibility and spending conditions and exercise actual agent-shaped calls. | Detect changes to the proof boundary, including excessive restrictions on valid calls. This covers a fixed set of requests and simulated services. |
