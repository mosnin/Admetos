// @ts-ignore: node:async_hooks is typed only where @types/node is present; the shape used is declared below.
import { AsyncLocalStorage as NodeAsyncLocalStorage } from "node:async_hooks";
import type { DatabaseConnection, Dialect, Driver } from "kysely";

/**
 * D1 queries per Worker invocation (ADR 0028). D1 answers at most
 * `D1_QUERY_LIMIT` queries in one invocation on the Workers paid plan, and
 * work run after the response (`waitUntil`) belongs to the same invocation.
 * Past the limit every query fails, so work that loops over rows counts what
 * it has spent and stops well before it, and the rest of the invocation still
 * has queries left.
 *
 * Every statement Accounts sends goes through one Kysely dialect (auth.ts),
 * and `countQueries` counts each into the meter of the invocation it runs in:
 * an AsyncLocalStorage store opened by `withQueryMeter` (index.ts opens one
 * per request and per cron run). A statement counts once whatever sent it,
 * Better Auth's adapter or our own SQL. Kysely never batches, and a D1 batch
 * counts each statement it holds against the limit anyway, so one statement
 * sent is one query counted.
 */

/** D1's limit on queries in one Worker invocation, on the Workers paid plan (Cloudflare D1 limits). */
export const D1_QUERY_LIMIT = 1000;

interface Storage<T> {
  run<R>(store: T, fn: () => R): R;
  getStore(): T | undefined;
}
const AsyncLocalStorage = NodeAsyncLocalStorage as new <T>() => Storage<T>;

interface Meter {
  used: number;
  /** Tests only: fail every statement past this many, as D1 does past its limit. */
  limit?: number;
}

const storage = new AsyncLocalStorage<Meter>();

/** What one invocation has spent so far. */
export interface QueryMeter {
  used(): number;
}

/** Run `fn` as one invocation: statements it sends, and work it starts, count from zero. */
export function withQueryMeter<R>(fn: () => R, opts: { limit?: number } = {}): R {
  return storage.run({ used: 0, ...(opts.limit !== undefined ? { limit: opts.limit } : {}) }, fn);
}

/** The current invocation's meter, or undefined outside one. */
export function queryMeter(): QueryMeter | undefined {
  const store = storage.getStore();
  return store ? { used: () => store.used } : undefined;
}

/** The message D1 fails a statement with past its limit, which a test's `limit` imitates. */
export const QUERY_LIMIT_MESSAGE = "Too many API requests by single worker invocation.";

function count(): void {
  const store = storage.getStore();
  if (!store) return;
  store.used += 1;
  if (store.limit !== undefined && store.used > store.limit) throw new Error(QUERY_LIMIT_MESSAGE);
}

function countedConnection(connection: DatabaseConnection): DatabaseConnection {
  return new Proxy(connection, {
    get(target, prop) {
      if (prop === "executeQuery") {
        return (query: Parameters<DatabaseConnection["executeQuery"]>[0]) => {
          count();
          return target.executeQuery(query);
        };
      }
      if (prop === "streamQuery") {
        return (...args: Parameters<DatabaseConnection["streamQuery"]>) => {
          count();
          return target.streamQuery(...args);
        };
      }
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

/** `dialect`, with every statement it runs counted into the current invocation's meter. */
export function countQueries(dialect: Dialect): Dialect {
  return {
    createAdapter: () => dialect.createAdapter(),
    createQueryCompiler: () => dialect.createQueryCompiler(),
    createIntrospector: (db) => dialect.createIntrospector(db),
    createDriver(): Driver {
      const driver = dialect.createDriver();
      return {
        init: () => driver.init(),
        acquireConnection: async () => countedConnection(await driver.acquireConnection()),
        beginTransaction: (c, settings) => driver.beginTransaction(c, settings),
        commitTransaction: (c) => driver.commitTransaction(c),
        rollbackTransaction: (c) => driver.rollbackTransaction(c),
        releaseConnection: (c) => driver.releaseConnection(c),
        destroy: () => driver.destroy(),
        ...(driver.savepoint ? { savepoint: driver.savepoint.bind(driver) } : {}),
        ...(driver.rollbackToSavepoint ? { rollbackToSavepoint: driver.rollbackToSavepoint.bind(driver) } : {}),
        ...(driver.releaseSavepoint ? { releaseSavepoint: driver.releaseSavepoint.bind(driver) } : {}),
      };
    },
  };
}
