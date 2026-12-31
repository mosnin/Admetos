// Exercise every Drive migration on D1 with the same statement boundaries as Wrangler.
import { readFileSync } from "node:fs";
import { unstable_splitSqlQuery } from "wrangler";
import { migrationFiles } from "./d1.js";

export async function migrateDrive(db: D1Database) {
  for (const file of migrationFiles()) {
    const sql = readFileSync(new URL("../migrations/" + file, import.meta.url), "utf8");
    await db.batch(unstable_splitSqlQuery(sql).map((statement) => db.prepare(statement)));
  }
}
