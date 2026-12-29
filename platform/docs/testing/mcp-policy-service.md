# Test Govern and Operate with the gateway contract

Run this before accepting a policy or approval release. Use the separately built service under test, a disposable primary and test identities. Keep outbound notifications, real issuers, customer data and product delivery disconnected. The runner issues policy requests, uses hashes of synthetic arguments, spends fixture grants and casts fixture votes. It does not call any product.

## Local reference

From `platform` with the workspace installed, run the following checks.

```sh
pnpm mcp:verify:policy-service
pnpm mcp:verify:policy-floor
pnpm mcp:verify:approval-coverage
```

The [reference adapter](../../e2e/test/mcp-policy-sandbox.ts) uses the gateway's service-token, policy and approval HTTP clients, the Accounts test application and local public keys. It checks the issuer, audience, client and scope on each request. All HTTP stays in process. It uses the shared policy and ballot functions, a test implementation of one team rule and an in-memory SQLite database. A barrier makes all twelve contenders see the same available unit before attempting a conditional debit. Their receipt IDs and traces are distinct. These are simulated Govern and Operate services.

## Connect an isolated service

Use the [typed profile](../../packages/conformance/src/mcp-policy-profile.ts) and [runner](../../packages/conformance/src/mcp-policy-service.ts) from the same release. Supply two functions inside the service owner's tests. For example, with `isolated` implemented by the owner, the call is

```ts
import { verifyMcpPolicyService, type McpPolicySandbox } from "@admetos/conformance";

const fixture: McpPolicySandbox = {
  mode: "disposable",
  timeoutMs: 60_000,
  async provision(profile, signal) {
    const test = await isolated.create(profile, signal);
    return {
      policy: test.gatewayPolicyClient,
      approvals: test.gatewayApprovalClient,
      vote: (handle, actor, decision, s) => test.castAs(profile.actors[actor], handle, decision, s),
      usage: (grant, s) => test.primary.readMandateUse(profile.org.id, profile.grants[grant].id, s),
      revoke: s => test.revokeAs(profile.actors.sponsor, profile.grants.live.id, s),
      advance: (at, s) => test.clock.setAndDrain(at, s),
    };
  },
  dispose: (profile, signal) => isolated.destroy(profile.org.id, profile.foreign.id, signal),
};
const result = await verifyMcpPolicyService(fixture);
if (!result.ok) throw Error("Policy conformance stopped at " + result.stage);
```

`mode` is a declaration. The owner must enforce isolation. Use an explicit test-only environment check and refuse production credentials or destinations before creating anything. Do not export the adapter from a Worker, MCP tool, plugin or user-facing route. Ignore all test hooks in production builds.

1. Pin both service revisions, contracts, schema, deployment configuration and policy engine. Configure the gateway's normal authenticated clients. Test token minting and authorization using your disposable issuer. Keep secrets out of the report. A shim that returns hard-coded success invalidates the evidence.
2. Seed both workspaces, the primary actors, the named team, the foreign visitor in the second workspace, `owns` and the exact grant rows with zero initial use. The agent provider/model is `version`. A voting agent's role is the named service role. An acting agent's policy role is `agent`. The person called `owner` is the agent owner with member privileges. The workspace owner is `sponsor`.
3. Use the fixture's UTC instant and the 900-second default taint window. Only the isolated service clock may change. Configure the minimum platform rules plus exactly one extra policy in the primary workspace. Calls to `rule.app` and `rule.tool` require `rule.count` independent people from `rule.team`. Use the real policy evaluator. The synthetic app can have no live destination.
4. Use the authenticated enforcement and approval clients for `decide`, `open`, `state` and `report`. See [the policy port](../../apps/mcp/src/policy.ts) and [the approval port](../../apps/mcp/src/govern.ts). Use independent service workers or sessions sharing one primary for the concurrent requests. Avoid serializing them in the test adapter. A refusal or transport outage during the race may be safe, but it cannot demonstrate the complete success path.
5. Read `MandateUse` from authoritative storage in `usage`. Verify revocation through the actual admin route as `sponsor`. Authenticate the relevant disposable actor for each ballot through the actual Operate path. Wait for processing before returning. If the service explicitly refuses an ineligible or already closed vote, let the checker inspect the unchanged state. Propagate all other errors. Keep real email, webhooks and product actions disabled.
6. Use one implementation of `advance` for the isolated service clock and any scheduled expiry processing. The runner checks one millisecond before expiry and at expiry. Keep attestation and issuer test clocks compatible without changing system time.
7. Handle the supplied abort signal for every callback. Use a separate disposable namespace per profile. Ensure idempotent cleanup even if provisioning failed midway. A deadline cancels the run. The runner requests cleanup with a fresh signal and a separate limit of the lesser of the configured timeout and 15 seconds. If a service ignores cancellation, independently ensure late writes cannot survive teardown.

## Expected evidence

Node 22 and 24 returned the same counts for the [local checks](../../e2e/test/mcp-policy-service.test.ts).

| Observation | Expected |
| --- | --- |
| Authenticated HTTP calls excluding acquisition of one local service token | 104 |
| Decisions including three rechecks | 52 total, 12 allows, 5 denials, 35 holds |
| Applied mandates | 4, one winner of twelve, two metered spends and one pre-revocation spend |
| Primary usage reads | 14 |
| Approval opens and attempted votes | 5 and 18 |
| Positive state reads and absence checks | 31 and 13 |
| Reports | 3, executed, failed and refused |
| Independently injected service faults rejected | 53 of 53 |

The result format is `admetos.mcp-policy-service/v1`. Only `ok: true` passes this test. `approved` is always false. Record the revisions and isolated deployment identity alongside the report. The adapter can see the synthetic profile. It must never determine the expected answers itself. The checker cannot attest to the honesty of a test adapter or establish the durability of a real deployment on its own.

On failure, retain only the returned stage in general logs. Use owner-restricted traces for investigation. For a spending mismatch, compare the original committed counters, all receipts and the terminal ledger state. For a voting mismatch, compare the original obligations and hash, the exact recorded roles, team membership at vote time, the requester chain and any later refusal. Do not edit a vote or reset a live budget to obtain a pass. If `dispose` fails, isolate the namespace and complete cleanup before running again.

Repeat with your own policies, delivery outbox, clock skew, lost replies, retries at storage boundaries, concurrent failover and restored databases. Validate live membership, service-token rotation, audience isolation, audit retention, expected load and revocation propagation independently. Follow the [rollout procedure](../runbooks/mcp.md#verify-the-policy-service) and [decision record](../adr/0190-mcp-policy-service.md).
