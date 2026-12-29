import { expect, it } from "vitest";
import { MCP_ACCESS_VERSION, MCP_STATELESS_VERSION, mcpAuthority, mcpListRequest } from "@admetos/contracts";
import { encodeMcpDirectory, MCP_DIRECTORY_ACCEPT, MCP_DIRECTORY_TYPE } from "@admetos/sdk/mcp-wire";
import { httpAccounts } from "../src/accounts.js";

const workspace = { id: "org_test01", slug: "test" };
const options = {
  issuer: "https://accounts.example.org", clientId: "fixture", clientSecret: "fixture",
  privateSubjects: true, requireAccessVersion: true, directoryEncoding: "compact" as const,
};
const service = {
  id: "notes", name: "Notes", protocolVersion: MCP_STATELESS_VERSION, mcp: "https://notes.example.org/mcp",
  scopes: ["context:read"], restricted: true, tools: Array.from({ length: 24 }, (_, i) => ({
    name: "read_" + i, effect: "read", access: { principals: ["person"], scopes: ["context:read"] },
  })),
};
const source = { org: workspace, accessVersion: MCP_ACCESS_VERSION, apps: [service] };
const packed = encodeMcpDirectory(source);
const wire = new TextDecoder().decode(packed.bytes);
const send = (input = wire, type = MCP_DIRECTORY_TYPE) => new Response(input, { headers: { "content-type": type } });
const signal = () => AbortSignal.timeout(5000);

it("requires a versioned private binding and accepts ordinary JSON from an older issuer", async () => {
  const fetcher: typeof fetch = async (url, init) => {
    const req = new Request(url, init);
    expect(req.headers.get("accept")).toBe(MCP_DIRECTORY_ACCEPT);
    expect(req.headers.get("authorization")).toBe("Admetos-Subject test");
    expect(req.headers.get("cache-control")).toBe("no-store");
    return Response.json(source);
  };
  expect(() => httpAccounts({ ...options, fetch: fetcher, privateSubjects: false })).toThrow();
  expect(() => httpAccounts({ ...options, fetch: fetcher, requireAccessVersion: false })).toThrow();
  expect(() => httpAccounts({ ...options, fetch: fetcher, directoryEncoding: "new" as never })).toThrow();
  const normal = await httpAccounts({ ...options, fetch: fetcher }).catalog("test", signal(), "notes", workspace);
  const compact = await httpAccounts({ ...options, fetch: async () => send() }).catalog("test", signal(), "notes", workspace);
  expect(normal).toEqual(compact);
  expect(compact).toHaveLength(1);
  expect(await mcpListRequest(normal[0]!)).toEqual(await mcpListRequest(compact[0]!));
  await Promise.all(service.tools.map(async ({ name }) => {
    expect(await mcpAuthority(compact[0]!, name)).toEqual(await mcpAuthority(normal[0]!, name));
  }));
  compact[0]!.tools![0]!.access!.scopes.length = 0;
  expect(compact[0]!.tools![1]!.access!.scopes).toEqual(["context:read"]);
});

it("rejects unrequested media, invalid policies, lost names and changed workspace before returning any grants", async () => {
  expect(packed.contentType).toBe(MCP_DIRECTORY_TYPE);
  await expect(httpAccounts({ ...options, directoryEncoding: "json", fetch: async () => send() })
    .catalog("test", signal(), "notes", workspace)).rejects.toThrow();
  const alter = (from: string, to: string) => {
    if (!wire.includes(from)) throw Error("Fixture is missing " + from);
    return () => send(wire.replace(from, to));
  };
  for (const response of [
    () => send(wire, "application/json"), () => send(JSON.stringify(source)), () => send(wire, "text/plain"),
    () => send(JSON.stringify(source), "application/vnd.admetos.mcp-directory.v2+json"),
    alter('"read_1"', '"read_0"'), alter('"read_1"', '""'), alter('"effect":"read"', '"effect":"other"'),
    alter('"access":', '"hidden":'), alter('"org_test01"', '"org_other"'), alter('"slug":"test"', '"slug":"other"'),
    alter('"access":', '"extraGrant":false,"access":'), alter('"restricted":true', '"futureGrant":true,"restricted":true'),
    alter('"scopes":["context:read"]', '"scopes":["context:read","context:read"]'),
    alter('"scopes":["context:read"]', '"scopes":["unknown:read"]'),
    alter('"accessVersion":1', '"accessVersion":9'), alter('"read_2",0', '"read_2",1'),
  ]) {
    let calls = 0;
    const client = httpAccounts({ ...options, fetch: async () => { calls++; return response(); } });
    await expect(client.catalog("test", signal(), "notes", workspace)).rejects.toThrow();
    expect(calls).toBe(1);
  }
});

it("keeps a packed directory bound to its exact selection, view or budget request", async () => {
  let calls = 0;
  const issue = (fields: object) => httpAccounts({ ...options, fetch: async () => {
    calls++;
    const { bytes, contentType } = encodeMcpDirectory({ ...source, ...fields });
    return new Response(bytes, { headers: { "content-type": contentType } });
  } });
  const selected = issue({ selection: 1, targets: ["notes"] });
  expect((await selected.catalogSet!("test", signal(), ["notes"], workspace)).length).toBe(1);
  await expect(selected.catalogSet!("test", signal(), ["files"], workspace)).rejects.toThrow();
  await expect(selected.catalog("test", signal(), "notes", workspace)).rejects.toThrow();
  await expect(selected.catalogBudget!("test", signal(), workspace, ["notes_read_0"])).rejects.toThrow();
  await expect(issue({ page: 1 }).browsePage!("test", signal(), undefined, workspace)).rejects.toThrow();
  await expect(issue({ check: {} }).catalog("test", signal(), "notes", workspace)).rejects.toThrow();
  await expect(issue({}).catalog("test", signal(), "files", workspace)).rejects.toThrow();
  await expect(issue({ page: 1 }).catalog("test", signal(), "notes", workspace)).rejects.toThrow();
  await expect(issue({ apps: [service, service] }).catalog("test", signal(), undefined, workspace)).rejects.toThrow();
  expect(calls).toBe(9);
});
