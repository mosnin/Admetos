import { expect, it } from "vitest";
import {
  MCP_INHERIT, MCP_OAUTH_TICKET_FORMAT, MCP_STATELESS_VERSION, McpBoundary,
  McpOAuthTicketApproval, McpOAuthTicketReceipt, mcpAccess, mcpBinding, mcpFixedReadInputs,
  mcpFixedReadProof, mcpGrantKind, mcpGrantTicketNonce, mcpOAuthReadListDigest, parseMcpReadList,
  type McpProduct,
} from "../src/index.js";

const text = "admetos.read-list/v1 person\ndrive_list drive:read\ndrive_find drive:read\n";
const product: McpProduct = {
  id: "drive", scopes: ["drive:read", "drive:write"], mcp: "https://drive.example.org/mcp",
  protocolVersion: MCP_STATELESS_VERSION,
  tools: [
    { name: "list", effect: "read", access: { principals: ["person"], scopes: ["drive:read"] }, readTicket: "fixed-single-use" },
    { name: "find", effect: "read", access: { principals: ["person"], scopes: ["drive:read"] } },
    { name: "create", effect: "write", access: { principals: ["person"], scopes: ["drive:write"] } },
  ],
};
const expiry = Math.floor(Date.now() / 1000) + 600;
const nonce = crypto.randomUUID();
const inputs = (await mcpFixedReadInputs('{"drive_list":{"space":"shared"},"drive_find":{}}', ["drive_list", "drive_find"], nonce))!;
const readListDigest = await mcpOAuthReadListDigest("o", "u", "c", nonce, parseMcpReadList(text)!);
const app = { app: "drive", tools: ["list", "find"], binding: await mcpBinding(product), scopes: ["drive:read"] };
const boundary = { version: 1, mode: "custom", expiresAt: expiry, graph: false, apps: [app] };
const approval = McpOAuthTicketApproval.parse({ boundary, tickets: { v: 1, inputs, readListDigest } });
const via = { kind: "oauth" as const, approval };

it("parses the authorization class exactly, keeping other OAuth grants independent", () => {
  const id = "f".repeat(32);
  const full = "r2_" + id + "_" + nonce;
  expect(mcpGrantKind(id)).toBe("ordinary");
  expect(mcpGrantKind("r1_" + id)).toBe("firstReads");
  expect(mcpGrantKind(full)).toBe("tickets");
  expect(mcpGrantTicketNonce(full)).toBe(nonce);
  for (const invalid of ["r2_" + id, "r1_" + id + "_" + nonce, full + "\n", full.slice(1), full.toUpperCase(),
    full.replace(nonce, nonce.slice(0, 14) + "2" + nonce.slice(15)), full.replace(id, "-".repeat(32))]) {
    expect(mcpGrantKind(invalid)).toBeUndefined();
    expect(mcpGrantTicketNonce(invalid)).toBeUndefined();
  }
});

it("checks the original ticket independently of later restrictions on other tools", async () => {
  const required = McpBoundary.parse({ version: 1, mode: "inherit", requireSelection: true });
  const full = mcpAccess([required], MCP_INHERIT, via);
  expect(full.consentTickets).toBe(true);
  expect(full.readGrantLimit).toBeUndefined();
  expect(full.graph).toBe(false);
  expect((await full.apply(product, product.scopes, "person"))?.tools.map(t => t.name)).toEqual(["list", "find"]);
  const live = McpBoundary.parse({ ...boundary, expiresAt: expiry - 60, apps: [{ ...app, tools: ["list"] }] });
  for (const access of [mcpAccess([required], live, via), mcpAccess([live], MCP_INHERIT, via)]) {
    expect(access.expiresAt).toBe(expiry - 60);
    expect((await access.apply(product, product.scopes, "person"))?.tools.map(t => t.name)).toEqual(["list"]);
    expect(access.matchesInput("drive", "list", await mcpFixedReadProof(nonce, "drive", "list", { space: "shared" }))).toBe(true);
    expect(access.matchesInput("drive", "list", await mcpFixedReadProof(nonce, "drive", "find", {}))).toBe(false);
    expect(access.matchesInput("drive", "list", await mcpFixedReadProof(nonce, "drive", "list", { space: "mine" }))).toBe(false);
    expect(access.matchesInput("drive", "list", undefined)).toBe(false);
  }
  const off = McpBoundary.parse({ version: 1, mode: "off" });
  for (const blocked of [mcpAccess([off], MCP_INHERIT, via), mcpAccess([], off, via),
    mcpAccess([], undefined, via), mcpAccess([required], MCP_INHERIT, { kind: "oauth" })]) {
    expect(await blocked.apply(product, product.scopes, "person")).toBeNull();
  }
  expect(await full.apply(product, product.scopes, "agent")).toBeNull();
  expect(await full.apply({ ...product, protocolVersion: undefined }, product.scopes, "person")).toBeNull();
  expect(await full.apply({ ...product, mcp: "https://other.example.org/mcp" }, product.scopes, "person")).toBeNull();
});

it("refuses incompatible layers, wrong widths and ambiguous receipts", async () => {
  for (const change of [{ graph: true }, { readGrantLimit: 2 }, { expiresAt: undefined }, { agentReads: "once" },
    { requireSelection: true }, { apps: [] }, { apps: [{ ...app, tools: ["list"] }] },
    { apps: [{ ...app, scopes: ["drive:write"] }] }]) {
    expect(McpOAuthTicketApproval.safeParse({ ...approval, boundary: { ...boundary, ...change } }).success).toBe(false);
  }
  const receipt = {
    format: MCP_OAUTH_TICKET_FORMAT, organizationId: "o", target: ["client", "u", "c"], nonce: crypto.randomUUID(),
    approvedAt: Date.now(), approval,
  };
  expect(McpOAuthTicketReceipt.parse(receipt)).toEqual(receipt);
  for (const patch of [{ nonce }, { revision: 1 }, { approvedAt: expiry * 1000 }, { approvedAt: (expiry - 30 * 86400) * 1000 - 1 }, { target: ["key", "u", "c"] }]) {
    expect(McpOAuthTicketReceipt.safeParse({ ...receipt, ...patch }).success).toBe(false);
  }
  for (const [org, user, client, salt] of [["p", "u", "c", nonce], ["o", "v", "c", nonce], ["o", "u", "d", nonce],
    ["o", "u", "c", crypto.randomUUID()]] as const) {
    expect(await mcpOAuthReadListDigest(org, user, client, salt, parseMcpReadList(text)!)).not.toBe(readListDigest);
  }
});
