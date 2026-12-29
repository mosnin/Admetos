import { describe, it, expect } from "vitest";
import { folderPlan } from "../src/lib/folder-plan";
import { checkSources, type SourceEntry } from "../src/lib/file-drop";
const entry = (path: string, name = "June.txt") => ({ path: path ? path.split("/") : [], file: new File([path], name) });
describe("directory preflight", () => {
  it("counts shared prefixes exactly and preserves valid paths in their own selection", () => {
    const src: SourceEntry[] = [entry("Photos/April"), entry("Photos/April", "Two.txt"), entry("Photos"), { path: ["Spring"] }];
    const plan = folderPlan(src, 2);
    expect(plan).toMatchObject({ folders: 3, deepest: 2, changes: [] });
    expect(plan.fits).toEqual(src);
    expect(plan.split).toBeUndefined();
  });
  it("does not merge colliding branches after shortening or mutate the input", async () => {
    const src: SourceEntry[] = [
      entry("Original/Photos/April"),
      entry("Other/photos/April"),
      entry("Original/Photos/April", "Two.txt"),
      { path: ["Photos"] },
      entry("", "photos (2)"),
    ];
    const plan = folderPlan(src, 2);
    expect(plan.fits).toEqual(src.slice(3));
    expect(plan.split?.map((s) => s.path)).toEqual([
      ["Photos (3)", "April"],
      ["photos (4)", "April"],
      ["Photos (3)", "April"],
      ["Photos"],
      [],
    ]);
    expect(plan.splitFolders).toBe(5);
    expect(plan.changes).toHaveLength(3);
    expect(plan.changes[0]).toEqual({ from: "Original/Photos/April/June.txt", to: "Photos (3)/April/June.txt" });
    expect(plan.split?.[0]?.file).toBe(src[0]!.file);
    expect(await plan.split?.[1]?.file?.text()).toBe("Other/photos/April");
    expect(src[0]!.path).toEqual(["Original", "Photos", "April"]);
  });
  it("accepts a deeper tree for inspection only and includes genuinely empty folders", () => {
    const paths = Array.from({ length: 39 }, (_, i) => "Week " + i);
    const src: SourceEntry[] = [{ path: paths }, { path: paths.slice(0, 12), file: new File(["z"], "Image.png") }, entry("")];
    expect(() => checkSources(src, true)).not.toThrow();
    expect(() => checkSources(src)).toThrow();
    const plan = folderPlan(src, 31);
    expect(plan.split?.[0]).toEqual({ path: paths.slice(-31) });
    expect(plan.split?.[1]).toEqual(src[1]);
    expect(() => checkSources(plan.split!)).not.toThrow();
    const noRoom = folderPlan(src, 0);
    expect(noRoom.split).toBeUndefined();
    expect(noRoom.changes[0]?.from.endsWith("/")).toBe(true);
    expect(noRoom.fits).toEqual([src[2]]);
  });
  it("preserves a UTF-16 character boundary and checks the directory and source limits", () => {
    const long = "x".repeat(250) + "🌷end";
    const plan = folderPlan([{ path: [long] }, { path: ["In", long] }], 1);
    expect(plan.split?.[1]!.path[0]).toBe("x".repeat(250) + " (2)");
    expect(() => checkSources([{ path: Array(129).fill("x") }], true)).toThrow();
    expect(() =>
      checkSources(
        Array.from({ length: 1001 }, (_, i) => ({ path: [String(i), "dir"] })),
        true,
      ),
    ).toThrow("2,000 folders");
    expect(() => checkSources([{ path: ["A", "..", "B"] }], true)).toThrow();
  });
});
