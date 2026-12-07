import { describe, expect, it } from "vitest";
import { getMigrations } from "better-auth/db/migration";
import { setup } from "./helpers.js";

describe("migrations/0001_init.sql", () => {
  it("matches the schema of every configured plugin", async () => {
    // setup() applies the SQL file; Better Auth must then see nothing to add.
    const { auth } = await setup();
    const plan = await getMigrations(auth.options);
    expect(plan.toBeCreated.map((t) => t.table)).toEqual([]);
    expect(plan.toBeAdded.map((t) => t.table)).toEqual([]);
    expect(plan.toBeAddedIndexes.map((i) => i.name)).toEqual([]);
    expect(plan.schemaProblems).toEqual([]);
  });
});
