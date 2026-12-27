import { McpCommandEvidence, mcpDigest, mcpOperationId } from "@admetos/contracts";
import type { Admission } from "@admetos/sdk/mcp-commands";
import { race, type McpCommandFixture } from "./mcp-commands.js";

type Slot = 0 | 1;
type State = "absent" | `pending${Slot}` | `done${Slot}`;
type Action = "read" | `claim${Slot}` | `finish${Slot}`;
type Result = State | Admission | "recorded" | "refused" | "invalid";
export type McpCommandSample = { begin: number; end: number; action: Action; result: Result };

/** Reference machine for one operation, two possible inputs, no expiry.
 * A refused completion is legal only if no matching pending row exists. */
function transition(state: State, { action, result }: McpCommandSample): State | undefined {
  if (action === "read") return result === state ? state : undefined;
  const slot = action.endsWith("0") ? 0 : 1;
  const pending = `pending${slot}` as const;
  const done = `done${slot}` as const;
  if (action.startsWith("finish")) {
    if (state === pending) return result === "recorded" ? done : undefined;
    return result === "refused" ? state : undefined;
  }
  if (state === "absent") return result === "start" ? pending : undefined;
  const answer = state === pending ? "submitted" : state === done ? "complete" : "conflict";
  return result === answer ? state : undefined;
}

/** Exact bounded linearizability check. An edge exists when one response
 * precedes the other invocation. At most five states per explored subset. */
export function admitsCommandOrder(samples: readonly McpCommandSample[]): boolean {
  const n = samples.length;
  if (n < 1 || n > 14) return false;
  const ticks = new Set<number>();
  for (const { begin, end } of samples) {
    if (!Number.isInteger(begin) || !Number.isInteger(end) || begin < 0 || end >= 2 * n || begin >= end) return false;
    ticks.add(begin);
    ticks.add(end);
  }
  if (ticks.size !== 2 * n) return false;
  const prior = samples.map(({ begin }) => samples.reduce((mask, row, i) =>
    row.end < begin ? mask | (1 << i) : mask, 0));
  const all = (1 << n) - 1;
  const rejected = new Map<State, Set<number>>();
  function visit(used: number, state: State): boolean {
    if (used === all) return true;
    if (rejected.get(state)?.has(used)) return false;
    for (let i = 0; i < n; i++) {
      const bit = 1 << i;
      if ((used & bit) !== 0 || (prior[i]! & ~used) !== 0) continue;
      const next = transition(state, samples[i]!);
      if (next && visit(used | bit, next)) return true;
    }
    if (!rejected.has(state)) rejected.set(state, new Set());
    rejected.get(state)!.add(used);
    return false;
  }
  return visit(0, "absent");
}

/** Additional mixed, overlapping test against a disposable primary.
 * Abstract inputs 0 and 1 never encode a product identifier. No arbitrary
 * database responses, command hashes or tenant ids leave this function. */
export async function verifyMcpCommandOrder({ open }: McpCommandFixture) {
  const format = "admetos.mcp-command-order/v1";
  const failure = () => ({ ok: false as const, format, approved: false as const });
  try {
    const clients = await race(open, 8);
    const org = "org_" + crypto.randomUUID().replaceAll("-", "");
    const op = await mcpOperationId(org, { kind: "person", id: "local" }, "fixture", "submit", crypto.randomUUID());
    const inputs = await Promise.all([mcpDigest({ fixture: 0 }), mcpDigest({ fixture: 1 })]);
    const samples: McpCommandSample[] = [];
    let tick = 0;
    async function execute(i: number, action: Action): Promise<Result> {
      const client = clients[i]!;
      if (action === "read") {
        const row = McpCommandEvidence.parse(await client.observe(op, org));
        if (row.operation !== op) return "invalid";
        if (row.state === "absent") return row.state;
        const slot = row.digest === inputs[0] ? 0 : row.digest === inputs[1] ? 1 : null;
        if (slot === null) return "invalid";
        return row.state === "submitted" ? `pending${slot}` : `done${slot}`;
      }
      const input = inputs[action.endsWith("0") ? 0 : 1];
      if (action.startsWith("finish")) {
        try { await client.complete(op, input, org); return "recorded"; }
        catch { return "refused"; }
      }
      const reply = await client.reserve(op, input, org);
      return ["start", "submitted", "complete", "conflict"].includes(reply) ? reply : "invalid";
    }
    async function call(i: number, action: Action) {
      const begin = tick++;
      const result = await execute(i, action).catch(() => "invalid" as const);
      samples.push({ begin, end: tick++, action, result });
      return result;
    }
    await call(0, "read");
    const first = call(0, "claim0");
    const competing = call(1, "claim1");
    const early = call(2, "read");
    const winner = await first === "start" ? 0 : 1;
    const other = winner === 0 ? 1 : 0;
    const finish = call(3, `finish${winner}`);
    const work = [competing, early, finish, call(4, `finish${winner}`), call(5, `finish${other}`),
      call(6, `claim${winner}`), call(7, `claim${other}`), call(0, "read")];
    await finish;
    work.push(call(3, "read"));
    await Promise.all(work);
    await Promise.all([call(0, "read"), call(1, `claim${winner}`), call(2, `claim${other}`)]);
    samples.sort((a, b) => a.begin - b.begin);
    if (samples.length !== 14 || !admitsCommandOrder(samples)) return failure();
    return { ok: true as const, format, samples, approved: false as const };
  } catch { return failure(); }
}
