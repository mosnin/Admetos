import { expect, it, vi } from "vitest";
import { MCP_STATELESS_VERSION, mcpPermit, mcpFixedReadProof, type ToolPolicyDeclaration } from "@admetos/contracts";
import { productAdapter, rememberPermit } from "../src/mcp-context.js";

const app = "notes", name = "summary", url = "https://notes.example.org/mcp";
const tool: ToolPolicyDeclaration = { name, effect: "read", readTicket: "fixed-single-use",
  access: { scopes: ["context:read"], principals: ["person"] } };

it("requires a checked delegation even for a mixed deployment of the existing D1 adapter", async () => {
  const adapter = productAdapter(app, [tool, { ...tool, name: "other", readTicket: undefined }]);
  expect(() => productAdapter(app, [{ ...tool, effect: "write" }])).toThrow(/ticket/);
  expect(() => productAdapter(app, [{ ...tool, access: { scopes: ["cards:pay"], principals: ["person"] } }])).toThrow(/ticket/);
  const domain = vi.fn(async () => "should not run");
  const db = { prepare: vi.fn() };
  for (const method of ["tools/list", "tools/call"]) {
    const request = new Request(url);
    expect(await adapter.dispatch(request, { method, params: { name } }, db, domain))
      .toMatchObject({ error: { code: -32001 } });
  }
  expect(domain).not.toHaveBeenCalled();
  expect(db.prepare).not.toHaveBeenCalled();
});

it("enforces the product minimum before touching D1 and the domain after verification", async () => {
  const now = Math.floor(Date.now() / 1000);
  const params = { name, arguments: {} };
  const fixedInput = await mcpFixedReadProof(crypto.randomUUID(), app, name, {});
  const msg = { method: "tools/call", params };
  for (const level of [1, 2]) for (const fixed of [false, true]) for (const limited of [false, true]) {
    const selected = { ...tool, readTicket: level === 1 ? "single-use" as const : "fixed-single-use" as const };
    const adapter = productAdapter(app, [selected]);
    const read = vi.fn(async () => "entered");
    const db = { prepare: vi.fn().mockImplementation(() => ({ bind(ticket: string) {
      return { first: async () => ({ ticket }) };
    } })) };
    const claim = await mcpPermit({ id: app, mcp: url, protocolVersion: MCP_STATELESS_VERSION,
      tools: [selected], scopes: ["context:read"] }, { params, ...(fixed && { fixedInput }) });
    if (claim.purpose !== "call") throw Error();
    const request = new Request(url);
    // Simulate only the verified context here. The conformance issuer
    // separately exercises the signed bearer and exact request checks.
    rememberPermit(request, {
      app, actor: { kind: "person", id: "reader" }, org: "workspace", role: "member", scopes: ["context:read"],
      expires: now + 60, permit: { ...claim, ...(limited && { singleUse: true as const }) },
      ...(limited && { ticket: "sha256:" + "f".repeat(64) }),
    });
    const result = await adapter.dispatch(request, msg, db, read);
    const expected = Number(limited && (fixed || level === 1));
    expect(Number(result === "entered")).toBe(expected);
    expect(read).toHaveBeenCalledTimes(expected);
    expect(db.prepare).toHaveBeenCalledTimes(expected);
  }
});

it("uses only the verified organization in scoped mode and checks both fields of the receipt", async () => {
  expect(() => productAdapter(app, [tool], { readLedger: "unknown" } as never)).toThrow(/ledger/);
  const adapter = productAdapter(app, [tool], { readLedger: "organization" });
  const ticket = "sha256:" + "4".repeat(64);
  const org = "org_original1", other = "org_newscope2";
  const params = { name, arguments: { org_id: other } };
  const fixedInput = await mcpFixedReadProof(crypto.randomUUID(), app, name, params.arguments);
  const permit = await mcpPermit({ id: app, mcp: url, protocolVersion: MCP_STATELESS_VERSION,
    tools: [tool], scopes: ["context:read"] }, { params, fixedInput });
  if (permit.purpose !== "call") throw Error();
  const expires = Math.floor(Date.now() / 1000) + 60;
  for (const [scope, row, ok] of [
    [org, { ticket, org_id: org }, true],
    [org, { ticket, org_id: other }, false],
    [org, { ticket }, false],
    [org, { ticket, org_id: org, extra: true }, false],
    [org, { ticket: "different", org_id: org }, false],
    [org, null, false],
    ["@legacy", { ticket, org_id: "@legacy" }, false],
    ["org_x", { ticket, org_id: "org_x" }, false],
  ] as const) {
    const request = new Request(url);
    rememberPermit(request, {
      app, actor: { kind: "person", id: "reader" }, org: scope, role: "member", scopes: ["context:read"],
      expires, permit: { ...permit, singleUse: true }, ticket,
    });
    const bind = vi.fn(() => ({ first: async () => row }));
    const db = { prepare: vi.fn().mockReturnValue({ bind }) };
    const domain = vi.fn(async () => "entered");
    const answer = await adapter.dispatch(request, { method: "tools/call", params }, db, domain);
    expect(answer === "entered").toBe(ok);
    expect(domain).toHaveBeenCalledTimes(Number(ok));
    expect(db.prepare).toHaveBeenCalledTimes(Number(scope === org));
    if (scope === org) expect(bind).toHaveBeenCalledExactlyOnceWith(ticket, expires, org);
  }
});
