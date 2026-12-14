import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readConfig, runStranger, strangerFor, stubAgent, type ScreenAction } from "../src/agent.ts";

const screen = () => {
  const performed: ScreenAction[] = [];
  return { performed, capture: async () => ({ png: new Uint8Array(), width: 390, height: 844 }), perform: async (a: ScreenAction) => void performed.push(a) };
};

describe("the stranger", () => {
  it("runs the stub deterministically and counts interactions as Effort does (typing is free)", async () => {
    const agent = stubAgent({ "Make a folder called X": [{ type: "click", x: 1, y: 2 }, { type: "type", text: "X" }, { type: "key", key: "Enter" }] });
    const s = screen();
    const r = await runStranger(agent, "Make a folder called X", s, 80);
    expect(r).toMatchObject({ outcome: "done", interactions: 2 });
    expect(s.performed).toHaveLength(3);
    expect(await runStranger(agent, "Make a folder called X", screen(), 80)).toEqual(r);
  });

  it("gives up without a plan, and stops at the action limit", async () => {
    expect((await runStranger(stubAgent({}), "anything", screen(), 5)).outcome).toBe("gave_up");
    const loop = stubAgent({ s: Array.from({ length: 10 }, () => ({ type: "scroll", x: 0, y: 0, dy: 100 }) as ScreenAction) });
    expect(await runStranger(loop, "s", screen(), 4)).toMatchObject({ outcome: "out_of_actions", interactions: 4 });
  });

  it("is reached only through a registered provider adapter", () => {
    expect(strangerFor({ provider: "stub", model: "stub-1", maxActions: 80 }).provider).toBe("stub");
    expect(() => strangerFor({ provider: "nobody", model: "m-1", maxActions: 80 })).toThrow(/no adapter/);
  });

  it("refuses a model that is not pinned to an exact version", () => {
    const dir = mkdtempSync(join(tmpdir(), "bench-"));
    const file = join(dir, "c.json");
    for (const model of ["latest", "family", "family-latest-2"]) {
      writeFileSync(file, JSON.stringify({ agent: { provider: "stub", model } }));
      expect(() => readConfig(file)).toThrow();
    }
    writeFileSync(file, JSON.stringify({ agent: { provider: "stub", model: "stub-1" } }));
    expect(readConfig(file).agent.maxActions).toBe(80);
    expect(readConfig(new URL("../data/benchmark.config.json", import.meta.url).pathname).agent.provider).toBe("stub");
  });
});
