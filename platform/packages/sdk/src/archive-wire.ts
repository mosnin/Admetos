/** A local, synchronous UTF-8 JSON Lines profile. Kept off the request path. */
import { createHash } from "node:crypto";
import {
  ArchivedRecord, RecordArchive, RecordInventory, canonicalJson, parseUrn,
} from "@admetos/contracts";
import type { ZodObject } from "zod";
import { freezeJson, validateShape, type Application } from "./definition.js";
import { encodeJson, parseJson } from "./transport.js";

const encoder = new TextEncoder();
const storedLimit = 256 * 1024;
const lineLimit = storedLimit + 512;
const chunkLimit = 1024 * 1024;

export interface ArchiveKind {
  kind: string;
  schemaVersion: number;
  /** Reuse the product schema from records(). The file cannot supply a schema. */
  schema: ZodObject;
}

export interface ArchiveReview {
  maxRecords: number;
  maxBytes: number;
  signal?: AbortSignal;
  /** Synchronous check against the host's approved snapshot and plan. Rechecked before returning or committing. */
  current(): boolean;
  /** Mandatory, pure product policy for this operation. Reject the whole set on any refusal. */
  allow(record: Readonly<ArchivedRecord>): boolean;
}

/** An operator-owned temporary output. Return the number of bytes written. Publish only after success. */
export type ArchiveSink = (chunk: Uint8Array) => number;
export interface ArchiveSourceRecord extends ArchivedRecord {
  orgId: string;
  schemaVersion: number;
}

export type ArchiveIssue = "inventory" | "limit" | "decision" | "record" | "order" | "encoding" |
  "counts" | "digest" | "output" | "source" | "destination";

/** No record values, subjects or parser errors in the diagnostic. The header is line one. */
export class ArchiveError extends Error {
  constructor(readonly issue: ArchiveIssue, readonly line?: number) {
    super("Record archive " + issue + (line === undefined ? "" : " at line " + line));
    this.name = "ArchiveError";
  }
}

export function requireArchive(ok: unknown, issue: ArchiveIssue, line?: number): asserts ok {
  if (!ok) throw new ArchiveError(issue, line);
}

export function limit(n: number) {
  requireArchive(Number.isSafeInteger(n) && n >= 0, "limit");
  return n;
}

export function collection(app: Application, definitions: readonly ArchiveKind[]) {
  const { id, objects } = app.manifest;
  const kinds = new Map<string, ArchiveKind & { is: string }>();
  requireArchive(objects.length && definitions.length === objects.length, "inventory");
  for (const { kind, schema, schemaVersion } of definitions) {
    const object = objects.find(o => o.kind === kind);
    requireArchive(object && !kinds.has(kind) && schema?.shape && Number.isSafeInteger(schemaVersion) &&
      schemaVersion > 0, "inventory");
    kinds.set(kind, { kind, schema, schemaVersion, is: object.is });
  }
  return { app, id, kinds };
}

export type Collection = ReturnType<typeof collection>;

function scalarValues(value: unknown): boolean {
  // Call only after the shared transport's depth, JSON and node checks.
  if (typeof value === "string") return !/[\ud800-\udfff]/u.test(value);
  if (typeof value === "number") return !Number.isInteger(value) || Number.isSafeInteger(value);
  if (!value || typeof value !== "object") return true;
  for (const [name, child] of Object.entries(value)) {
    if (!scalarValues(name) || !scalarValues(child)) return false;
  }
  return true;
}

function copied<T>(value: T, parse: (data: unknown) => T) {
  try {
    const input = JSON.parse(encodeJson(value));
    const parsed = parse(input);
    if (canonicalJson(parsed) === canonicalJson(input)) return freezeJson(parsed);
  } catch { /* No parser details in errors. */ }
  throw new ArchiveError("inventory");
}

export function approved(value: RecordArchive) {
  return copied(value, v => RecordArchive.parse(v));
}

function synchronous(value: unknown) {
  if (value && typeof (value as { then?: unknown }).then === "function") {
    void Promise.resolve(value).catch(() => {});
    return undefined;
  }
  return value;
}

export function reviewer(input: ArchiveReview) {
  const { maxRecords, maxBytes, current, allow, signal } = input;
  limit(maxRecords);
  limit(maxBytes);
  requireArchive(typeof current === "function" && typeof allow === "function", "decision");
  const active = () => signal?.throwIfAborted();
  function permitted(record?: ArchivedRecord, line?: number) {
    active();
    let ok = false;
    try { ok = synchronous(record ? allow(record) : current()) === true; } catch { /* refuse */ }
    active();
    requireArchive(ok, "decision", line);
  }
  return { maxRecords, maxBytes, permitted, active };
}

export type Review = ReturnType<typeof reviewer>;

function encoded(value: unknown, line: number) {
  const bytes = encoder.encode(canonicalJson(value) + "\n");
  requireArchive(bytes.length <= lineLimit, "limit", line);
  return bytes;
}

function productRow(value: unknown, defs: Collection, line: number) {
  try {
    const source = JSON.parse(encodeJson(value, lineLimit));
    const row = ArchivedRecord.parse(source);
    const target = parseUrn(row.subject)!;
    const def = defs.kinds.get(target.kind);
    if (target.app === defs.id && def && scalarValues(row.value) &&
        canonicalJson(row) === canonicalJson(source) &&
        (row.value === null || validateShape(def.schema, row.value) !== undefined)) {
      const stored = encodeJson({ schemaVersion: def.schemaVersion, version: row.version, value: row.value }, storedLimit);
      return { row: freezeJson(row), def, stored };
    }
  } catch { /* Product and storage errors can contain the whole value. */ }
  throw new ArchiveError("record", line);
}

export function recordCount(defs: Collection, inventory: RecordInventory) {
  requireArchive(inventory.appId === defs.id && defs.kinds.size === inventory.kinds.length, "inventory");
  let remaining = 0;
  for (const k of inventory.kinds) {
    const local = defs.kinds.get(k.kind);
    requireArchive(local && local.is === k.is && local.schemaVersion === k.schemaVersion, "inventory");
    remaining += k.live + k.deleted;
  }
  return remaining;
}

/** Shared accounting. A consumer may only stage a validated row inside a private transaction. */
function sequence(defs: Collection, input: RecordInventory, gate: Review, expected?: RecordArchive) {
  const inventory = copied(input, v => RecordInventory.parse(v));
  const left = new Map(inventory.kinds.map(k => [k.kind, { live: k.live, deleted: k.deleted }]));
  let remaining = recordCount(defs, inventory);
  const ceiling = expected?.bytes ?? gate.maxBytes;
  requireArchive(ceiling <= gate.maxBytes && remaining <= gate.maxRecords, "limit");
  const header = encoded(inventory, 1);
  let bytes = header.length, line = 1, previous = "";
  requireArchive(remaining <= ceiling - bytes, "limit");
  gate.permitted();
  const file = createHash("sha256").update(header), rows = createHash("sha256");
  return {
    header, inventory,
    next(value: unknown, text?: string, version?: number) {
      line++;
      gate.active();
      requireArchive(remaining > 0, "counts", line);
      const { row, stored, def } = productRow(value, defs, line);
      requireArchive(version === undefined || def.schemaVersion === version, "source", line);
      requireArchive(row.subject > previous, "order", line);
      previous = row.subject;
      const category = row.value === null ? "deleted" : "live";
      requireArchive(--left.get(def.kind)![category] >= 0, "counts", line);
      remaining--;
      const body = canonicalJson(row);
      requireArchive(text === undefined || body === text, "encoding", line);
      const chunk = encoder.encode(body + "\n");
      requireArchive(chunk.length <= lineLimit && chunk.length <= ceiling - bytes, "limit", line);
      bytes += chunk.length;
      file.update(chunk);
      rows.update(chunk);
      gate.permitted(row, line);
      return { row, stored, chunk };
    },
    finish() {
      requireArchive(!remaining, "counts");
      const result = freezeJson({
        inventory, bytes, digest: "sha256:" + file.digest("hex"), recordsDigest: "sha256:" + rows.digest("hex"),
      });
      requireArchive(!expected || canonicalJson(result) === canonicalJson(expected), "digest");
      gate.permitted();
      return result;
    },
  };
}

const sourceFields = new Set(["orgId", "schemaVersion", "subject", "version", "value"]);

export function emit(defs: Collection, inventory: RecordInventory, source: Iterable<ArchiveSourceRecord>,
                     gate: Review, write?: ArchiveSink, expected?: RecordArchive) {
  const seq = sequence(defs, inventory, gate, expected);
  let line = 1;
  function send(chunk: Uint8Array) {
    if (!write) return;
    const n = chunk.length;
    try {
      if (synchronous(write(chunk)) === n) return;
    } catch { /* Sink errors should not contain bytes in a diagnostic. */ }
    throw new ArchiveError("output", line);
  }
  send(seq.header);
  for (const sourceRow of source) {
    line++;
    let value: ArchiveSourceRecord;
    try { value = JSON.parse(encodeJson(sourceRow, lineLimit + 1024)); }
    catch { throw new ArchiveError("source", line); }
    requireArchive(value && value.orgId === seq.inventory.orgId && Number.isSafeInteger(value.schemaVersion) &&
      Object.keys(value).every(k => sourceFields.has(k)), "source", line);
    const { subject, version, value: data } = value;
    const { chunk } = seq.next({ subject, version, value: data }, undefined, value.schemaVersion);
    send(chunk);
  }
  return seq.finish();
}

function* lines(source: Iterable<Uint8Array>, bytes: number, gate: Review) {
  const buffer = new Uint8Array(Math.min(lineLimit, bytes));
  // Preserve the BOM as a character so exact canonical spelling can reject it.
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let used = 0, line = 1;
  for (const block of source) {
    gate.active();
    requireArchive(block instanceof Uint8Array && block.length && block.length <= chunkLimit &&
      block.length <= bytes, "limit", line);
    bytes -= block.length;
    for (let i = 0; i < block.length;) {
      const end = block.indexOf(10, i);
      const part = block.subarray(i, end < 0 ? block.length : end);
      requireArchive(used + part.length < lineLimit, "limit", line);
      buffer.set(part, used);
      used += part.length;
      if (end < 0) break;
      let text: string;
      try { text = decoder.decode(buffer.subarray(0, used)); }
      catch { throw new ArchiveError("encoding", line); }
      requireArchive(text.length, "encoding", line);
      yield text;
      line++;
      used = 0;
      i = end + 1;
    }
  }
  requireArchive(!used && !bytes, "encoding", line);
}

export function consume(defs: Collection, expected: RecordArchive, source: Iterable<Uint8Array>, gate: Review,
                        stage?: (record: ArchivedRecord, stored: string) => void) {
  const seq = sequence(defs, expected.inventory, gate, expected);
  let line = 0;
  for (const text of lines(source, expected.bytes, gate)) {
    if (++line === 1) {
      requireArchive(text === canonicalJson(seq.inventory), "inventory", 1);
      continue;
    }
    let parsed: unknown;
    try { parsed = parseJson(text); } catch { throw new ArchiveError("encoding", line); }
    const { row, stored } = seq.next(parsed, text);
    stage?.(row, stored);
  }
  return seq.finish();
}

/** Check the entire header before the first file opens. Counts can only increase its size. */
export function emptyInventory(defs: Collection, identity: Pick<RecordInventory, "orgId" | "snapshotId">, gate: Review) {
  const parsed = RecordInventory.safeParse({
    archiveVersion: 1, appId: defs.id, orgId: identity.orgId, snapshotId: identity.snapshotId,
    kinds: [...defs.kinds.keys()].sort().map(k => {
      const { kind, is, schemaVersion } = defs.kinds.get(k)!;
      return { kind, is, schemaVersion, live: 0, deleted: 0 };
    }),
  });
  requireArchive(parsed.success, "inventory");
  requireArchive(encoded(parsed.data, 1).length <= gate.maxBytes, "limit");
  return parsed.data;
}

/** Establish totals before the first byte is written. The inventory is private to this scan. */
export function measure(defs: Collection, inventory: RecordInventory, source: Iterable<ArchiveSourceRecord>, gate: Review) {
  const counts = new Map(inventory.kinds.map(k => [k.kind, k]));
  const hash = createHash("sha256");
  let previous = "", bytes = 0, line = 1;
  gate.permitted();
  for (const { orgId, subject, schemaVersion, value, version } of source) {
    gate.active();
    requireArchive(line <= gate.maxRecords, "limit", line + 1);
    const { row, def } = productRow({ subject, version, value }, defs, ++line);
    requireArchive(inventory.orgId === orgId && def.schemaVersion === schemaVersion, "source", line);
    requireArchive(subject > previous, "order", line);
    previous = subject;
    counts.get(def.kind)![row.value === null ? "deleted" : "live"]++;
    const chunk = encoded(row, line);
    requireArchive(chunk.length <= gate.maxBytes - bytes, "limit", line);
    gate.permitted(row, line);
    bytes += chunk.length;
    hash.update(chunk);
  }
  const size = encoded(inventory, 1).length;
  requireArchive(size <= gate.maxBytes - bytes, "limit");
  gate.permitted();
  return freezeJson({ inventory, bytes: bytes + size, recordsDigest: "sha256:" + hash.digest("hex") });
}
