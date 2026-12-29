import { d1McpReadRedemptions } from "@admetos/sdk/mcp";
import { recordStore, openRecord } from "./records.mjs";
export { definitions, subject } from "./records.mjs";

// Start every authorization query on the primary. A session that already
// ran a query could serve a later read from a replica. Never retain one.
export function localStore(db) {
  return recordStore(sql => (...args) =>
    db.withSession("first-primary").prepare(sql).bind(...args).first());
}

export function service({ db, issuer, jwks }) {
  return openRecord(localStore(db), { issuer, jwks, redemptions: d1McpReadRedemptions(db) });
}
