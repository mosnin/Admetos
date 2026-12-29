import { describe, it, expect } from "vitest";
import { createViewChoices } from "../src/components/file-preferences";
import type { FilesProfile } from "@admetos/contracts";

const list = { layout: "list", sort: "name", ascending: true } as const;
const grid = { layout: "grid", sort: "size", ascending: false } as const;
const profile: FilesProfile = {
  settings: {
    density: "compact",
    suggestions: false,
    rail: true,
    start: "private",
    appearance: { mixed: true, iconsOnly: true, columns: ["opened", "rights"] },
  },
  labels: [{ id: "lbl", name: "Confidential topics", choices: [] }],
  collections: [{ id: "col", name: "Personal notes", count: 4 }],
};
describe("Per-account Files presentation choices", () => {
  it("remembers settings without retaining private collection names and labels", async () => {
    const choices = createViewChoices();
    const other = createViewChoices();
    expect(await choices.settings.load(async () => profile)).toBe(profile);
    expect(choices.settings.current).toEqual(profile.settings);
    expect(choices.settings.current?.appearance?.columns).not.toBe(profile.settings.appearance?.columns);
    expect(JSON.stringify(choices)).not.toContain("Confidential");
    expect(JSON.stringify(choices)).not.toContain("Personal notes");
    expect(other.settings.current).toBeUndefined();
  });

  it("keeps the latest successful choice when a prior read or later save fails", async () => {
    const { layout } = createViewChoices();
    let settle!: (value: typeof list) => void;
    const slow = new Promise<typeof list>((resolve) => (settle = resolve));
    const earlier = layout.load(() => slow);
    await layout.save(async () => grid);
    settle(list);
    await earlier;
    await expect(
      layout.load(async () => {
        throw Error("offline");
      }),
    ).rejects.toThrow("offline");
    await expect(
      layout.save(async () => {
        throw Error("conflict");
      }),
    ).rejects.toThrow("conflict");
    expect(layout.current).toEqual(grid);
    await layout.save(async () => list);
    expect(layout.current).toEqual(list);
  });
  it("saves in order across panel visits and reads only after writes", async () => {
    const { layout } = createViewChoices();
    const trace: string[] = [];
    const a = layout.save(async () => {
      trace.push("start");
      await Promise.resolve();
      trace.push("end");
      return grid;
    });
    const b = layout.save(async () => {
      trace.push("newer");
      return list;
    });
    const c = layout.load(async () => {
      trace.push("back");
      return list;
    });
    await Promise.all([a, b, c]);
    expect(trace).toEqual(["start", "end", "newer", "back"]);
    expect(layout.current).toEqual(list);
  });
});
