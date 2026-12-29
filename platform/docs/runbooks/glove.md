# Install and verify Glove

This checklist is for an Admetos operator installing the communications release. Follow the [product guide](https://docs.admetos.si/glove/quickstart) to set up a workspace. Use the [release evidence](https://github.com/mosnin/aidemo/blob/codex/glove-communications-20261226/docs/blueprint/verification.md) to tell an offline test from a production check.

## Establish identity first

1. Compare the pinned release's [manifest](https://github.com/mosnin/aidemo/blob/codex/glove-communications-20261226/public/.well-known/admetos-app.json) with the installation. Review each redirect, machine grant, event type and tool. Keep preview and production trust separate.
2. Register the reviewed confidential app in Accounts under `/operator/apps`. For production use issuer `https://admetos.si`, app ID `glove`, resource `urn:admetos:app:glove` and origin `https://www.glove.so`. Preserve the exact paths below. An apex redirect cannot stand in for a registered callback.
3. Set the per-environment secrets through the approved deployment stores. Follow the [identity guide](https://github.com/mosnin/aidemo/blob/codex/glove-communications-20261226/docs/admetos.md). Only the public session verification key goes to Convex. Keep the private signing key on the web server. Use separate keys for ingestion, the channel connection, graph, presenter and phone checks.
4. Check `/api/health?ready=1` and the in-app readiness page. A basic process health response alone does not establish trust. With a test member, complete sign-in, change organizations, confirm isolation, sign out and verify the old session is refused. Test a back-channel logout and a removed membership. Stop the rollout on any mismatch.

| Registration | Exact URL |
| --- | --- |
| Callback | `https://www.glove.so/api/auth/admetos/callback` |
| Post-logout | `https://www.glove.so/` |
| Back-channel logout | `https://www.glove.so/api/auth/admetos/backchannel-logout` |
| Direct MCP | `https://www.glove.so/api/mcp` |

## Verify separate grants

| Service | Check in the test organization | Stop condition |
| --- | --- | --- |
| Workspace MCP | Use the gateway address from Accounts. Verify its resource and issuer. Search for Glove, inspect the advertised schema and request one guide. Confirm a read-only connection cannot write. | Discovery identifies a different product, an absent installation or an unexpected scope. |
| Direct MCP | Use [agent setup](https://docs.admetos.si/glove/mcp). Compare `tools/list` with the connection's grant. Give each worker an independent scoped credential. | A project-scoped key can read or act outside the selected project. |
| Optional [analysis spending](https://github.com/mosnin/aidemo/blob/codex/glove-communications-20261226/docs/wallet.md) | Register `wallet:read` and `wallet:charge` as product scopes. Use fresh client credentials per installed workspace for `urn:admetos:billing`. Verify the owner check, reservation, per-agent refusal, settlement replay and refusal after uninstall in an isolated ledger. | Missing contract, charge grant, workspace owner authorization, current price or independent receipt. Leave pricing unset and pause previously metered work. |
| Events and Scalar | Install both apps for the same organization. Confirm one approved test prospect, one contact projection, one linked meeting receipt and rejection of duplicate or stale updates. Revoke one installation. | Missing signature, ambiguous identity, duplicate writes, delivery after revocation or a suppression mismatch. |
| Support | Connect a test tenant using the [channel runbook](https://github.com/mosnin/agentic-support/blob/codex/glove-runtime-20261226/docs/GLOVE.md). Exercise widget origin, review rules, private notes, human takeover and disconnection. | A visitor can see a private note, a second workspace can read the thread or automation continues after takeover. |
| Calls | Start with simulated contacts. Verify seller, location, current permission, local calendar and hours, do-not-call and reassignment evidence, disclosures and opt-out at dispatch. | A jurisdiction, seller, permission record or required check is missing, expired, revoked or uncertain. Keep withdrawals open. |
| Demos | Check the approved flow, presenter limits, separate attendee consent, guest presence, two-client audio and browser video, return to a human and complete teardown. | A controller responds without working media, consent is absent or a slot survives teardown. |
| Operations | Use a private synthetic trace. Match the same trace ID in Admetos and the approved collector. Exercise an export failure. Verify the operator can still read the audit trail. | Unredacted customer content, credentials, unbounded retries or no recovery path. |

Glove's manifest can publish demo creation and completion, prospect creation, recording readiness and CRM activity. It declares Accounts and Govern lifecycle subscriptions plus Scalar subscriptions. The local test exercises registration, signed fan-out, duplicate delivery and uninstallation using the actual handlers. It cannot prove production DNS, provider readiness or permission to contact a particular person.

## Record and recover

Record the release commit, environment, tested organization, operator, timestamp, check, outcome and receipt reference. Exclude message bodies, private keys, tokens, customer identities and call recordings. Follow [ADR 0029](../adr/0029-observable-traces.md) for traces and [ADR 0060](../adr/0060-delivery-guarantees.md) for receipts.

On an unexpected call, stop new dispatches first and preserve the opt-out path. Pause affected automations and route open support work to a person. Inspect an uncertain delivery by its original receipt before retrying. Revoke affected credentials, keep suppression and audit evidence and validate the previous compatible release before directing traffic back. Use [the release checklist](https://github.com/mosnin/aidemo/blob/codex/glove-communications-20261226/docs/release-checklist.md) for the service-specific gates.
