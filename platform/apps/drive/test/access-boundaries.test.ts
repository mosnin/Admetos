import { FileLibraryRole, libraryCapabilities } from "@admetos/contracts";
import { describe, expect, it } from "vitest";
import { fileFor, folderFor } from "../src/access/authority.js";
import {
  ARRANGE,
  COMMENTER,
  CONTRIBUTE,
  EDITOR,
  KEEPER,
  LIBRARIAN,
  MANAGER,
  NONE,
  permits,
  REMOVE,
  roleFor,
  TEAM_LEVEL,
  VIEWER,
} from "../src/access/roles.js";
import { visiblePage } from "../src/access/visibility.js";
import { createFolder, share, writeFile } from "../src/drive.js";
import { ADA, BOB, ORG, agent, person, text, world } from "./harness.js";

describe("Files access boundaries", () => {
  it.each(FileLibraryRole.options)("matches the shared %s capabilities for every operation", (role) => {
    const level = TEAM_LEVEL[role];
    const expected = libraryCapabilities(role);
    expect({
      comment: permits(level, COMMENTER),
      add: permits(level, CONTRIBUTE),
      arrange: permits(level, ARRANGE),
      remove: permits(level, REMOVE),
      share: permits(level, EDITOR),
      manage: permits(level, LIBRARIAN),
    }).toEqual(expected);
    expect(permits(level, KEEPER)).toBe(expected.remove);
    expect(permits(level, MANAGER)).toBe(false);
  });

  it("gives an archive keeper only read and cleanup rights", () => {
    expect(roleFor(KEEPER)).toBe("viewer");
    expect(permits(KEEPER, VIEWER)).toBe(true);
    expect(permits(KEEPER, KEEPER)).toBe(true);
    for (const operation of [COMMENTER, CONTRIBUTE, ARRANGE, REMOVE, EDITOR, LIBRARIAN, MANAGER]) {
      expect(permits(KEEPER, operation)).toBe(false);
    }
    expect(permits(NONE, VIEWER)).toBe(false);
  });

  it("changes direct and paged grants together when a parent grant expires", async () => {
    const w = world();
    const d = w.drive;
    const owner = person(ADA, "owner"),
      member = person(BOB);
    const space = { kind: "private" as const, userId: ADA };
    const folder = await createFolder(d, owner, { name: "Design", space, parentId: null });
    const file = await writeFile(d, owner, { name: "Review.txt", bytes: text("draft"), space, folderId: folder.id });
    const ids = [folder.id, file.id];
    await share(d, owner, folder.id, {
      grantee: { kind: "person", userId: BOB },
      role: "editor",
      expiresAt: new Date(d.now() + 3600000).toISOString(),
    });
    const levels = new Map<string, number>();
    const page = await visiblePage(d, member, ids, false, levels);
    expect(page.size).toBe(2);
    expect(levels.get(folder.id)).toBe((await folderFor(d, member, folder.id, EDITOR)).level);
    expect(levels.get(file.id)).toBe((await fileFor(d, member, file.id, EDITOR)).level);
    w.clock.t += 3600000;
    expect((await visiblePage(d, member, ids)).size).toBe(0);
    await expect(fileFor(d, member, file.id, VIEWER)).rejects.toMatchObject({ code: "not_found" });
    await expect(folderFor(d, member, folder.id, VIEWER)).rejects.toMatchObject({ code: "not_found" });
  });

  it("applies inherited app restrictions on a page and on individual opens", async () => {
    const { drive: d } = world();
    const owner = person(ADA, "owner"),
      tool = agent();
    const space = { kind: "workspace" as const };
    const folder = await createFolder(d, owner, { name: "Policies", space, parentId: null });
    const file = await writeFile(d, owner, { name: "Handbook.txt", bytes: text("guide"), space, folderId: folder.id });
    const sibling = await writeFile(d, owner, { name: "Index.txt", bytes: text("list"), space });
    const ids = [folder.id, file.id, sibling.id];
    expect((await visiblePage(d, tool, ids)).size).toBe(3);
    await d.db
      .prepare("INSERT INTO files_delivery(org_id,target,scope,actions,revision,updated_at,updated_by) VALUES (?,?,?,?,1,?,?)")
      .bind(ORG, folder.id, "readers", '["download"]', d.now(), ADA)
      .run();
    const levels = new Map<string, number>();
    expect([...(await visiblePage(d, tool, ids, false, levels)).keys()]).toEqual([sibling.id]);
    expect([...levels.keys()]).toEqual([sibling.id]);
    await expect(fileFor(d, tool, file.id, VIEWER)).rejects.toMatchObject({ code: "not_found" });
    await expect(folderFor(d, tool, folder.id, VIEWER)).rejects.toMatchObject({ code: "not_found" });
    expect((await fileFor(d, owner, file.id, VIEWER)).level).toBe(MANAGER);
  });
});
