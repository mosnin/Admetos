import { D1Dialect } from "kysely-d1";
import { unstable_splitSqlQuery } from "wrangler";
import { MIGRATIONS } from "./helpers.js";
import { createSecurity } from "../src/security.js";

/** Use Wrangler's statement boundaries, including multi-statement triggers. */
export async function migrateAccounts(database: D1Database) {
  for (const migration of MIGRATIONS) {
    const batch = unstable_splitSqlQuery(migration).map((text) => database.prepare(text));
    await database.batch(batch);
  }
  return createSecurity(new D1Dialect({ database }));
}
