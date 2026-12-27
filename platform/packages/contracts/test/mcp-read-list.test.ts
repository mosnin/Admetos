import { describe, expect, it } from "vitest";
import {
  MCP_READ_LIST, MCP_READ_LIST_APPS, MCP_READ_LIST_BYTES, MCP_READ_LIST_LIMIT, MCP_SPEND_SCOPES,
  formatMcpReadList, mcpReadGroups, mcpReadRow, parseMcpReadList,
  type McpReadList, type Scope, type ToolPolicyDeclaration,
} from "../src/index.js";

const person = MCP_READ_LIST + " person\n";
const row = "drive_list_files drive:read";
const good = person + row;
const read = (mask: number): ToolPolicyDeclaration => ({
  name: "list_files",
  effect: mask & 1 ? "write" : "read",
  irreversible: Boolean(mask & 2),
  credential: mask & 4 ? true : undefined,
  areas: mask & 8 ? ["secrets"] : [],
  access: mask & 16 ? undefined : {
    principals: mask & 32 ? ["agent"] : ["person"],
    scopes: mask & 64 ? [] : ["drive:read", mask & 128 ? "catalog:call" : mask & 256 ? "openid" : "collab:read"],
  },
});

describe("portable, unprivileged MCP read lists", () => {
  it("takes the current policy declaration and only admits matching, non-spending reads", () => {
    for (let mask = 0; mask < 512; mask++) {
      for (const who of ["person", "agent"] as const) {
        const eligible = mask === (who === "person" ? 0 : 32);
        expect(mcpReadRow("drive", read(mask), who), mask + " " + who).toEqual(eligible ?
          { name: "drive_list_files", scopes: ["collab:read", "drive:read"] } : undefined);
      }
    }
    for (const effect of ["external", "destructive"] as const) {
      expect(mcpReadRow("drive", { ...read(0), effect }, "person")).toBeUndefined();
    }
    for (const app of ["admetos", "D", "has_underscore", "bad.id", "a"]) {
      expect(mcpReadRow(app, read(0), "person")).toBeUndefined();
    }
    for (const scope of MCP_SPEND_SCOPES) {
      expect(mcpReadRow("drive", { ...read(0), access: { principals: ["person"], scopes: [scope as Scope] } }, "person")).toBeUndefined();
    }
  });

  it("round trips dotted names, sorts scopes and gives the same bytes after a CRLF paste", () => {
    const text = MCP_READ_LIST + " agent\nstored_docs.lookup drive:read collab:read\n" + row;
    const list = parseMcpReadList(text.replaceAll("\n", "\r\n") + "\r\n")!;
    expect(list).toEqual(parseMcpReadList(text));
    expect(formatMcpReadList(list)).toBe(MCP_READ_LIST + " agent\n" + row + "\nstored_docs.lookup collab:read drive:read\n");
    expect(mcpReadGroups(list)).toEqual([
      { app: "drive", scopes: ["drive:read"], tools: ["list_files"] },
      { app: "stored", scopes: ["collab:read", "drive:read"], tools: ["docs.lookup"] },
    ]);
  });

  it("rejects malformed rows, extra fields, aliases, duplicates and unsupported scopes in full", () => {
    for (const suffix of [" ", row, row + " drive:read", "admetos_call drive:read", "drive_ drive:read",
      "D_stored_docs_dlookup drive:read", "drive_get", "drive_get  drive:read", "drive_get drive:read ",
      "drive_get drive:read\n\n", "drive_get drive:read\r", "drive_get unknown:scope",
      "drive_get drive:write", "drive_get agents:act", "drive_get wallet:govern", "drive_get events:publish",
      "drive_get drive:read\u200b", "drive_get drive:read\t", "drive_get openid", "drive_get drive:read graph=true",
      "drive_" + "x".repeat(129) + " drive:read", ...MCP_SPEND_SCOPES.map(s => "drive_get " + s),
    ]) {
      const input = good + "\n" + suffix;
      expect(parseMcpReadList(input), JSON.stringify(suffix)).toBeUndefined();
    }
    for (const bad of ["", person, good + "\n\n", good.replace("person", "me"), good.replace("v1", "v2"),
      good.toUpperCase(), good + "x".repeat(MCP_READ_LIST_BYTES), good.replace("drive", "https://drive")]) {
      expect(parseMcpReadList(bad)).toBeUndefined();
    }
    for (const [name, scope] of [["drive_other drive:read\n" + row.split(" ")[0], "drive:read"],
      ["drive_other", "drive:read\n" + row], ["drive_other", "drive:read collab:read"]]) {
      expect(() => formatMcpReadList({ principal: "person", rows: [{ name: name!, scopes: [scope as Scope] }] })).toThrow();
    }
  });

  it("accepts exactly the inclusive limits and never truncates", () => {
    const request = (n: number, apps: number) => person + Array.from({ length: n }, (_, i) =>
      "app" + (i % apps) + "_tool" + i + " drive:read").join("\n");
    const largest = request(MCP_READ_LIST_LIMIT, MCP_READ_LIST_APPS);
    expect(formatMcpReadList(parseMcpReadList(largest)!)).toBeTruthy();
    expect(parseMcpReadList(request(MCP_READ_LIST_LIMIT + 1, 1))).toBeUndefined();
    expect(parseMcpReadList(request(MCP_READ_LIST_LIMIT, MCP_READ_LIST_APPS + 1))).toBeUndefined();
  });

  it("computes the unique least set for every nonempty assignment of three scopes to three tools", () => {
    const universe: Scope[] = ["drive:read", "collab:read", "collab:inbox"];
    const scopes = (bits: number) => universe.filter((_, i) => bits & (1 << i));
    const results: string[] = [];
    let comparisons = 0;
    for (let a = 1; a < 8; a++) for (let b = 1; b < 8; b++) for (let c = 1; c < 8; c++) {
      const list: McpReadList = { principal: "person", rows: [a, b, c].map((s, i) => ({ name: "notes_t" + i, scopes: scopes(s) })) };
      const [group] = mcpReadGroups(list);
      const minimum = group!.scopes;
      expect(list.rows.every(r => r.scopes.every(s => minimum.includes(s)))).toBe(true);
      let observed = "";
      for (let d = 0; d < 8; d++) {
        const candidate = scopes(d);
        const sufficient = list.rows.every(r => r.scopes.every(s => candidate.includes(s)));
        const covers = minimum.every(s => candidate.includes(s));
        expect(covers).toBe(sufficient);
        observed += covers ? "1" : "0";
        comparisons++;
      }
      results.push(observed);
    }
    expect(comparisons).toBe(2744);
    if (process.env.MCP_EVIDENCE === "1") console.log("MCP_READ_LIST " + JSON.stringify({ universe, results }));
  });
});
