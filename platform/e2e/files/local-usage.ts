// Opt-in operation counter for one isolated workerd process. No content,
// keys, query strings, identities or tokens are collected. Neither the
// switch nor these proxies are compiled into a deployed Worker.
import type { Env } from "../../apps/drive/src/index";
type Summary = { calls: number; countedReads: number; countedWrites: number; unknown: number };
const zero = (profile = false) => ({
  tables: profile ? ({} as Record<string, Summary>) : undefined,
  classA: 0,
  classB: 0,
  deleted: 0,
  get: 0,
  head: 0,
  bytes: 0,
  readsWithoutLength: 0,
  sql: 0,
  rowsRead: 0,
  rowsWritten: 0,
  missingRows: 0,
});
type Totals = ReturnType<typeof zero>;
let measuring: Totals | undefined;
export function metrics(action: string | null) {
  if (action === "start" || action === "profile") {
    measuring = zero(action === "profile");
    return Response.json({ started: true });
  }
  if (action === "stop" && measuring) {
    const done = measuring;
    measuring = undefined;
    return Response.json(done);
  }
  return new Response(null, { status: 409 });
}

function bind<T extends object>(obj: T, key: string | symbol) {
  const value = Reflect.get(obj, key);
  return typeof value === "function" ? value.bind(obj) : value;
}

function bucket(input: R2Bucket, m: Totals): R2Bucket {
  const operations = new Set(["get", "head", "put", "delete", "list", "createMultipartUpload", "resumeMultipartUpload"]);
  return new Proxy(input, {
    get(target, name) {
      const call = bind(target, name);
      if (typeof name !== "string" || !operations.has(name)) return call;
      if (name === "resumeMultipartUpload")
        return (key: string, id: string) => {
          const upload = target.resumeMultipartUpload(key, id);
          return new Proxy(upload, {
            get(item, k) {
              const method = bind(item, k);
              if (k !== "uploadPart" && k !== "complete") return method;
              return (...args: unknown[]) => {
                m.classA++;
                return method(...args);
              };
            },
          });
        };
      return async (...args: unknown[]) => {
        if (name === "get" || name === "head") {
          m.classB++;
          m[name]++;
        } else if (name === "delete") m.deleted++;
        else m.classA++;
        const result = await call(...args);
        if (name === "get" && result) {
          const r = result.range;
          const length =
            typeof r?.length === "number"
              ? r.length
              : typeof r?.suffix === "number"
                ? Math.min(r.suffix, result.size)
                : result.size - (r?.offset ?? 0);
          if (Number.isFinite(length)) m.bytes += length;
          else m.readsWithoutLength++;
        }
        return result;
      };
    },
  });
}

function database(input: D1Database, m: Totals): D1Database {
  function tally(result?: D1Result, group?: string) {
    m.sql++;
    if (m.tables && group) {
      const row = (m.tables[group] ??= { calls: 0, countedReads: 0, countedWrites: 0, unknown: 0 });
      row.calls++;
      if (result?.meta) {
        row.countedReads += result.meta.rows_read;
        row.countedWrites += result.meta.rows_written;
      } else row.unknown++;
    }
    if (typeof result?.meta?.rows_read === "number" && typeof result.meta.rows_written === "number") {
      m.rowsRead += result.meta.rows_read;
      m.rowsWritten += result.meta.rows_written;
    } else m.missingRows++;
  }
  const originals = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
  const keys = new WeakMap<D1PreparedStatement, string>();
  function wrap(statement: D1PreparedStatement, group: string): D1PreparedStatement {
    const view = new Proxy(statement, {
      get(item, k) {
        if (k === "bind") return (...params: unknown[]) => wrap(item.bind(...params), group);
        const method = bind(item, k);
        if (k === "all" || k === "run" || k === "first" || k === "raw")
          return async (...params: unknown[]) => {
            const result = await method(...params);
            // first/raw deliberately return no metadata.
            tally(k === "all" || k === "run" ? result : undefined, group);
            return result;
          };
        return method;
      },
    });
    originals.set(view, statement);
    keys.set(view, group);
    return view;
  }
  return new Proxy(input, {
    get(item, k) {
      if (k === "prepare")
        return (sql: string) => {
          // Optional diagnostic limited to static table identifiers. Group by
          // the first table in a statement, without recording literals or bind values.
          const match = m.tables && /\b(from|into|update)\s+([a-z_]{2,60})\b/i.exec(sql);
          return wrap(item.prepare(sql), match ? (match[1] + " " + match[2]).toLowerCase() : "other");
        };
      if (k === "batch")
        return async (statements: D1PreparedStatement[]) => {
          const result = await item.batch(statements.map((s) => originals.get(s) ?? s));
          result.forEach((one, i) => tally(one, keys.get(statements[i]!)));
          return result;
        };
      return bind(item, k);
    },
  });
}
export function instrument(env: Env & { TEST_ONLY?: string }): Env {
  if (!measuring || env.TEST_ONLY !== "files-loopback" || !env.FILES) return env;
  return { ...env, DB: database(env.DB, measuring), FILES: bucket(env.FILES, measuring) };
}
