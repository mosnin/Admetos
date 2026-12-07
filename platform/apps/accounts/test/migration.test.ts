import { describe, expect, it } from "vitest";
import { getMigrations } from "better-auth/db/migration";
import { readdirSync } from "node:fs";
import { MIGRATIONS, setup } from "./helpers.js";

describe("migrations/", () => {
  it("matches the schema of every configured plugin", async () => {
    // setup() applies every migration file; Better Auth must then see nothing to add.
    const { auth } = await setup();
    const plan = await getMigrations(auth.options);
    expect(plan.toBeCreated.map((t) => t.table)).toEqual([]);
    expect(plan.toBeAdded.map((t) => t.table)).toEqual([]);
    expect(plan.toBeAddedIndexes.map((i) => i.name)).toEqual([]);
    expect(plan.schemaProblems).toEqual([]);
  });

  it("applies every file in migrations/", () => {
    const files = readdirSync(new URL("../migrations/", import.meta.url)).filter((f) => f.endsWith(".sql"));
    expect(files).toHaveLength(MIGRATIONS.length);
  });
});
