import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { MCP_CORE_TOOL_NAMES, MCP_AUDIENCE, MCP_SCOPES } from "@admetos/contracts";
import { mintAgentToken } from "@admetos/sdk/auth";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { manifest, org, register, setup } from "@admetos/accounts/test/helpers.js";
import { installFirstPartyApp } from "@admetos/accounts/src/clients.js";
import { getConnection, insertConnection, putGrantStatement, setStatusStatement } from "../../apps/connections/src/store.js";
import inventory from "../../integrations/mcp/inventory.json";
import { fixture } from "../workerd/fixture.js";
import { apps } from "../workerd/stack.mjs";
import { exerciseRecordWorkers, installRecordWorkers } from "./mcp-target-records.js";
import { exerciseOwnerServices } from "./mcp-target-owners.js";

const root = process.env.MCP_TARGET_REHEARSAL;
const issuer = "https://accounts.admetos.invalid";
const gateway = "https://mcp.admetos.invalid/tools/mcp";
const directory = (paused: boolean) => join(root!, paused ? "paused" : "full");
const signal = () => AbortSignal.timeout(20_000);

for (const paused of [false, true]) {
  it.skipIf(!root)("runs the rendered target with Drive " + (paused ? "suspended" : "active"), async () => {
    const path = directory(paused);
    const env = await setup({ rehearsalIssuer: issuer, mcpOrigin: gateway });
    const acme = await org(env, "acme");
    const registration = (app: string) => JSON.parse(readFileSync(join(path, "apps", app,
      ["web", "candor", "research"].includes(app) ? "admetos-app.json" : "admetos.app.json"), "utf8"));
    const client = await register(env, registration("mcp"));
    await register(env, registration("web"));
    const govern = await register(env, manifest({
      id: "govern", firstParty: true, scopes: ["openid", "org:read", "agents:read", "agents:act"],
    }));
    const install = (appId: string) => installFirstPartyApp(env.auth, env.config, { org: "acme", appId }, { headers: env.operator });
    await install("govern");
    for (const id of apps.filter(a => !["mcp", "accounts", "events"].includes(a))) {
      await register(env, registration(id));
      await install(id); // Keep the suspended app installed to test the gateway boundary.
    }
    const records = process.env.MCP_TARGET_RECORDS === "1";
    if (records) await installRecordWorkers(env, acme, registration);
    const owners = process.env.MCP_TARGET_OWNERS === "1";
    if (owners) {
      await register(env, registration("notebooks"));
      await install("notebooks");
      await installRecordWorkers(env, acme, registration, ["projects"]);
    }
    const stack = await fixture(join(root!, "bundles"), env, client, undefined, path, records, owners);
    try {
      if (records) await exerciseRecordWorkers(stack, acme, env, gateway, paused);
      if (owners) await exerciseOwnerServices(stack, acme, env, gateway, paused);
      const key = await stack.issue(acme.owner.browser, "acme", MCP_SCOPES);
      const agent = { id: "agt_rendered12345", name: "Scout" };
      const machine = (await mintAgentToken({
        issuer, clientId: govern.clientId, clientSecret: govern.clientSecret!, org: "acme", agent, resource: MCP_AUDIENCE,
        fetch: (url, init) => stack.send("accounts", String(url), init),
      })).access_token;
      const links = await stack.db("connections");
      const id = "con_target_mcp12345", now = Date.now();
      await insertConnection(links, {
        id, orgId: acme.id, owner: { kind: "org" }, toolkit: "linear", provider: "composio",
        providerAccountId: "test-only", providerUserId: "test-org", createdBy: acme.owner.id,
      }, now);
      await setStatusStatement(links, id, "active", now).run();
      await putGrantStatement(links, (await getConnection(links, acme.id, id))!, { kind: "agent", id: agent.id }, acme.owner.id, now).run();
      const api = createGatewayClient({
        url: gateway + "/acme/all", client: { name: "rendered-target", version: "1" }, fetch: stack.replica,
      });
      const listed = async (token: string) => {
        const out: string[] = [];
        for await (const page of api.pages(token, signal())) for (const tool of page.tools) out.push(String(tool.name));
        return out;
      };
      const expected = (actor: "owner" | "agent") => inventory.tools.filter(t =>
        t.audiences.includes(actor) && (!paused || t.id !== "drive") &&
        (t.id !== "connections" || (actor === "agent" && t.name === "connections_linear_list_linear_issues"))).map(t => t.name);
      const owner = await listed(key);
      const delegated = await listed(machine);
      for (const [actor, out] of [["owner", owner], ["agent", delegated]] as const) {
        expect(out.filter(n => n.startsWith("admetos_"))).toHaveLength(MCP_CORE_TOOL_NAMES.length);
        expect(out.filter(n => !n.startsWith("admetos_")).sort()).toEqual(expected(actor).sort());
      }
      const ranked = await api.search({ token: key, signal: signal(), query: "list files", windowsPerRequest: 3, effect: "read" });
      expect(ranked.complete).toBe(true);
      expect(ranked.hits.some(t => t.name === "drive_list_files")).toBe(!paused);
      const read = async (name: string, token = key) => api.request({
        id: 1, method: "tools/call", params: { name: "admetos_read", arguments: { name, arguments: {} } },
        token, signal: signal(),
      });
      const drive = (await read("drive_list_files")).result;
      if (paused) expect(drive?.isError).toBe(true);
      else expect(drive?.structuredContent).toMatchObject({ files: [], folders: [] });
      const wallet = (await read("billing_wallet_summary")).result;
      expect(wallet?.isError).not.toBe(true);
      expect(wallet?.structuredContent).toHaveProperty("availableMicros");
      // Same product, role and scope. Only the reviewed operation is allowed.
      const fixed = await stack.fixedRead(acme.owner.browser, "acme",
        "admetos.read-list/v1 person\nbilling_wallet_summary billing:summary\n");
      const exact = await listed(fixed);
      expect(exact.filter(n => !n.startsWith("admetos_"))).toEqual(["billing_wallet_summary"]);
      const check = (token: string) => api.checkReads({ token, signal: signal(), names: [
        "drive_list_files", "billing_wallet_summary", "billing_org_budgets", "drive_create_folder",
      ] });
      expect((await check(key)).reads.map(r => r.state)).toEqual([paused ? "unavailable" : "listed", "listed", "listed", "unavailable"]);
      expect((await check(fixed)).reads.map(r => r.state)).toEqual(["unavailable", "listed", "unavailable", "unavailable"]);
      expect((await read("billing_wallet_summary", fixed)).result?.structuredContent).toHaveProperty("availableMicros");
      expect((await read("billing_org_budgets", fixed)).result?.isError).toBe(true);
      // No affinity between inspection and execution, even with a mounted URL.
      const primary = createGatewayClient({
        url: gateway + "/acme/all", client: { name: "rendered-target", version: "1" },
        fetch: (input, init) => stack.send("mcp", String(input), init),
      });
      const prepared = await api.prepareReads({ token: fixed, signal: signal(), names: ["billing_wallet_summary"] });
      expect(prepared.complete).toBe(true);
      const checked = (token: string) => primary.readPrepared({
        token, signal: signal(), reads: [{ name: "billing_wallet_summary" }], prepared,
      });
      expect((await checked(fixed)).complete).toBe(true);
      expect((await checked(key)).complete).toBe(false);
      await stack.submit(acme.owner.browser, "/mcp-permissions",
        new URLSearchParams({ org: "acme", target: "me", revision: "0", preset: "off" }));
      expect(await listed(key)).toHaveLength(MCP_CORE_TOOL_NAMES.length);
      expect(await listed(fixed)).toHaveLength(MCP_CORE_TOOL_NAMES.length);
      expect((await check(fixed)).reads.every(r => r.state === "unavailable")).toBe(true);
      expect((await read("billing_wallet_summary", fixed)).result?.isError).toBe(true);
      expect((await checked(fixed)).complete).toBe(false);
      expect((await read("billing_wallet_summary")).result?.isError).toBe(true);
      expect(await listed(machine)).toEqual(delegated);
      expect(stack.unexpected).toEqual([]);
      console.log("MCP_RENDERED", JSON.stringify({
        paused, owner: owner.length, agent: delegated.length, fixed: exact.length, off: MCP_CORE_TOOL_NAMES.length, verifiedLive: false,
      }));
    } finally {
      await stack.dispose();
      env.sqlite.close();
    }
  }, 90_000);
}
