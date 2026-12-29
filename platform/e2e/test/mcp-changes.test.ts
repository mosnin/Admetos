import { expect, it } from "vitest";
import {
  AppManifest, McpChangeCheck, mcpChangeCommitment, mcpChangeTools, mcpDigest,
  admitsTool, mcpChangeListRequest, mcpExchangeTools, mcpIssuedPermit, type ToolPolicyDeclaration,
} from "@admetos/contracts";
import { MCP_ORIGIN } from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { world, type Json } from "./mcp-products-world.js";
import { listingFixtures } from "./mcp-fixtures.js";

type World = Awaited<ReturnType<typeof world>>;
const action = (w: World, token: string, args: Json, core = "admetos_change") =>
  w.rpc(token, "tools/call", { name: core, arguments: args });
const preview = async (w: World, token: string, base: Json, proposal: Json) => {
  const r = await action(w, token, { ...base, previewChange: proposal }, "admetos_describe");
  expect(r.isError, JSON.stringify(r.content)).not.toBe(true);
  return McpChangeCheck.parse(r.structuredContent);
};

it("reviews and delivers one signed Drive action, including a duplicate service delivery and a compatibility replay", async () => {
  const w = await world(false, true);
  const mint = async () => {
    const form = new URLSearchParams({ name: "Drive action", org: "acme", days: "1", selection: "inherit", scope: "drive:write" });
    form.append("scope", "drive:read");
    const res = await w.submit("/mcp-keys", form);
    const key = /value="(amk_[A-Za-z0-9]+)"/.exec(await res.text())?.[1];
    if (!key) throw Error("Expected a Drive key");
    return key;
  };
  const token = await mint();
  const second = await mint();
  const base = { name: "drive_create_folder", idempotencyKey: "folder-reviewed" };
  const fields = { arguments: { name: "First draft" } };
  const client = createGatewayClient({ url: MCP_ORIGIN + "/acme", client: { name: "host", version: "1" },
    fetch: async (url, init) => w.gateway.fetch(new Request(url, init)) });
  const description = await client.request({ id: 1, method: "tools/call", signal: AbortSignal.timeout(5000), token,
    params: { name: "admetos_describe", arguments: { ...base, previewChange: fields } } });
  const check = McpChangeCheck.parse(description.result?.structuredContent);
  expect(check).toMatchObject({ name: base.name, mode: "inline", effect: "write", details: { requiredScopes: ["drive:write"] } });
  expect(w.policy.requests).toHaveLength(0);
  const submit = { ...base, ...fields, ifChangeMatches: check.ifChangeMatches };
  expect((await action(w, second, submit)).isError).toBe(true);
  expect((await action(w, token, { ...submit, arguments: { name: "Changed" } })).isError).toBe(true);
  expect(w.deliveries.length + w.policy.requests.length).toBe(0);
  const first = await client.request({ id: 2, method: "tools/call", signal: AbortSignal.timeout(5000), token,
    params: { name: "admetos_change", arguments: submit } });
  expect(first.receipt).toMatch(/^pdr_/);
  expect(first.result?.isError, JSON.stringify(first.result?.content)).not.toBe(true);
  expect(first.result?.structuredContent).toMatchObject({ name: fields.arguments.name });
  expect(w.policy.requests).toHaveLength(1);
  expect(w.listings).toHaveLength(4);
  for (const row of w.listings) {
    expect(row.app).toBe("drive");
    expect(row.selected).toContain("create_folder");
    expect(row.selected.length).toBeLessThanOrEqual(2);
    expect(row.names).toEqual([...row.selected].sort());
    expect(row.scopes).toEqual(["drive:write"]);
  }
  expect(w.seen.at(-1)).toMatchObject({ scope: "drive:write", permit: {
    purpose: "call", tool: "create_folder", effect: "write", definition: expect.stringMatching(/^sha256:/),
  } });
  expect(w.deliveries).toHaveLength(1);
  expect(w.deliveries[0]).toMatchObject({ result: { isError: true, content: [{ text: expect.stringContaining("already completed") }] } });
  expect((await w.call(base.name, fields.arguments, token, base.idempotencyKey)).isError).toBe(true);
  expect((await action(w, token, submit)).isError).toBe(true);
  expect(w.database.raw.prepare("select name from folder where org_id=?").all(w.acme.id)).toEqual([{ name: fields.arguments.name }]);
  expect((await w.status(base.name, base.idempotencyKey, token)).structuredContent?.operation).toMatchObject({
    state: "complete", productState: "complete", assessment: "acknowledged", retrySafe: false,
  });
  w.database.raw.close();
  w.sqlite.close();
}, 30000);

it("binds a private commitment on a new SDK product across lost delivery and live ACL changes", async () => {
  const w = await world(false, true);
  const { state, renewed: agent, raw } = await w.onboard();
  const base = { name: "notes_rename_note", idempotencyKey: "rename-review" };
  const fields = { arguments: { id: "one", title: "Lost reply" } };
  const privateNonce = "a4".repeat(32);
  const check = await preview(w, agent, base, { commitment: await mcpChangeCommitment(fields, privateNonce) });
  expect(check).toMatchObject({ mode: "private", suppliesProductKey: true });
  const submit = { ...base, ...fields, ifChangeMatches: check.ifChangeMatches, privateNonce };
  state.allowed = false;
  expect((await action(w, agent, submit)).isError).toBe(true);
  expect(state.calls + w.policy.requests.length).toBe(0);
  state.allowed = true;
  state.loseReply = true;
  expect((await action(w, agent, submit)).isError).toBe(true);
  expect(state.calls).toBe(1);
  expect(state.title).toBe("Lost reply");
  expect((await action(w, agent, submit)).isError).toBe(true);
  const checked = await w.status(base.name, base.idempotencyKey, agent);
  expect(checked.structuredContent?.operation).toMatchObject({
    state: "submitted", productState: "complete", assessment: "product_acknowledged", retrySafe: false,
  });
  expect(w.policy.requests).toHaveLength(1);
  expect(state.calls).toBe(1);
  raw.close();
  w.database.raw.close();
  w.sqlite.close();
}, 30000);

it("projects the sole reviewable action and available inverse for every product tool and role", async () => {
  const rows = [];
  for (const [id, [manifest, all]] of (await listingFixtures())) {
    const product = AppManifest.parse(manifest);
    const mcp = product.mcp!;
    const declared: ToolPolicyDeclaration[] = mcp.tools!;
    const listing = (Array.isArray(all) ? all : (all as Json).tools) as { name: string }[];
    const bytes = (tools: ToolPolicyDeclaration[]) => {
      const names = new Set(tools.map(t => t.name));
      const selected = listing.filter(t => names.has(t.name));
      expect(selected.length).toBe(names.size);
      return new TextEncoder().encode(JSON.stringify(selected)).length;
    };
    for (const role of ["agent", "owner", "admin", "member"] as const) {
      const agent = role === "agent";
      const scopes = agent ? product.auth.agents?.scopes ?? [] : product.auth.scopes;
      const tools = declared.filter(t => admitsTool(t, scopes, agent ? "agent" : "person", role));
      const app = { id, mcp: mcp.url, protocolVersion: mcp.protocolVersion, tools, scopes };
      for (const action of declared) {
        const allowed = tools.includes(action) && action.effect !== "read" && !action.credential;
        const needed = [action];
        if (typeof action.compensation === "object") {
          const name = action.compensation.tool;
          const inverse = tools.find(t => t.name === name);
          if (inverse && !inverse.credential && inverse !== action) needed.push(inverse);
        }
        const request = await mcpChangeListRequest(app, action.name);
        const selection = mcpExchangeTools(app, request);
        expect(mcpIssuedPermit(request)).not.toHaveProperty("onlyChange");
        expect(selection).toEqual(mcpChangeTools(app, action.name));
        if (allowed) {
          expect(selection?.map(t => t.name).sort()).toEqual(needed.map(t => t.name).sort());
          expect(mcpChangeTools({ ...app, protocolVersion: undefined }, action.name)).toBeUndefined();
        } else expect(selection).toBeUndefined();
        rows.push({
          id, role, name: action.name, effect: action.effect, credential: !!action.credential,
          installed: tools.includes(action), available: tools.length, width: selection?.length ?? 0,
          before: allowed ? bytes(tools) : 0, after: selection ? bytes(selection) : 0,
        });
      }
    }
  }
  const allowed = rows.filter(r => r.width);
  const before = rows.reduce((n, r) => n + r.before, 0);
  const after = rows.reduce((n, r) => n + r.after, 0);
  const inverse = rows.filter(r => r.width === 2).length;
  const actions = new Set(allowed.map(x => x.id + "_" + x.name)).size;
  const credentials = new Set(rows.filter(r => r.credential).map(x => x.id + "_" + x.name)).size;
  const possible = new Set(rows.filter(r => !r.credential && r.effect !== "read").map(x => x.id + "_" + x.name)).size;
  expect(actions).toBe(possible);
  expect(before).toBeGreaterThan(after);
  if (process.env.MCP_EVIDENCE === "1") console.log("MCP_CHANGE_CATALOG " + JSON.stringify({
    cases: rows.length, allowed: allowed.length, actions, credentials, inverse, before, after, digest: await mcpDigest(rows),
  }));
});
