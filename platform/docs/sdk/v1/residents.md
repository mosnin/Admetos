# Let an agent read one record

[Start with one read](first-read.md) · [Try a local agent](local.md) · [Agent protocol](protocol.md) · [Operations](operations.md)

A forecast runs overnight. An agent needs to know when it finishes. The job service returns the record name, state and version. The provider only needs the state. Keep the record name with the host, compare it against the response, and pass just the state and its source warning into the next model call.

**An application team can use the public agent package directly.** Admetos also has a private runtime for residents, agents which wake on events or schedules. The two paths use the same declaration, agent identity and product permission.

## Try the installed caller

After running `npm test` in the kit’s Job Desk project, return to the kit root.

```sh
node checks/sdk-agent-read.mjs job-desk
python3 -IBS checks/sdk-resident-evidence.py
```

The first command runs twelve calls or decisions across two [MCP revisions](mcp.md). It uses a local issuer, a test gateway and the installed Job Desk service. No model service or external network is needed. The second command checks retained observations, including the private runtime tests. It needs Python 3.

To repeat the exercise with [grouped product reads](reads.md), add `--grouped`. The agent's operation key stays private to its own decision, even when two callers share a product observation.

Find the two `projected` entries. Each makes one catalog check and one read. The provider gets `state`. The `switched` proposal never reaches the app. The `wrong-record` case reads one row, then the host withholds it. See [the full result](evidence/agent-read.json).

## Bind a model reply to the host’s job

This TypeScript belongs beside `src/contract.ts` in Job Desk. Use a private server with a verified workspace and an enrolled agent. The host chooses the job and creates a distinct operation key for the attempt. Its `permit` callback checks current intent and budget. The provider adapter returns the complete array of decoded tool calls, including an empty array when the provider declines.

```ts
import {
  openModelTurn, type AgentTurnOptions, type ModelTool,
} from "@admetos/sdk/agent";
import { jobs } from "./contract.js";

type Host = Pick<AgentTurnOptions<"status">,
  "orgId" | "slug" | "agentId" | "token" | "permit" |
  "store" | "issuer" | "jwks" | "signal" | "untrusted"
>;
type Choose = (
  tools: readonly ModelTool[], signal: AbortSignal,
) => Promise<unknown>;

export async function progress(
  host: Host, urn: string, key: string, choose: Choose,
) {
  const turn = await openModelTurn(jobs, {
    ...host, catalogCheck: "page", maxCalls: 1, durationMs: 15_000,
    tools: {
      status: {
        name: "progress", description: "Check the forecast.",
        fixed: { urn }, accept: [], expose: ["state"],
      },
    },
    permit: request =>
      request.operation === key &&
      request.action.target === urn &&
      host.permit(request) === true,
  });

  try {
    const offer = turn.offer(["status"]);
    const calls = await choose(offer.tools, turn.signal);
    const result = await offer.respond(calls, {
      idempotencyKey: key,
      accept: (request, value) => value.urn === request.action.target,
    });
    return {
      kind: result.kind,
      message: result.kind === "read" ? result.message : undefined,
      source: turn.status().untrusted,
    };
  } finally {
    turn.close();
  }
}
```

Only `message` from a successful read may go to the provider. Keep `source` with the host for future calls that use this content. If the request fails, record the error privately and stop. Treat an uncertain dispatch as potentially executed. A fresh call can observe a different state.

Two decisions use the word `accept`. The field list belongs to the view. An empty list allows the provider to supply only the step reference. The function belongs to the host. It sees the frozen review and validated result **before** projection. Only a synchronous `true` passes. A thrown exception or failed comparison ends the turn with `invalid_response` and `sent: true`.

If there is no model, use `openAgentTurn` with `allow: ["status"]` and call `turn.read("status", { urn }, binding)`. The same binding works there, with a typed result. Ordinary calls can omit it. Passing a read binding to a model offer rules out a write. A selected nested field exposes its whole value. Review the output schema, product behavior, instructions and other context separately.

**The read key identifies an attempt.** The SDK sends it through the existing idempotency metadata. It does not reserve a read in a durable store or require the product to remember it. A host that must prevent replays claims the attempt durably before calling, records its outcome, and reconciles uncertainty without automatically calling again. In particular, [reading an inbox can acknowledge messages](adoption.md).

## Connect a resident inside Admetos

The private `@admetos/residents` workspace package owns wakeups, identity provisioning, budget and recovery. A resident must already have an active definition, an assigned Govern agent, an installed product and current product enrollment. Keep that definition’s allowlist narrow. For the example, allow only the federated status tool derived from the installed app id.

In a trusted factory, build one read port for the provisioned resident. The internal host imports the same reviewed product declaration as the caller. Here `deps` supplies the existing host ports. `intent` holds the three identities, approved URN, workspace slug and a current authorization check.

```typescript
import { ResidentHost, residentReads } from "@admetos/residents";

const gateway = residentReads(jobs, {
  residentId: intent.residentId, orgId: intent.orgId,
  agentId: intent.agentId, slug: intent.slug, durationMs: 15_000,
  tools: {
    status: {
      description: "Check the forecast.",
      fixed: { urn: intent.urn }, accept: [], expose: ["state"],
    },
  },
  permit: request =>
    request.action.target === intent.urn &&
    request.action.effect === "read" &&
    intent.current(request),
  accept: (request, value) => value.urn === request.action.target,
});
const host = new ResidentHost({ ...deps, gateway });
await host.alarm(intent.residentId);
```

The binding is for a **single resident**. Resolve it again from trusted configuration when resuming an actor. Supply a host for each resident or a private dispatcher that chooses a port by all three identities. A paused, retired or reprovisioned resident needs a fresh decision. Review the existing host services before enabling this path.

1. An event or schedule wakes the resident. The normal owner, wake, floor, budget, rate, route and epoch rules apply. A disabled or filtered tool is unavailable even when the app exposes it.
2. For each eligible model step, create one agent turn with `catalogCheck: "page"` and at most one product call. Require a fresh, matching page for the selected reads. No general gateway call can serve as a fallback. The host’s automatic Stored recall stays off on this path. The host still owns its private memory, skills, questions and home conversation. Review or disable those separate capabilities as appropriate.
3. The provider receives approved context, the visible names and selected fields. It may decline. Each reply may request at most one operation. A model requesting a host action and an app read together gets neither. Only the selected app read uses the SDK’s projection. Each offer is consumed or closed before another opens.
4. Record `sending` with the existing resident effect key. Recheck the active turn when supplying the gateway token. The gateway checks policy and the product checks access on the exact record. The read binding validates the response before constructing a model message. Persist the source label for future turns.
5. Record success, refusal or uncertainty. A terminal **turn** counts local work. A terminal **effect** records what the host can establish about one attempted action. For example a definitive refusal can end an effect as `failed` while the resident completes its turn. A held read ends as `indeterminate`. This port provides no approval or resume operation. Reconcile an outstanding request with the decision owner before doing anything else.

## If the provider is paid by the workspace

A verified resident principal can use [the product meter](meter.md) through the optional `@admetos/residents/meter` wallet port. Its dedicated host checks the current hold and records the paid step before calling the model. It preserves the charge key through a lost reply. The model never sees the machine bearer or chooses a price. Keep the existing wallet adapter until the new service routes, durable journal and recovery process are available.

## When another host recovers the turn

An ordinary recovery needs a running turn whose ten-minute lease elapsed. An operator can force recovery. The host may have stopped, or it may merely be slow. Local settlement must handle both.

| When the successor acts | Physical reads | Saved effect | Can the late result reach another model step? |
|---|---:|---|---|
| While the first model reply is outstanding | 0 | Absent | No |
| While the sending marker is being acknowledged | 0 | Indeterminate | No |
| After handoff, before the gateway receives the request | 1 | Indeterminate | No |
| After the app read, before the host receives the response | 1 | Indeterminate | No |
| Two successors at the same response boundary | 1 | Indeterminate | No |
| After the effect was recorded, before its acknowledgment | 1 | Done | No |

These are the recorded [handshake](evidence/resident-after-handshake.json) and [handoff](evidence/resident-transport-handshake.json) observations. They also held on [per-request MCP](evidence/resident-after-per-request.json) and its [two handoff cases](evidence/resident-transport-per-request.json). Each recovery wrote `indeterminate` for the turn, counted committed usage once and attempted one release. A late reply cannot change the committed outcome. A new attempt requires a new, independently justified action.

**Unknown can mean zero or one read.** A service may have received an authorized request before the new host took over. The original host can even hand it off after recovery if it already passed its final liveness check. Inspect the product and gateway evidence by the original key. If there is no definitive answer, retain uncertainty. The transaction cannot recall a request or guarantee publication, release of funds or settlement with an external model provider.

See [deployment and rollback](operations.md), [test design](experiments.md), [measurements](verification.md) and [the private ledger version](versions.md).
