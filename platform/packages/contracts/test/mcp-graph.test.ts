import { describe, expect, it } from "vitest";
import {
  MCP_GRAPH_BRIEF, MCP_GRAPH_CURSOR_MAX, mcpGraphAllows, mcpGraphPermit, mcpGraphRoute,
  type McpGraphRead,
} from "../src/index.js";

const urn = "urn:admetos:drive:folder:one_2.~-x";
const other = "urn:admetos:drive:folder:two";
const request = (target: string, method = "GET") => new Request("https://events.example.org" + target, { method });

describe("Events reconstructs the exact graph operation from the request", () => {
  it("partitions the route space, allowing both halves of one brief only for the same root", async () => {
    const cases: [McpGraphRead, string[]][] = [];
    for (const root of [urn, other]) {
      cases.push([{ tool: "admetos_object", urn: root }, [mcpGraphRoute.object(root)]]);
      cases.push([{ tool: "admetos_brief", urn: root }, [
        mcpGraphRoute.node(root), mcpGraphRoute.neighbours(root, MCP_GRAPH_BRIEF),
      ]]);
      for (const direction of ["incoming", "outgoing", "both"] as const) {
        for (const limit of [1, 100]) {
          const q = { direction, limit, ...(limit === 100 ? { after: "X+/%?=& λ🌲" } : {}) };
          cases.push([{ tool: "admetos_related", urn: root, ...q }, [mcpGraphRoute.links(root, q)]]);
        }
      }
      for (const days of [1, 365]) {
        const q = { days, urn: root };
        cases.push([{ tool: "admetos_fitness", ...q }, [mcpGraphRoute.fitness(q)]]);
      }
    }
    for (const days of [1, 365]) for (const limit of [1, 50]) {
      const q = { days, limit };
      cases.push([{ tool: "admetos_fitness", ...q }, [mcpGraphRoute.fitness(q)]]);
    }
    const requests = cases.flatMap(([, paths]) => paths.map(path => request(path)));
    expect(cases).toHaveLength(24);
    expect(requests).toHaveLength(26);
    const signatures = new Set<string>();
    for (const [read, targets] of cases) {
      const permit = await mcpGraphPermit(read);
      signatures.add(permit.request);
      expect(JSON.stringify(permit)).not.toMatch(/urn:admetos|after|🌲/);
      for (const req of requests) {
        const path = req.url.slice(new URL(req.url).origin.length);
        expect(await mcpGraphAllows(permit, req), path).toBe(targets.includes(path));
      }
      for (const target of targets) {
        for (const method of ["HEAD", "POST", "PUT", "DELETE"]) {
          expect(await mcpGraphAllows(permit, request(target, method))).toBe(false);
        }
        for (const suffix of ["?", "#", "#fragment", "?extra=1", "&limit=60"]) {
          expect(await mcpGraphAllows(permit, request(target + suffix))).toBe(false);
        }
      }
    }
    expect(signatures.size).toBe(cases.length);
  });

  it("denies duplicate keys, changed order, noncanonical encodings, and deeper or wider briefs", async () => {
    const permit = await mcpGraphPermit({ tool: "admetos_brief", urn });
    const path = mcpGraphRoute.neighbours(urn, MCP_GRAPH_BRIEF);
    for (const changed of [
      path + "&limit=60", path + "&depth=2", path.replace("depth=2", "depth=02"),
      path.replace("depth=2&limit=60", "limit=60&depth=2"), path.replace("%3A", "%3a"),
      path.replace("depth=2", "depth=3"), path.replace("limit=60", "limit=100"),
      mcpGraphRoute.node(other), mcpGraphRoute.node(urn) + "/", "/v1/events",
    ]) expect(await mcpGraphAllows(permit, request(changed)), changed).toBe(false);
  });

  it("rejects ambiguous plans and bounds cursor and fitness inputs before the issuer is contacted", async () => {
    const links = { tool: "admetos_related", urn, direction: "both", limit: 1 } as const;
    const after = "漢".repeat(MCP_GRAPH_CURSOR_MAX);
    const permit = await mcpGraphPermit({ ...links, after });
    expect(await mcpGraphAllows(permit, request(mcpGraphRoute.links(urn, { ...links, after })))).toBe(true);
    for (const input of [
      { ...links, after: "" }, { ...links, after: "\ud801" }, { ...links, after: after + "x" },
      { ...links, limit: 101 }, { ...links, limit: 1.5 }, { ...links, urn: urn + "?extra=1" },
      { tool: "admetos_object", urn, other }, { tool: "admetos_brief", urn, limit: 60 },
      { tool: "admetos_fitness", days: 1 }, { tool: "admetos_fitness", days: 1, limit: 2, urn },
      { tool: "admetos_fitness", days: 0, urn }, { tool: "admetos_fitness", days: 366, urn },
      { tool: "admetos_fitness", days: 1, limit: 51 },
    ]) await expect(mcpGraphPermit(input as McpGraphRead)).rejects.toThrow();
  });
});
