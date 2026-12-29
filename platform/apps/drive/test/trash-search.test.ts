import { describe, expect, it } from "vitest";
import type { FilesFilters } from "@admetos/contracts";
import { createFolder, restore, share, trash, writeFile } from "../src/drive.js";
import { library } from "../src/library.js";
import { ADA, BOB, CAROL, appP, person, text, world } from "./harness.js";

describe("Search in Trash", () => {
  it("returns roots in accessible spaces, never somebody else's private trash or files deleted with a folder", async () => {
    const { drive, clock } = world();
    const a = person(ADA, "owner"),
      b = person(BOB),
      c = person(CAROL);
    const browse = { sort: "name" as const, ascending: true };
    const find = (viewer: typeof a, query = "", opts: FilesFilters = {}) =>
      library(drive, viewer, { view: "search", filters: { in: "trash", ...opts }, query, browse });
    const hidden = await writeFile(drive, a, { name: "A plan.txt", space: { kind: "private", userId: ADA }, bytes: text("secret") });
    const app = await writeFile(drive, appP(), { name: "B plan.txt", bytes: text("app") });
    const own = await writeFile(drive, b, { name: "C plan.txt", space: { kind: "private", userId: BOB }, bytes: text("own") });
    const active = await writeFile(drive, a, { name: "D plan.txt", bytes: text("other") });
    const team = await writeFile(drive, a, { name: "E plan.txt", bytes: text("privatecontent") });
    const folder = await createFolder(drive, a, { name: "F plan", parentId: null });
    await writeFile(drive, b, { name: "G plan.txt", folderId: folder.id, bytes: text("note") });
    await share(drive, a, hidden.id, { grantee: { kind: "person", userId: BOB }, role: "editor" });
    const trashDate = "2026-12-20";
    clock.t = Date.parse(trashDate + "T18:00:00Z");
    for (const item of [hidden, app, own, team]) await trash(drive, item === own ? b : a, item.id);
    clock.t += 86400000;
    await trash(drive, a, folder.id);
    expect(await find(a)).toMatchObject({ total: 4, order: [folder.id, hidden.id, app.id, team.id] });
    expect(await find(b, "plan")).toMatchObject({ total: 3, order: [folder.id, own.id, team.id] });
    expect(await find(c)).toMatchObject({ total: 2, order: [folder.id, team.id] });
    expect(await find(b, "plan", { type: "document", exclude: ["E"] })).toMatchObject({ total: 1, order: [own.id] });
    expect(await find(b, "plan", { before: trashDate })).toMatchObject({ order: [own.id, team.id] });
    expect(await find(b, "privatecontent")).toMatchObject({ total: 0, order: [] });
    expect((await library(drive, b, { view: "search", query: "plan", browse })).order).toEqual([active.id]);
    await restore(drive, b, team.id);
    expect((await find(b, "plan")).order).toEqual([folder.id, own.id]);
    expect((await find(b, "plan")).snippets).toBeUndefined();
  });
});
