import { describe, expect, it } from "vitest";
import { assertAcyclic, moduleGraph } from "../../../e2e/files/module-graph.js";

// The panel is part of Web. It can depend on the shell, client and design
// system. No child may reach back through the route to get its own types.
const graph = moduleGraph(new URL("../src/pages/", import.meta.url), {
  include: (name) => name === "drive" || name.startsWith("files/"),
  allowOutside: true,
});
const callers = (target: string) => [...graph].filter(([, deps]) => deps.has(target)).map(([source]) => source);

describe("Files panel boundaries", () => {
  it("keeps the route and all local dependencies acyclic, including types and lazy views", () => {
    expect(graph.has("drive")).toBe(true);
    expect(graph.has("files/browser")).toBe(true);
    assertAcyclic(graph);
  });

  it("imports from the owner instead of the route or the legacy action exports", () => {
    expect(callers("drive")).toEqual([]);
    expect(callers("files/actions")).toEqual([]);
  });
});
