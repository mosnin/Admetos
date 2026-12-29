import {
  MCP_NATIVE_OPERATION_KEY, MCP_READ_CHECK_LIMIT, McpReadNames, McpPreparedReads, Slug, TaintLabel, ToolName, resolveMcpName,
} from "@admetos/contracts";
import type { GatewayReply } from "./mcp-client.js";
import { parseJson, record, TooLarge } from "./mcp-wire.js";

export interface GatewayRead {
  /** Exact canonical or native product name. Core tools are excluded. */
  name: string;
  arguments?: Record<string, unknown>;
}

export interface GatewayReadBatch {
  token: string;
  signal: AbortSignal;
  /** One to eight independent reads. Outputs cannot supply later inputs. */
  reads: readonly GatewayRead[];
  /** Default three. One schedules sequentially. */
  concurrency?: number;
  /** The same input provenance applies to the entire group. */
  untrustedInput?: TaintLabel;
}

export interface GatewayPreparedBatch extends GatewayReadBatch {
  /** Exact, complete, in-order inspection of these independent reads. */
  prepared: McpPreparedReads;
}

export type GatewayReadOutcome = { index: number; name: string } & (
  | { state: "success"; receipt: string; result: Record<string, unknown> }
  | { state: "tool_error" | "rpc_error"; reply: GatewayReply }
  | { state: "http_error"; status: number }
  | { state: "not_sent" | "interrupted" | "unconfirmed" | "too_large" }
);

export interface GatewayReadReport {
  /** True only if every read returned a complete result with a policy reference. */
  complete: boolean;
  /** Same order and length as reads. Treat all returned product data as untrusted. */
  outcomes: GatewayReadOutcome[];
}

const provenance = TaintLabel.strict().optional();
const encoder = new TextEncoder();
export const MCP_READ_REPLY_BYTES = 512 * 1024;
const invalid = () => new TypeError("Supply 1–8 independent product reads, valid provenance and concurrency 1–3");

export function snapshotReadNames(names: readonly string[]) {
  const selected = Array.isArray(names) && names.length <= MCP_READ_CHECK_LIMIT && McpReadNames.safeParse(names);
  if (!selected || !selected.success) throw new TypeError("Supply 1–6 distinct canonical product read names");
  return selected.data;
}

function prepare(input: GatewayRead) {
  if (!record(input) || Object.keys(input).some(k => k !== "name" && k !== "arguments")) throw invalid();
  const name = input.name;
  const split = typeof name === "string" && name.length <= 192 && resolveMcpName(name);
  if (!split || split.appId === "admetos" || !Slug.safeParse(split.appId).success || !ToolName.safeParse(split.tool).success) throw invalid();
  const args = input.arguments === undefined ? {} : input.arguments;
  if (!record(args)) throw invalid();
  // Snapshot every input before the first send. Do not silently turn
  // invalid numbers into null or drop fields during serialization.
  let value;
  try {
    const text = JSON.stringify(args, (_key, v) => {
      if (typeof v === "number" ? !Number.isFinite(v) : ["function", "undefined", "symbol"].includes(typeof v)) throw invalid();
      return v;
    });
    if (encoder.encode(text).byteLength > 64 * 1024) throw invalid();
    value = parseJson(text);
  } catch { throw invalid(); }
  if (!record(value) || Object.hasOwn(value, MCP_NATIVE_OPERATION_KEY) || Object.hasOwn(value, "idempotencyKey") ||
      Object.hasOwn(value, "ifReadMatches")) throw invalid();
  return { name, arguments: value };
}

type Send = (id: number, args: GatewayRead & { untrustedInput?: TaintLabel; ifReadMatches?: string }) => Promise<GatewayReply>;

type Input = Omit<GatewayReadBatch, "token">;
type Prepared = Omit<GatewayPreparedBatch, "token">;

/** Snapshot every argument before I/O, including before an OAuth
 * refresh. Reject attempts to silently downgrade a conditional group. */
export function snapshotReads(input: Input, requireGuards: false): Input;
export function snapshotReads(input: Prepared, requireGuards: true): Prepared;
export function snapshotReads(input: Input, requireGuards: boolean): Input | Prepared;
export function snapshotReads(input: Input, requireGuards: boolean): Input | Prepared {
  const { reads, signal, concurrency = 3, untrustedInput } = input;
  signal.throwIfAborted();
  if ("requireAllTickets" in input || "ifReadMatches" in input || !Array.isArray(reads) || reads.length < 1 || reads.length > (requireGuards ? MCP_READ_CHECK_LIMIT : 8) ||
      !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 3) throw invalid();
  const label = provenance.safeParse(untrustedInput);
  if (!label.success) throw invalid();
  const snapshot = { signal, concurrency, reads: Array.from(reads, prepare), ...(label.data ? { untrustedInput: label.data } : {}) };
  const mismatch = () => new TypeError("Use readPrepared with a complete version 2 check for these exact names in order");
  if (!requireGuards) {
    if ("prepared" in input) throw mismatch();
    return snapshot;
  }
  if (!("prepared" in input) || !record(input.prepared) || !Array.isArray(input.prepared.reads) ||
      input.prepared.reads.length !== snapshot.reads.length) throw mismatch();
  const result = McpPreparedReads.safeParse(input.prepared);
  if (!result.success || !result.data.complete ||
      result.data.reads.some((row, i) => row.state !== "listed" || row.name !== snapshot.reads[i]!.name)) throw mismatch();
  return { ...snapshot, prepared: result.data };
}

/** Scheduling only. One HTTP request, policy decision, quota and scoped
 * product exchange per admitted read. No calls or retries on another path. */
export async function runReads(input: GatewayReadBatch, send: Send, requireGuards = false): Promise<GatewayReadReport> {
  const snapshot = snapshotReads(input, requireGuards);
  const { reads: items, signal, concurrency = 3, untrustedInput } = snapshot;
  const prepared = "prepared" in snapshot ? snapshot.prepared : undefined;
  const outcomes: GatewayReadOutcome[] = items.map(({ name }, index) => ({ index, name, state: "not_sent" }));
  let next = 0, stopped = false;
  async function run() {
    while (!stopped && !signal.aborted && next < items.length) {
      const index = next++;
      const item = items[index]!;
      const base = { index, name: item.name };
      try {
        const guard = prepared?.reads[index];
        if (requireGuards && guard?.state !== "listed") throw invalid();
        const reply = await send(index + 1, { ...item, ...(untrustedInput ? { untrustedInput } : {}),
          ...(guard?.state === "listed" ? { ifReadMatches: guard.ifReadMatches } : {}) });
        if ([401, 403, 404, 429].includes(reply.status) || reply.error?.code === -32029 || reply.error?.code === -32601) stopped = true;
        if (reply.status !== 200) outcomes[index] = { ...base, state: "http_error", status: reply.status };
        else if (reply.error) outcomes[index] = { ...base, state: "rpc_error", reply };
        else if (reply.result?.isError === true) outcomes[index] = { ...base, state: "tool_error", reply };
        else if (reply.result && (reply.result.isError === undefined || reply.result.isError === false) &&
                 Array.isArray(reply.result.content) && reply.receipt) {
          outcomes[index] = { ...base, state: "success", result: reply.result, receipt: reply.receipt };
        } else outcomes[index] = { ...base, state: "unconfirmed" };
      } catch (error) {
        outcomes[index] = { ...base, state: signal.aborted ? "interrupted" : error instanceof TooLarge ? "too_large" : "unconfirmed" };
      }
      if (requireGuards && outcomes[index]!.state !== "success") stopped = true;
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run));
  return { complete: outcomes.every(item => item.state === "success"), outcomes };
}
