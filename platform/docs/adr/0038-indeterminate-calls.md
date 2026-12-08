# 0038 Indeterminate calls: a call that may have run is never called unavailable

Status: accepted (2026-12-08). Amends the federation rule in ADR 0012 and decision 6 of ADR 0026. The idea comes from Octopus (`miuuyy/Octopus-SI-OS`, MIT), whose connectors report an action with an unknown outcome as `indeterminate_external_effect` and never repeat it; no Octopus code is used.

## Context

When the gateway forwards an allowed call and the app does not answer in time, drops the connection, answers 5xx or answers something it cannot read, the caller gets "`<App>` is unavailable right now." That is the same sentence it gets when the token exchange failed and nothing left the gateway. The two are opposite facts. In the first the app may have sent the email, charged the wallet or deleted the board; in the second nothing happened. An agent that reads "unavailable" does what any client does with an unavailable service: it tries again. For a read that costs nothing. For `external` and `destructive` calls it is a second email, a second charge, a second delete, and nothing in the record says the first one may have happened.

Held calls (ADR 0026) already separate the cases: a failure before the call is sent releases the claim, and a run that never reports back is `interrupted` and never retried. But the follower saw the word "interrupted", Govern was told `failed` without a reason, and a 4xx at the call itself (the app refused it before acting) was treated as a possible run. Direct calls had no distinction at all.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **The downstream client says whether a failed message may still have been handled.** `DownstreamError.maybeDelivered` is true when the message was sent and no usable answer came back (a timeout, a dropped connection, a 5xx or 408, an unreadable reply) and false when the app provably turned it away first (a redirect, or any other 4xx). | The gateway cannot know whether an app acted; it can know when the app said it did not. Everything else is unknown, and unknown is treated as maybe. |
| 2 | **A call that never left, or that the app turned away, says so:** "`<App>` is unavailable right now. Nothing was run." This covers a failed token exchange, session or listing, and a refused `tools/call`. | A caller that knows nothing ran may retry safely, and should be told it may. |
| 3 | **A call that left with no usable answer, unless it is a read, is indeterminate.** The result is `isError: true`, `structuredContent` `IndeterminateCall` `{status: "indeterminate", tool, effect, argumentsHash, traceId}`, `_meta["com.admetos/indeterminate"]: true`, and one sentence: do not call it again until a read shows whether it took effect. The effect is the installed declaration's; an undeclared tool counts as destructive. A read keeps "`<App>` is unavailable right now." without the claim that nothing ran. | The flag is what an agent framework branches on; the sentence is what a model reads. The arguments hash and trace id are the ones the policy request and receipt carry, so a person can find the decision and the app's own log line for this exact call. |
| 4 | **The gateway never retries an indeterminate call and logs it** as `mcp.call_indeterminate` (org, app, tool, effect, principal kind, arguments hash, trace id; never arguments). | Exactly once is not available over a network; at most once with an honest report is. |
| 5 | **Held calls follow the same rule.** A `tools/call` the app turned away releases the claim like a failure before sending: the call stays `approved` and the next follow may run it. A call that left with no usable answer is recorded `failed` with reason `interrupted`, reported to Govern as `failed` with reason `interrupted` (ADR 0026 decision 7, a field that existed and was left empty), and every later follow answers the `IndeterminateCall` result. | One rule for every forwarded call, and Govern's record can tell a call that failed from one that may have run. |
| 6 | **The contract lives in `@admetos/contracts`** (`outcomes.ts`: `INDETERMINATE_META`, `IndeterminateCall`, `isIndeterminate`). | Clients (agent frameworks, the SDK, Cadre, Everest) recognise the shape without depending on the gateway. |

## Rejected

- **Retrying inside the gateway with a timeout per attempt.** It turns one unknown into two.
- **Forwarding an idempotency key on every call.** Useful, and still to come for apps that can honour one; but a key derived from the trace does not survive the agent's own retry (a new request has a new trace), and a key the agent supplies needs a manifest declaration and app support first. This decision is true without any app changing.
- **Treating every failure after sending as `failed`.** That is the current behaviour for direct calls and the cause of duplicate sends.

## Consequences

- An agent that respects the flag checks before repeating a send, a charge or a delete. One that ignores it is no worse off than before, and the log line now shows the call may have run.
- Govern's held-call record and the Operate task line can say "may have run" instead of "failed".
- `apps/mcp/src/downstream.ts`, `apps/mcp/src/gateway.ts`, `packages/contracts/src/outcomes.ts`; the federation and approval sections of `specs/mcp-gateway.md`.

## Open questions

- Should an indeterminate `external` or `destructive` call open a reconciliation task in Operate automatically, with the arguments hash, so a person or the agent's next run checks it? It is a second event type; it waits for the first indeterminate calls to be counted.
- Apps that can tell whether a call with given arguments already ran (an outbox, a request id) could declare an `observe` read (ADR 0032) that the gateway runs itself before answering indeterminate.
