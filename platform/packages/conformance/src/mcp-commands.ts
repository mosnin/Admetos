import { McpCommandEvidence, mcpDigest, mcpOperationId } from "@admetos/contracts";
import type { McpCommands } from "@admetos/sdk/mcp-commands";

export type McpCommandFixture = {
  /** Open another handle to one disposable primary. The fixture owns
   * all connections and their teardown. Never pass a production store. */
  open: (client: number) => Required<McpCommands> | Promise<Required<McpCommands>>;
};

// Await every contender, including after a synchronous driver error.
// The fixture may close all handles as soon as the check returns.
export async function race<T>(start: (i: number) => T | Promise<T>, count: number) {
  const outcomes = await Promise.allSettled(Array.from({ length: count }, (_, i) =>
    Promise.resolve().then(() => start(i))));
  return outcomes.map(result => {
    if (result.status !== "fulfilled") throw Error();
    return result.value;
  });
}

/** Exercise the product's actual storage adapter. Only reservations,
 * completions and primary reads, never tool execution. Results contain
 * no database errors, command keys, tenant ids, digests or client data. */
export async function verifyMcpCommands({ open }: McpCommandFixture) {
  const format = "admetos.mcp-command-check/v1";
  const contenders = 8;
  let stage = "open";
  const failure = () => ({ ok: false as const, format, stage });
  try {
    const clients = await race(open, contenders);
    const first = clients[0]!;
    const org = () => "org_" + crypto.randomUUID().replaceAll("-", "");
    const primary = org(), other = org();
    const actor = { kind: "person" as const, id: "local" };
    const [op, pending, input, changed] = await Promise.all([
      mcpOperationId(primary, actor, "fixture", "submit", crypto.randomUUID()),
      mcpOperationId(primary, actor, "fixture", "submit", crypto.randomUUID()),
      mcpDigest({ fixture: 1 }), mcpDigest({ fixture: 2 }),
    ]);
    let observations = 0;
    async function confirm(db: Required<McpCommands>, key: string, tenant: string, state: McpCommandEvidence["state"], digest?: string) {
      const result = McpCommandEvidence.parse(await db.observe(key, tenant));
      observations++;
      if (result.operation !== key || result.state !== state ||
          (result.state === "absent" ? digest !== undefined : digest !== result.digest)) throw Error();
    }
    stage = "empty";
    await confirm(first, op, primary, "absent");
    stage = "concurrent-claim";
    const claims = await race(i => clients[i]!.reserve(op, input, primary), contenders);
    if (claims.filter(v => v === "start").length !== 1 ||
        claims.filter(v => v === "submitted").length !== contenders - 1) return failure();
    stage = "input-and-tenant";
    await confirm(first, op, primary, "submitted", input);
    await confirm(first, op, other, "absent");
    if (await first.reserve(op, changed, primary) !== "conflict") return failure();
    const denied = await Promise.allSettled([
      Promise.resolve().then(() => first.complete(op, changed, primary)),
      Promise.resolve().then(() => first.complete(op, input, other)),
    ]);
    if (denied.some(d => d.status !== "rejected")) return failure();
    await confirm(first, op, primary, "submitted", input);
    await confirm(first, op, other, "absent");
    // Use the same synthetic operation under another tenant even though
    // a real operation id already incorporates its workspace.
    if (await first.reserve(op, changed, other) !== "start") return failure();
    await confirm(first, op, other, "submitted", changed);
    stage = "completion";
    const finishes = await Promise.allSettled(clients.map(c =>
      Promise.resolve().then(() => c.complete(op, input, primary))));
    if (finishes.filter(r => r.status === "fulfilled").length !== 1) return failure();
    await confirm(first, op, primary, "complete", input);
    await confirm(first, op, other, "submitted", changed);
    if (await first.reserve(op, changed, primary) !== "conflict") return failure();
    stage = "competing-input";
    const inputs = clients.map((_, i) => i % 2 === 0 ? input : changed);
    const mixed = await race(i => clients[i]!.reserve(pending, inputs[i]!, primary), contenders);
    const winner = mixed.indexOf("start");
    if (winner < 0 || mixed.some((v, i) => i !== winner && v !== (inputs[i] === inputs[winner] ? "submitted" : "conflict"))) return failure();
    stage = "fresh-handle";
    const reader = await open(contenders);
    await confirm(reader, pending, primary, "submitted", inputs[winner]);
    if (await reader.reserve(pending, inputs[winner]!, primary) !== "submitted" ||
        await reader.reserve(op, input, primary) !== "complete") return failure();
    await confirm(reader, op, primary, "complete", input);
    await confirm(reader, op, other, "submitted", changed);
    return { ok: true as const, format, contenders, observations, completed: 1, unresolved: 2, approved: false as const };
  } catch { return failure(); }
}
