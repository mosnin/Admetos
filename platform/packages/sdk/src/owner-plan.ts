/** Offline copy prices on an already authenticated, stopped writer history. */
import { OperationKey, type WriterJoin } from "@admetos/contracts";
import * as z from "zod";
import { freezeJson } from "./json.js";
import type { Place } from "./owner-history.js";
import type { WriterMeasure } from "./owner-measure.js";

export interface WriterLoad extends WriterMeasure {
  readonly snapshot: string;
  /** One nonnegative additive measure for the same interval across every writer. */
  readonly units: number;
  /** Operator comparison of all shared rows and schedules. Null prohibits movement. */
  readonly agreement: string | null;
}

export interface JoinWindow {
  readonly snapshot: string;
  /** One observation per current writer in directory order. */
  readonly loads: readonly WriterLoad[];
  readonly targetWriters: number;
  /** Total destination key, value and queue bytes, counting every copy. */
  readonly maxCopiedBytes: number;
  /** Limit on one resulting writer. Existing writers must already fit. */
  readonly maxUnits: number;
  /** Input ceilings for a single step. Shared rows occur twice in the input. */
  readonly maxRows: number;
  readonly maxSharedRows: number;
  readonly maxBytes: number;
}

export interface JoinStep {
  /** Find this retired parent among current pairs after confirming the preceding steps. */
  readonly parentId: string;
  /** Original writer positions in [first, middle) and [middle, end). */
  readonly first: number;
  readonly middle: number;
  readonly end: number;
  readonly units: number;
  readonly records: number;
  readonly counts: Readonly<WriterJoin["counts"]>;
}

export interface JoinPlan {
  readonly window: JoinWindow;
  readonly steps: readonly JoinStep[];
  /** Number of writers after just the proposed steps. */
  readonly after: number;
  /** Ignoring the aggregate byte budget and target. All local constraints still hold. */
  readonly minimumWriters: number;
  readonly reason: "target" | "budget" | "constraints";
  /** Least additional price of one more step, if any is possible. */
  readonly nextBytes: number | null;
  readonly copiedBytes: number;
  readonly copiedRows: number;
  readonly recordCopies: number;
  readonly savedSharedBytes: number;
  readonly savedSharedRows: number;
}

const count = z.number().int().nonnegative();
const observation: z.ZodType<WriterLoad> = z.strictObject({
  ownerId: z.uuidv4(), snapshot: OperationKey, agreement: OperationKey.nullable(),
  records: count, rows: count, bytes: count, sharedRows: count, sharedBytes: count, units: count,
}).refine(({ rows, bytes, records, sharedRows, sharedBytes }) =>
  sharedRows <= rows && records <= rows - sharedRows && sharedBytes >= sharedRows &&
  (sharedRows === 0) === (sharedBytes === 0) && bytes - sharedBytes >= rows - sharedRows &&
  (rows === sharedRows) === (bytes === sharedBytes), "Inconsistent writer inventory");
const options: z.ZodType<JoinWindow> = z.strictObject({
  snapshot: OperationKey, loads: z.array(observation), targetWriters: count.positive(),
  maxCopiedBytes: count, maxUnits: count, maxRows: count, maxSharedRows: count, maxBytes: count,
}).refine(w => w.targetWriters <= w.loads.length && w.maxSharedRows <= Math.floor(w.maxRows / 2),
  "Unattainable target or inconsistent input limits");

interface Subtree {
  place: Place;
  first: number;
  end: number;
  load: Omit<WriterLoad,"snapshot" | "ownerId"> | null;
}

function combine(a: Subtree, b: Subtree, p: Place, w: JoinWindow, choices: JoinStep[]): Subtree["load"] {
  const x = a.load, y = b.load;
  if (!x || !y || !x.agreement || x.agreement !== y.agreement ||
      x.units > w.maxUnits - y.units || x.sharedRows > w.maxSharedRows ||
      x.rows > w.maxRows - y.rows || x.bytes > w.maxBytes - y.bytes) return null;
  const { sharedRows: shared, sharedBytes, agreement } = x;
  const units = x.units + y.units, records = x.records + y.records;
  const sourceBytes = x.bytes + y.bytes;
  const rows = x.rows + y.rows - shared, bytes = sourceBytes - sharedBytes;
  choices.push({
    parentId: p.binding.ownerId, first: a.first, middle: b.first, end: b.end, units, records,
    counts: { left: x.rows, right: y.rows, shared, target: rows, sourceBytes, sharedBytes, targetBytes: bytes },
  });
  return { units, records, agreement, rows, bytes, sharedRows: shared, sharedBytes };
}

/** Internal. Leaves and active ancestry come from the same immutable replay. */
export function priceJoins(leaves: readonly Place[], input: JoinWindow): JoinPlan {
  if (!Array.isArray(input.loads) || input.loads.length !== leaves.length) {
    throw new TypeError("Expected one measurement per current writer");
  }
  const window = options.parse(input);
  const previous = new Map<string, WriterLoad>();
  const stack: Subtree[] = [], choices: JoinStep[] = [];
  for (const [i, place] of leaves.entries()) {
    const load = window.loads[i]!;
    if (load.ownerId !== place.binding.ownerId || load.snapshot !== window.snapshot) {
      throw new TypeError("Wrong writer or snapshot in inventory");
    }
    if (load.units > window.maxUnits) throw new RangeError("Existing writer exceeds the load ceiling");
    if (load.agreement !== null) {
      const other = previous.get(load.agreement);
      if (other && (other.sharedRows !== load.sharedRows || other.sharedBytes !== load.sharedBytes)) {
        throw new TypeError("Inconsistent shared image dimensions");
      }
      previous.set(load.agreement, load);
    }
    stack.push({ first: i, end: i + 1, place, load });
    // Recognize each complete branch once, without following an entire
    // ancestor chain per leaf. A blocked descendant blocks the whole span.
    while (stack.length >= 2) {
      const a = stack[stack.length-2]!, b = stack[stack.length-1]!;
      const p = a.place.parent;
      if (!p || p !== b.place.parent) break;
      stack.length -= 2;
      stack.push({ place: p, first: a.first, end: b.end, load: combine(a,b,p,window,choices) });
    }
  }
  if (stack.length !== 1 || stack[0]!.place.parent) throw new TypeError("Incomplete writer tree");
  // A parent copies every exclusive byte of each child plus one identical
  // shared image. Its price cannot be smaller. Break ties by span so the
  // cheapest k nodes are dependency-closed for every k, even for empty files.
  const price = (step: JoinStep) => step.counts.targetBytes;
  const width = (step: JoinStep) => step.end - step.first;
  choices.sort((a,b) => price(a) - price(b) || width(a) - width(b) || a.first - b.first);
  let after = leaves.length, copiedBytes = 0, copiedRows = 0, recordCopies = 0;
  let savedSharedRows = 0, savedSharedBytes = 0;
  const steps: JoinStep[] = [];
  for (const step of choices) {
    if (after <= window.targetWriters || price(step) > window.maxCopiedBytes - copiedBytes) break;
    steps.push(step);
    copiedBytes += price(step);
    // Every destination row occupies at least one byte. All five totals
    // therefore fit the same safe integer bound as the approved byte budget.
    copiedRows += step.counts.target;
    recordCopies += step.records;
    savedSharedRows += step.counts.shared;
    savedSharedBytes += step.counts.sharedBytes;
    after--;
  }
  const nextBytes = choices[steps.length]?.counts.targetBytes ?? null;
  const reason = after === window.targetWriters ? "target" : nextBytes === null ? "constraints" : "budget";
  return freezeJson<JoinPlan>({ window, steps, after, minimumWriters: leaves.length - choices.length,
    nextBytes, reason, copiedBytes, copiedRows, recordCopies, savedSharedRows, savedSharedBytes });
}
