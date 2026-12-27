import { McpCommandEvidence, mcpOperationId, MCP_IDEMPOTENCY_KEY, MCP_NATIVE_OPERATION_KEY } from "@admetos/contracts";
import type { Admission } from "@admetos/sdk/mcp";

/** One globally serialized record per business operation. No token, result,
 * raw key, argument or account id is stored. Expiry is a retention boundary,
 * never a signal to retry. */
export const OPERATION_DAYS = 30;
export const NATIVE_OPERATION_KEY = MCP_NATIVE_OPERATION_KEY;
export const IDEMPOTENCY_KEY = MCP_IDEMPOTENCY_KEY;

export interface Operations {
  reserve(id: string, digest: string): Promise<Admission>;
  complete(id: string, digest: string): Promise<void>;
  status(id: string): Promise<"absent" | "submitted" | "complete">;
  observe(id: string): Promise<McpCommandEvidence>;
}
type Status = Awaited<ReturnType<Operations["status"]>>;
type Item = { digest: string; state: Exclude<Status, "absent">; until: number };
type Op = { op: "reserve" | "complete"; digest: string } | { op: "status" } | { op: "observe" };

export const operationId = mcpOperationId;

function step(current: Item | undefined, input: Op, now: number): {
  out: Status | "start" | "conflict" | { state: Status; digest?: string }; next?: Item;
} {
  if (input.op === "observe") return { out: current ? { state: current.state, digest: current.digest } : { state: "absent" } };
  if (input.op === "status") return { out: current?.state ?? "absent" };
  if (!current && input.op === "reserve") {
    return { out: "start", next: { digest: input.digest, state: "submitted", until: now + OPERATION_DAYS * 86_400_000 } };
  }
  if (!current || input.digest !== current.digest) return { out: "conflict" };
  if (input.op === "complete" && current.state === "submitted") return { out: "complete", next: { ...current, state: "complete" } };
  return { out: current.state };
}

function adapter(run: (id: string, input: Op) => Promise<unknown>): Operations {
  return {
    async reserve(id, digest) {
      const out = await run(id, { op: "reserve", digest });
      if (out === "start" || out === "conflict" || out === "submitted" || out === "complete") return out;
      throw new Error("Invalid operation admission");
    },
    async complete(id, digest) {
      if (await run(id, { op: "complete", digest }) !== "complete") throw new Error("Operation completion not recorded");
    },
    async observe(operation) {
      const raw = await run(operation, { op: "observe" });
      if (!raw || typeof raw !== "object" || Array.isArray(raw) || "operation" in raw) throw new Error("Invalid operation observation");
      return McpCommandEvidence.parse({ ...raw, operation });
    },
    async status(id) {
      const out = await run(id, { op: "status" });
      if (out === "absent" || out === "submitted" || out === "complete") return out;
      throw new Error("Invalid operation status");
    },
  };
}

/** For deterministic tests only. No isolate-local fallback in production. */
export function memoryOperations() {
  const records = new Map<string, Item>();
  return adapter(async (id, input) => {
    const { next, out } = step(records.get(id), input, Date.now());
    if (next) records.set(id, next);
    return out;
  });
}

type Transaction = {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  setAlarm(at: number): Promise<void>;
  delete(key: string): Promise<boolean>;
};
type Storage = { transaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> };

export class OperationStore {
  constructor(private readonly state: { storage: Storage }, _env?: unknown) {}
  async fetch(req: Request) {
    if (req.method !== "POST") return new Response(null, { status: 405 });
    const input = await req.json().catch(() => undefined) as Op | undefined;
    if (input?.op !== "status" && input?.op !== "observe" && !((input?.op === "reserve" || input?.op === "complete") &&
        typeof input.digest === "string" && /^sha256:[a-f0-9]{64}$/.test(input.digest))) return new Response(null, { status: 400 });
    const out = await this.state.storage.transaction(async tx => {
      const prior = await tx.get<Item>("record");
      const { next, out } = step(prior, input, Date.now());
      if (next) {
        await tx.put("record", next);
        if (!prior) await tx.setAlarm(next.until);
      }
      return out;
    });
    return Response.json({ out });
  }
  async alarm() {
    await this.state.storage.transaction(async tx => {
      const record = await tx.get<Item>("record");
      if (!record) return;
      if (record.until > Date.now()) await tx.setAlarm(record.until);
      else await tx.delete("record");
    });
  }
}

type Namespace = { idFromName(name: string): unknown; get(id: never): { fetch(url: string, init: RequestInit): Promise<Response> } };

export function durableOperations(namespace: Namespace): Operations {
  return adapter(async (id, input) => {
    const stub = namespace.get(namespace.idFromName(id) as never);
    const response = await stub.fetch("https://operation.invalid/command", {
      method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(2000),
      body: JSON.stringify(input),
    });
    if (!response.ok) throw new Error("Operation registry unavailable");
    return (await response.json() as { out: unknown }).out;
  });
}
