/** Shared checks for dedicated local writer files. Only fixed names enter SQL text. */
import { canonicalJson, WriterBinding, WriterJoin, WriterSplit } from "@admetos/contracts";
import { freezeJson } from "./json.js";
import type { WriterChange } from "./owner-history.js";
import { headerKey } from "./owner-rows.js";
import { storageSchema, type DatabaseName } from "./sqlite-schema.js";
import type { SQLiteConnection as DB } from "./storage.js";

export class OwnerUnavailable extends Error {
  constructor() { super("Physical owner changed or unavailable"); }
}

function databases(db: DB) {
  return db.prepare("PRAGMA database_list").all() as { name: string; file: string }[];
}

export function dedicated(db: DB) {
  const files = databases(db);
  if (!files.find((d) => d.name === "main")?.file || files.some((d) => d.name !== "main" && d.name !== "temp") ||
      db.prepare("SELECT 1 FROM sqlite_temp_schema LIMIT 1").all().length) {
    throw new TypeError("Use a dedicated connection to one on-disk database");
  }
}

export function objects(db: DB, name: DatabaseName) {
  return db.prepare("SELECT sql FROM " + name + ".sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type DESC").all() as { sql: string }[];
}

export function assertSchema(db: DB, name: DatabaseName) {
  const current = objects(db, name);
  const expected = storageSchema().map((s) => s.replace(" IF NOT EXISTS", ""));
  if (current.length !== expected.length || expected.some((sql, i) => current[i]?.sql !== sql)) {
    throw new Error("Unexpected schema for a dedicated owner");
  }
}

export function requireJournal(db: DB, name: DatabaseName) {
  const mode = db.prepare("PRAGMA " + name + ".journal_mode").all()[0] as { journal_mode: string };
  const sync = db.prepare("PRAGMA " + name + ".synchronous").all()[0] as { synchronous: number };
  if (mode.journal_mode !== "delete" || ![2, 3].includes(sync.synchronous)) {
    throw new Error("Offline writer changes requires DELETE journals and FULL or EXTRA sync");
  }
}

export function write<T>(db: DB, action: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = action();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    // An ambiguous commit must be resolved from the original database, never inferred from an exception.
    try { db.exec("ROLLBACK"); } catch { /* The engine may already have rolled back or committed. */ }
    throw error;
  }
}

export function insertHead(db: DB, name: DatabaseName, state: WriterBinding | WriterChange) {
  db.prepare("INSERT INTO " + name + ".admetos_sdk_v1 (k,v) VALUES (?,?)").run(headerKey, canonicalJson(state));
}

export function count(db: DB, name: DatabaseName) {
  const row = db.prepare("SELECT count(*) AS n FROM " + name + ".admetos_sdk_v1").all()[0] as { n: number };
  return row.n;
}

/** Reconstruct one file's retained decision. Both sides of a join retain it. */
export function readChange(db: DB, binding: WriterBinding, name: DatabaseName = "main"): WriterChange | null {
  const sql = "SELECT v FROM " + name + ".admetos_sdk_v1 WHERE k=? AND queue IS NULL AND at IS NULL" +
    " AND typeof(v)='text' AND length(CAST(v AS BLOB))<=262144 AND instr(v, char(0))=0";
  const row = db.prepare(sql).all(headerKey)[0] as { v: string } | undefined;
  if (!row) throw new OwnerUnavailable();
  const expected = canonicalJson(binding);
  if (row.v === expected) return null;
  let value: unknown;
  try { value = JSON.parse(row.v); } catch { throw new OwnerUnavailable(); }
  if (value && typeof value === "object" && "joinVersion" in value) {
    const read = WriterJoin.safeParse(value);
    if (!read.success || row.v !== canonicalJson(read.data)) throw new OwnerUnavailable();
    const { left, right } = read.data.pair;
    if (canonicalJson(left) !== expected && canonicalJson(right) !== expected) throw new OwnerUnavailable();
    return freezeJson(read.data);
  }
  const read = WriterSplit.safeParse(value);
  if (!read.success || row.v !== canonicalJson(read.data) ||
      canonicalJson(read.data.parent) !== expected) throw new OwnerUnavailable();
  return freezeJson(read.data);
}

/** An active file returns null. Read each retired participant after a lost result. */
export function writerChange(db: DB, binding: WriterBinding): WriterChange | null {
  dedicated(db);
  assertSchema(db, "main");
  return readChange(db, WriterBinding.parse(binding));
}

/** The subdivision-only API must refuse to interpret a newer retirement. */
export function readHead(db: DB, binding: WriterBinding): WriterSplit | null {
  const decision = readChange(db, binding);
  if (decision && "joinVersion" in decision) throw new OwnerUnavailable();
  return decision;
}

type Attached = Exclude<DatabaseName, "main">;

export function attach<T>(db: DB, parts: readonly [Attached, string][], run: () => T): T {
  const paths = parts.map(([, path]) => path);
  if (new Set(paths).size !== paths.length ||
      paths.some((p) => typeof p !== "string" || !/^(?:\/|[a-z]:[\\/])/i.test(p) || p.includes("\0"))) {
    throw new TypeError("Expected distinct absolute file paths");
  }
  const attached: Attached[] = [];
  try {
    for (const [name, path] of parts) {
      db.prepare("ATTACH DATABASE ? AS " + name).run(path);
      attached.push(name);
    }
    const files = databases(db).filter((f) => f.name !== "temp");
    if (files.length !== 1 + parts.length || files.some((d) => !d.file) ||
        new Set(files.map((d) => d.file)).size !== files.length) {
      throw new Error("Expected distinct on-disk files");
    }
    return run();
  } finally {
    for (const name of attached.reverse()) db.exec("DETACH DATABASE " + name);
  }
}
