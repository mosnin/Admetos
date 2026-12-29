import { sqliteMcpReadRedemptions } from "@admetos/sdk/mcp";
import { recordStore, openRecord } from "./records.mjs";
export { definitions, subject } from "./records.mjs";

/** Supply a read-only connection to the product's own storage. Statement
 * handles are shared. Decisions, grants and results are per request. */
export function localStore(db) {
  if (db.prepare("PRAGMA foreign_keys").get()?.foreign_keys !== 1 ||
      db.prepare("PRAGMA recursive_triggers").get()?.recursive_triggers !== 1) {
    throw Error("Enable foreign keys and recursive triggers on every connection");
  }
  return recordStore(sql => {
    const statement = db.prepare(sql);
    return (...args) => statement.get(...args);
  });
}

// Pin the issuer in product configuration. Only the local test passes
// synthetic verification keys. Never accept keys or issuer from a caller.
export function service({ db, issuer, jwks, ticketDb }) {
  const store = localStore(db);
  const redemptions = ticketDb ? sqliteMcpReadRedemptions(ticketDb) : undefined;
  return openRecord(store, { issuer, jwks, redemptions });
}
