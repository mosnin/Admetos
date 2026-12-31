// Use the statement boundaries shipped by Wrangler for the local Worker test.
import { readFileSync } from "node:fs";
import { unstable_splitSqlQuery } from "wrangler";
import { migrationFiles } from "./d1.js";

export async function migrateBilling(db: D1Database) {
  for (const file of migrationFiles()) {
    const sql = readFileSync(new URL("../migrations/" + file, import.meta.url), "utf8");
    await db.batch(unstable_splitSqlQuery(sql).map((statement) => db.prepare(statement)));
  }
}
