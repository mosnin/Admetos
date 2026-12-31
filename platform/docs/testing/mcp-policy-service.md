# Test Govern and Operate with the gateway contract

Run this before accepting a policy or approval release. Use the separately built service under test, a disposable primary and test identities. Keep outbound notifications, real issuers, customer data and product delivery disconnected. The runner issues policy requests, uses hashes of synthetic arguments, spends fixture grants and casts fixture votes. It does not call any product.

## Local reference

From `platform` with the workspace installed, run the following checks.

```sh
pnpm mcp:verify:policy-service
pnpm mcp:verify:mandate-history
pnpm mcp:verify:policy-floor
pnpm mcp:verify:approval-coverage
```

The [reference adapter](../../e2e/test/mcp-policy-sandbox.ts) uses the gateway's service-token, policy and approval HTTP clients, the Accounts test application and local public keys. It checks the issuer, audience, client and scope on each request. All HTTP stays in process. It uses the shared policy and ballot functions, a test implementation of one team rule and an in-memory SQLite database. A barrier makes all twelve contenders see the same available unit before attempting a conditional debit. Their receipt IDs and traces are distinct. Eight mixed-size contenders also share a starting snapshot. Three [spending histories](#verify-a-spending-history) cover eighteen requests and check the independently committed totals. These are simulated Govern and Operate services.

## Receive policy requests

The [receiving SDK](../../packages/sdk/src/mcp-policy.ts) exports `createMcpPolicyHandler` and `McpPolicyAuthority`. See the [composition example](../../packages/sdk/README.md#serving-the-gateway-policy-contract). It uses the same typed `policy.decide`, `approvals.open`, `approvals.state` and `approvals.report` operations as the sandbox. Only the sandbox has direct observation, vote and clock controls. There is no network route for those controls in the SDK.

| Check | Accepted contract |
| --- | --- |
| Configuration | Canonical HTTPS base and issuer, fixed gateway client ID, trusted Accounts key resolver, all four operations. Keep a key cache per issuer and handle verified retirements. |
| Machine credential | A bearer of at most 4,096 characters. Exactly the protected header fields `alg=ES256`, `typ=at+jwt` and `kid`. A valid signature using a trusted issuer key. |
| Claims | Exact issuer, scalar `aud=urn:admetos:policy`, `scope=policy:decide`, `app=mcp`, `sub=client_id=azp` equal to the selected gateway, `jti`, `iat` and `exp`. Additional claims, including an organization or sender constraint, fail closed. A profile change requires a compatible receiver rollout. |
| Lifetime | Integer NumericDate values, positive lifetime at most 300 seconds, at most five seconds of future issue skew and no expiry grace. The gateway reuses a service token during its validity. `jti` identifies that token. It is unsuitable as a per-operation idempotency key. |
| Request | One of the [four exact private routes](../specs/mcp-gateway.md#private-govern-transport). A single canonically escaped organization on lookup and outcome paths. Each POST uses uncompressed `application/json` and the gateway's compact `JSON.stringify` representation. The body limit is 256 KiB. Bound the total request at ingress too. |
| Correlation | Each POST requires a nonzero W3C trace and span matching the message's trace ID. The engine sees typed inputs and a cancellation signal. It receives no bearer or arbitrary request headers. |
| Reply | Validate the full decision against the original trace, receipt shape, floor and argument commitments. Reconcile opened approval state against the original organization, handle, argument hash, expiry and obligations. Match polled state against organization and handle. Decisions are limited to 256 KiB and approval state to 1 MiB. |
| Failure | Empty, non-cacheable errors. Missing authentication yields 401 and an invalid grant yields 403. Unmapped routes or absent state yield 404. Malformed, large or unsupported input yields 400, 413 or 415. Inconsistent replies, owner errors and deadlines yield 502, 503 or 504. |

Set ingress controls independently. Enforce caller and network restrictions, resource budgets, request limits, isolated service logs and key rotation. The handler authenticates the gateway before consuming its POST body. It races the operation against cancellation and a local 1.5 second decision or three second approval deadline. The gateway has its own budgets, including the trip to the service. CPU-bound code must yield for timers to run. Honor the signal in the engine, keep ledger updates atomic and handle an unknown commit separately from a rejection. Service authentication alone cannot establish the live status of a principal, vote, mandate or existing receipt.

Use `pnpm --filter @admetos/sdk exec vitest run test/mcp-policy.test.ts` for the isolated credential and wire tests. `pnpm mcp:verify:policy-service` uses a real disposable Accounts grant at the receiving SDK and an independent SQLite usage ledger. `pnpm mcp:workerd:policy` exercises the same handler on a named private Worker and both gateway replicas. Keep the [deployment tests](mcp-evidence.md#private-govern-transport) separate from release approval.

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
| Authenticated HTTP calls excluding acquisition of one local service token | 122 |
| Decisions including three rechecks | 70 total, 18 allows, 5 denials, 47 holds |
| Applied mandates | 10, one winner of twelve, six mixed spends, two metered spends and one pre-revocation spend |
| Primary usage reads | 18 |
| Approval opens and attempted votes | 5 and 18 |
| Positive state reads and absence checks | 31 and 13 |
| Reports | 3, executed, failed and refused |
| Independently injected service faults rejected | 55 of 55 |

The result format is `admetos.mcp-policy-service/v1`. Only `ok: true` passes this test. `approved` is always false. Record the revisions and isolated deployment identity alongside the report. The adapter can see the synthetic profile. It must never determine the expected answers itself. The checker cannot attest to the honesty of a test adapter or establish the durability of a real deployment on its own.

On failure, retain only the returned stage in general logs. Use owner-restricted traces for investigation. For a spending mismatch, compare the original committed counters, all receipts and the terminal ledger state. For a voting mismatch, compare the original obligations and hash, the exact recorded roles, team membership at vote time, the requester chain and any later refusal. Do not edit a vote or reset a live budget to obtain a pass. If `dispose` fails, isolate the namespace and complete cleanup before running again.

Repeat with your own policies, delivery outbox, clock skew, lost replies, retries at storage boundaries, concurrent failover and restored databases. Validate live membership, service-token rotation, audience isolation, audit retention, expected load and revocation propagation independently. Follow the [rollout procedure](../runbooks/mcp.md#verify-the-policy-service) and [decision record](../adr/0190-mcp-policy-service.md).

## Verify a spending history

Use one stable, otherwise eligible grant between two primary reads taken after preceding work has settled. This check covers the accounting decision only. Meter actual costs, including declared zeroes. A limit response means refusal **because of budget**. Omit no call. Missing cardinality, reset counters, an expired or revoked grant, intervention by another policy, service migration with unresolved state or another consumer takes the experiment outside this model. Use separate scenarios for those conditions.

Record each invocation and response on a common sequence counter. Use each integer from zero through twice the sample count minus one exactly once. Record `begin` immediately before the request and `end` when the result is known or declared lost. Use `lost` for uncertainty including transport failure. A lost result may have spent one unit even if the product never ran. Confirm all in-flight work has drained before reading the closing committed counters.

```ts
import { MCP_MANDATE_HISTORY, verifyMcpMandateHistory, type McpMandateHistory } from "@admetos/conformance";
import { canonicalJson } from "@admetos/contracts";

const history: McpMandateHistory = {
  format: MCP_MANDATE_HISTORY,
  budget: { calls: 1, records: 4 },
  before: { calls: 0, records: 0, recipients: 0, credits: 0 },
  after: { calls: 1, records: 2, recipients: 1, credits: 0 },
  samples: [
    { begin: 0, end: 2, records: 1, recipients: 1, result: "limit" },
    { begin: 1, end: 3, records: 2, recipients: 1, result: "applied" },
  ],
};
const report = verifyMcpMandateHistory(history);
const capture = new TextEncoder().encode(canonicalJson(history));
```

The second call could have spent the last call before the first returned. If the first had already returned before the second started, the same final counters would be inconsistent. See [the proof and bounds](../adr/0191-mcp-spending-history.md#why-the-check-is-exact).

Keep the canonical UTF-8 bytes without a BOM or trailing newline, in a private regular file with no links. Preserve the original SHA-256 fingerprint independently, with the `sha256:` prefix and 64 lowercase hex digits. The local command reads up to 8 MiB, takes no service credentials and makes no network requests.

```sh
admetos-conformance --check-mcp-mandate-history spending.json --expect "$TRUSTED_CAPTURE_DIGEST"
```

The command exits 0 for complete consistent evidence, 1 for a digest mismatch or failed check, 2 for invalid input or file handling. A digest establishes byte equality to the supplied reference. The owner remains responsible for capture authenticity and completeness.

| Status | Meaning |
| --- | --- |
| `consistent` | At least one valid order exists with every reply observed. This is the only passing status. |
| `inconsistent` | The reported answers and balances cannot all be true in this model. Preserve the original records for investigation. |
| `incomplete` | One or more debit assignments fit the counters. `alwaysSpent`, `neverSpent` and `uncertain` count missing replies by their status across all assignments. Every incomplete history blocks acceptance. |
| `too-many-lost` | More than 16 missing replies. No subset search is attempted. |
| `invalid` | Invalid input, including a capture outside 1–65,536 calls or unsupported credit metering. |

Reports always carry `approved: false`. A compatible history gives no permission to retry. Never split overlapping calls into separate histories to evade a limit. A new capture can start after a drained boundary with a verified new starting balance.

### Independent comparison

`pnpm mcp:verify:mandate-history` checks all 15 interval patterns up to renaming three requests, seven budget profiles, three cost vectors per call, all 27 reply assignments and every distinct closing balance generated by subsets. The test tries every serial order independently. A second Python model generates feasible serial executions first, then hides chosen replies. Both models and Node 22 and 24 agreed on 476,280 cases. Complete passes numbered 5,211. Of 57,057 incomplete cases, 5,754 allowed multiple debit assignments. All 62,268 compatible cases had 68,457 distinct assignments in total. The ordered digest was `sha256:ee38f8fe78755bb3dc16e896b0f2ee7ba5194801b94f1375f317891dff9a5da5`.

In a separate 64-case two-request check, `/pro` tested retention of the record limit, initial usage, overlap, second cost, second reply and observed record delta. Each could change the result with the other five fixed. This establishes the value of those facts on that grid. It does not establish a minimum schema for arbitrary real systems.
