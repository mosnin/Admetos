# Orbit research

[Open Orbit](https://orbit-inky-alpha.vercel.app/research) · [Product map](https://orbit-inky-alpha.vercel.app/platform) · [Reader](https://docs.admetos.si/orbit) · [Operator manifest](https://orbit-inky-alpha.vercel.app/.well-known/admetos-app.json)

## What belongs in Orbit

Use Orbit for a question, its versioned evidence, a test and a reviewable result. Use Operate to assign general project work. The platform research service and a Sherlock runner are separate providers. A provider receipt does not turn a suggestion into accepted evidence. A Marketer draft remains subject to review in Marketer.

The public website offers cloud profiles and Graph Lab documentation. The public MCP exposes catalog tools. Personal and organization records require a separate authenticated connection. Adding the product to the catalog changes no installation, authorization, membership or consent.

## Sign in

1. Sign in through Admetos. Returning local users link from their authenticated account in Settings. Confirm the existing workspace before linking.
2. Verify the selected organization in Orbit. A launch may carry an organization ID as a hint. Orbit checks the ID against the signed membership before creating a session.
3. In Product map open Admetos sign-in, Workspace switching and Agent access. A configured service still needs a successful request to establish current availability.

## Install and verify

1. Inspect the published manifest. Match the application ID `orbit`, the production web origin, its callback and the exact MCP address `https://orbit-inky-alpha.vercel.app/mcp`. Check tool policies, requested scopes, six object types and membership subscriptions against the deployment under review.
2. An authorized operator registers or updates the application. Configure confidential credentials in the appropriate secret stores. Verify the organization gateway can exchange its own credentials. Keep public-client and confidential-client setup separate.
3. An authorized organization administrator reviews the installation, requested permissions and pinned tools. An owner enables agent access only where appropriate. Reopen Agents in the selected workspace. A local Orbit key is for a different connection and must never substitute for an Admetos grant.
4. Use [MCP discovery](https://docs.admetos.si/orbit/discovery). On the selected gateway, request `admetos_call` with the following arguments.

```json
{"name":"orbit_research_read","arguments":{"view":"capabilities"}}
```

Confirm the access level and allowed views match the caller. For a reader, try a bounded project index with `view` set to `home`, `index` true and `limit` 1. Use a dedicated test organization. Never attach research text or tokens to an incident report.

5. Confirm membership subscriptions and an authorized receipt in Operations. Activity delivery, summary metrics and project card sharing need separate choices. For a consenting test project, verify a shared card and its removal with [the shared graph guide](https://docs.admetos.si/orbit/shared-graph). Revoking a connection does not erase prior copies.
6. In Operations, compare aggregate counts and request IDs with the configured collector. Confirm a matching trace in the destination before reporting export as active. Do not enable a paid Sherlock run or start a campaign to test this path.

## Respond to a failure

- **Workspace mismatch**. Stop the launch. Reopen Products in the intended organization. Check membership, the active installation and the registered origin.
- **Missing tool**. Check the returned role, application installation, pinned declarations, consent, owner policy and current lease. Use the [agent guide](https://docs.admetos.si/orbit/mcp).
- **Uncertain work**. Hold any external action. Inspect the current approval, request identity, lease and independent receipt before continuing. A new intent may repeat the work.
- **Withdrawal**. Stop new assignments, disconnect shared projects and confirm removal receipts first. Revoke agents and remove the installation. Follow retention policies for downstream data. Verify former access no longer works with the test account.

## Release boundaries

A listing alone cannot authorize users or agents. The browser can use public PKCE before confidential registration. Delegation, event delivery, connected project cards and the managed Marketer handoff have additional operator dependencies. Test them separately before a rollout.
