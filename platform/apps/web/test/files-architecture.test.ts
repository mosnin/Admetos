import { describe, expect, it } from "vitest";
import { assertAcyclic, moduleGraph } from "../../../e2e/files/module-graph.js";

// The panel is part of Web. It can depend on the shell, client and design
// system. No child may reach back through the route to get its own types.
const graph = moduleGraph(new URL("../src/pages/", import.meta.url), {
  include: (name) => name === "drive" || name.startsWith("files/"),
  allowOutside: true,
});
const callers = (target: string) => [...graph].filter(([, deps]) => deps.has(target)).map(([source]) => source);

const gateway = moduleGraph(new URL("../worker/", import.meta.url), { include: () => true, allowOutside: true });

describe("Files gateway boundaries", () => {
  it("keeps the Worker acyclic, including binding types", () => {
    expect(gateway.has("drive")).toBe(true);
    assertAcyclic(gateway);
  });

  it("keeps the link adapter independent of member sessions and routes", () => {
    expect(gateway.get("files/links")).toEqual(new Set(["files/wire", "files/scope", "seal"]));
    expect(gateway.get("files/wire")).toEqual(new Set());
  });

  it("keeps session records out of route handlers and sealing keys local to upload and link handles", () => {
    for (const [name, imports] of gateway) {
      if (!name.startsWith("files/")) continue;
      for (const target of ["vault", "index", "drive"]) expect(imports.has(target), name).toBe(false);
      if (!["files/links", "files/uploads"].includes(name)) expect(imports.has("seal"), name).toBe(false);
    }
  });
});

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

  it("keeps selection and navigation independent of views and data hooks", () => {
    for (const name of ["files/browser/model", "files/browser/selection", "files/browser/navigation"]) {
      expect(graph.get(name), name).toEqual(new Set());
    }
  });

  it("composes dialogs from the route, independently of the command and organizer hooks", () => {
    for (const name of ["files/commands", "files/organization"]) {
      expect(graph.has(name), name).toBe(true);
      expect(callers(name), name).toEqual(["drive"]);
    }
  });
});
