import { describe, expect, it } from "vitest";
import { getMigrations } from "better-auth/db/migration";
import { readdirSync } from "node:fs";
import Database from "better-sqlite3";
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

describe("0006_personal_workspace_name", () => {
  it("renames personal spaces to workspaces and leaves chosen names and other orgs alone", () => {
    const db = new Database(":memory:");
    const at = 5; // 0006, the sixth file
    for (const sql of MIGRATIONS.slice(0, at)) db.exec(sql);
    const insert = db.prepare(`insert into "organization" ("id", "name", "slug", "metadata", "createdAt") values (?, ?, ?, ?, ?)`);
    const personal = JSON.stringify({ personal: true });
    insert.run("a", "Ada's space", "p-a", personal, Date.now());
    insert.run("b", "Personal space", "p-b", personal, Date.now());
    insert.run("c", "Field notes", "p-c", personal, Date.now());
    insert.run("d", "Bo's space", "bo", null, Date.now());
    db.exec(MIGRATIONS[at]!);
    const names = db.prepare(`select "id", "name" from "organization" order by "id"`).all();
    expect(names).toEqual([
      { id: "a", name: "Ada's workspace" },
      { id: "b", name: "Personal workspace" },
      { id: "c", name: "Field notes" },
      { id: "d", name: "Bo's space" },
    ]);
  });
});
