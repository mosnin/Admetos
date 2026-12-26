import { describe, expect, it } from "vitest";
import { mcpAddress, mcpMount } from "@admetos/contracts";
import { gatewayResource } from "../src/mcp.js";

const shared = "https://admetos.si/mcp/workspaces";
describe("MCP workspace addresses on the Accounts host", () => {
  it("extracts only the tenant under the configured mount", () => {
    expect(mcpAddress("acme", shared + "/")).toBe(shared + "/acme");
    for (const suffix of ["/acme", "/acme/all", "/acme/"]) {
      expect(gatewayResource(shared + suffix, shared)).toEqual({ slug: "acme" });
    }
    expect(gatewayResource("https://admetos.si/mcp/acme", "https://admetos.si/mcp")).toEqual({ slug: "acme" });
    expect(gatewayResource("https://mcp.admetos.org/acme", "https://mcp.admetos.org")).toEqual({ slug: "acme" });
    expect(gatewayResource("https://mcp.admetos.org", "https://mcp.admetos.org")).toEqual({});
  });

  it("leaves sibling resources and ambiguous addresses outside the gateway", () => {
    for (const path of ["/", "/mcp", "/mcp/apps", "/mcp/apps/poggle", "/orgs/acme", "/mcp/workspaces",
      "/mcp/workspaces/", "/mcp/workspaces-extra/acme", "/mcp/workspaces/acme/other", "/mcp/workspaces/acme%2Fall"]) {
      expect(gatewayResource("https://admetos.si"+path, shared)).toBeUndefined();
    }
    expect(gatewayResource("https://other.invalid/mcp/workspaces/acme", shared)).toBeUndefined();
    expect(gatewayResource("https://admetos.si/mcp", "https://admetos.si/mcp")).toBeUndefined();
    expect(() => mcpMount("https://admetos.si/mcp?workspace=a")).toThrow();
  });
});
