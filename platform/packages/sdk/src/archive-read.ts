/** Read only an organization's record keys and exact active values from each stopped file. */
import {
  canonicalJson, GrantRevision, RecordInventory, Sha256Ref, WriterBinding,
  type RecordArchive,
} from "@admetos/contracts";
import { HOME_BITS, MAX_RANGE_POSITIONS } from "@admetos/contracts/placement";
import { freezeJson } from "./json.js";
import { ImportWitness, Installation, installationActive, Stored } from "./local-rows.js";
import { decode, requireUtf8, writerChange } from "./owner-db.js";
import { startOf } from "./owner-range.js";
import { classify } from "./owner-rows.js";
import { compare, limits, type RangeBoundary } from "./range-order.js";
import { storeKey, type SQLiteConnection as DB } from "./storage.js";
import { parseJson } from "./transport.js";
import {
  ArchiveError, emit, emptyInventory, limit, measure, recordCount, requireArchive,
  type ArchiveSink, type ArchiveSourceRecord, type Collection, type Review,
} from "./archive-wire.js";

export interface ArchiveWriters {
  /** All current leaves in address order. Hold the source closed across all reads. */
  writers: readonly WriterBinding[];
  /** One dedicated connection per writer. Caller owns the connections. */
  connection(binding: WriterBinding): DB;
  /** Authoritative local lifetime and revision, pinned across the review. */
  grant: GrantRevision;
  /** Includes keys in previous installation lifetimes for this organization. */
  maxKeys: number;
  maxWriters: number;
}

/** Private scan. Do not distribute the grant or use this as an archive descriptor. */
export interface ArchiveScan extends Pick<RecordArchive, "inventory" | "bytes" | "recordsDigest"> {
  readonly grant: GrantRevision;
  readonly keys: number;
  readonly writers: number;
}

function coverage(appId: string, writers: readonly WriterBinding[], maximum: number) {
  requireArchive(Array.isArray(writers) && writers.length && writers.length <= MAX_RANGE_POSITIONS &&
    writers.length <= limit(maximum), "limit");
  const seen = new Set<string>();
  let tree: string | undefined, next: RangeBoundary = { home: 0 };
  const bindings = [];
  for (const value of writers) {
    const parsed = WriterBinding.safeParse(value);
    requireArchive(parsed.success, "source");
    const binding = freezeJson(parsed.data);
    tree ??= binding.treeId;
    const id = binding.ownerId.toLowerCase();
    requireArchive(binding.appId === appId && binding.treeId === tree && !seen.has(id) &&
      compare(startOf(binding), next) === 0, "source");
    seen.add(id);
    next = (binding.ownerVersion === 2 && binding.upper) || { home: limits(appId, binding.prefix).end };
    bindings.push(binding);
  }
  requireArchive(next.home === 2 ** HOME_BITS, "source");
  return bindings;
}

export function reader(db: DB, binding: WriterBinding) {
  requireUtf8(db);
  if (writerChange(db, binding)) throw new ArchiveError("source");
  const fetch = db.prepare(
    "SELECT substr(CAST(v AS BLOB),1,262145) AS payload FROM admetos_sdk_v1" +
    " WHERE k=? AND typeof(k)='text' AND typeof(v)='text' AND queue IS NULL AND at IS NULL");
  function read(key: string) {
    try {
      const raw = fetch.all(key)[0] as { payload: Uint8Array };
      const text = decode(raw.payload, 262144);
      const value = parseJson(text);
      if (JSON.stringify(value) === text) return value;
    } catch { /* Invalid storage cannot become a partial application record. */ }
    throw new ArchiveError("source");
  }
  return {
    db, binding,
    witness(org: string) {
      const parsed = ImportWitness.safeParse(read(storeKey("record-import", binding.appId, org)));
      requireArchive(parsed.success, "destination");
      return parsed.data;
    },
    installation(org: string) {
      const parsed = Installation.safeParse(read(storeKey("installation", binding.appId, org)));
      requireArchive(parsed.success && installationActive(parsed.data), "source");
      return parsed.data;
    },
    record(key: string) {
      const raw = read(key);
      const parsed = Stored.safeParse(raw);
      requireArchive(parsed.success && canonicalJson(parsed.data) === canonicalJson(raw), "source");
      return parsed.data;
    },
  };
}

type Reader = ReturnType<typeof reader>;
interface KeyBudget { remaining: number }

/** Store keys sort the ASCII URN before the lifetime. Delay reading each value until it wins the merge. */
export function cursor(input: Reader, orgId: string, grant: GrantRevision, gate: Review, budget: KeyBudget) {
  const { db, binding } = input;
  const prefix = storeKey("record", orgId).slice(0, -1);
  // ',' is the separator after the complete encoded organization. '-' is the next byte.
  const until = prefix + "-";
  let key = prefix + ",", subject = "";
  const seek = db.prepare("SELECT substr(CAST(k AS BLOB),1,4097) AS name FROM admetos_sdk_v1" +
    " WHERE k>? AND k<? ORDER BY k LIMIT 1");
  return {
    get subject() { return subject; },
    advance() {
      for (;;) {
        gate.active();
        const entry = seek.all(key, until)[0] as { name: Uint8Array } | undefined;
        if (!entry) return false;
        requireArchive(budget.remaining-- > 0, "limit");
        let parts: string[];
        try {
          key = decode(entry.name, 4096);
          classify(binding, key);
          parts = JSON.parse(key);
        } catch { throw new ArchiveError("source"); }
        requireArchive(parts[2] === "record" && parts[3] === orgId, "source");
        if (parts[5] === grant.installationId) {
          subject = parts[4]!;
          return true;
        }
      }
    },
    row(fresh = false): ArchiveSourceRecord {
      const { schemaVersion, version, value, viewRevision } = input.record(key);
      requireArchive(!fresh || viewRevision === undefined, "destination");
      return { orgId, subject, schemaVersion, version, value };
    },
  };
}

type Cursor = ReturnType<typeof cursor>;

// Only the winning source advances. Memory for the merge is one key per open file, independent of record sizes.
function* merge(inputs: Cursor[]) {
  const heap = inputs.filter(c => c.advance());
  function down(i: number) {
    const head = heap[i]!;
    for (let child = 2*i+1; child < heap.length; child = 2*i+1) {
      if (child+1 < heap.length && heap[child+1]!.subject < heap[child]!.subject) child++;
      if (head.subject <= heap[child]!.subject) break;
      heap[i] = heap[child]!;
      i = child;
    }
    heap[i] = head;
  }
  for (let i = Math.floor(heap.length / 2) - 1; i >= 0; i--) down(i);
  while (heap.length) {
    const first = heap[0]!;
    yield first.row();
    if (!first.advance()) {
      const last = heap.pop()!;
      if (!heap.length) break;
      heap[0] = last;
    }
    down(0);
  }
}

function readAll<T>(defs: Collection, orgId: string, source: ArchiveWriters, gate: Review,
                    process: (rows: Iterable<ArchiveSourceRecord>, grant: GrantRevision) => T, pinned?: GrantRevision) {
  const { writers, connection, maxKeys, maxWriters } = source;
  const parsed = GrantRevision.safeParse(source.grant);
  requireArchive(parsed.success && (!pinned || canonicalJson(parsed.data) === canonicalJson(pinned)), "source");
  const grant = freezeJson(parsed.data);
  const budget = { remaining: limit(maxKeys) };
  const files = coverage(defs.id, writers, maxWriters);
  const opened: DB[] = [];
  const active: Array<ReturnType<Reader["installation"]>> = [];
  let image: string | undefined;
  gate.permitted();
  try {
    const inputs = files.map(binding => {
      gate.active();
      const db = connection(binding);
      db.exec("BEGIN");
      opened.push(db);
      const input = reader(db, binding);
      const installation = input.installation(orgId);
      const { copy: unused, ...effective } = installation;
      const current = canonicalJson(effective);
      image ??= current;
      requireArchive(image === current && canonicalJson(grant) === canonicalJson(effective.grant), "source");
      active.push(installation);
      return cursor(input, orgId, grant, gate, budget);
    });
    const result = process(merge(inputs), grant);
    requireArchive(active.every(value => installationActive(value)), "source");
    return { result, keys: maxKeys - budget.remaining, writers: files.length };
  } finally {
    // Never commit on an export connection. Attempt to close every read transaction on all exits.
    let ok = true;
    for (const db of opened.reverse()) {
      try { db.exec("ROLLBACK"); } catch { ok = false; }
    }
    requireArchive(ok, "source");
  }
}

export function scanWriters(defs: Collection, identity: Pick<RecordInventory, "orgId" | "snapshotId">,
                            source: ArchiveWriters, gate: Review): ArchiveScan {
  const inventory = emptyInventory(defs, identity, gate);
  const { result, keys, writers } = readAll(defs, inventory.orgId, source, gate, (rows, grant) =>
    ({ ...measure(defs, inventory, rows, gate), grant }));
  return freezeJson({ ...result, keys, writers });
}

export function exportWriters(defs: Collection, scan: ArchiveScan, source: ArchiveWriters,
                              write: ArchiveSink, gate: Review) {
  requireArchive(typeof write === "function", "output");
  const parsed = RecordInventory.safeParse(scan.inventory);
  const pinned = GrantRevision.safeParse(scan.grant);
  const hash = Sha256Ref.safeParse(scan.recordsDigest);
  requireArchive(parsed.success, "inventory");
  requireArchive(pinned.success, "source");
  requireArchive(hash.success, "digest");
  const inventory = freezeJson(parsed.data);
  const bytes = limit(scan.bytes), count = recordCount(defs, inventory);
  requireArchive(count <= gate.maxRecords && count <= limit(source.maxKeys) && bytes <= gate.maxBytes &&
    count <= bytes - new TextEncoder().encode(canonicalJson(inventory)).length - 1, "limit");
  const { result } = readAll(defs, inventory.orgId, source, gate, rows => {
    const archive = emit(defs, inventory, rows, { ...gate, maxBytes: bytes }, write);
    requireArchive(archive.bytes === bytes && archive.recordsDigest === hash.data, "digest");
    return archive;
  }, pinned.data);
  return result;
}
