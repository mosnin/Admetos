// Synthetic integration coverage for every installed product in the
// base target. No live credentials, hosted providers or mutations.
import { expect } from "vitest";
import { formatMcpReadList, MCP_AUDIENCE } from "@admetos/contracts";
import { mintAgentToken } from "@admetos/sdk/auth";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import type { org } from "@admetos/accounts/test/helpers.js";
import type { RegisteredApp } from "@admetos/accounts/src/clients.js";
import { getConnection, insertConnection, putGrantStatement, setStatusStatement } from "../../apps/connections/src/store.js";
import type { fixture } from "../workerd/fixture.js";

type Stack = Awaited<ReturnType<typeof fixture>>;
type Workspace = Awaited<ReturnType<typeof org>>;
const issuer = "https://accounts.admetos.invalid";
const gateway = "https://mcp.admetos.invalid/tools/mcp";
const task = "rtk_" + "a".repeat(20);
const receipt = "rsr_" + "b".repeat(20);

export async function rehearsalAgent(stack: Stack, acme: Workspace, govern: RegisteredApp) {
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
  return machine;
}

export async function completedTask(db: D1Database, acme: Workspace) {
  const now = Date.now();
  await db.batch([
    db.prepare(`insert into receipts (id,org_id,kind,provider,provider_ref,result_hash,created_at)
      values (?,?,'task','test','synthetic',?,?)`).bind(receipt, acme.id, "sha256:" + "0".repeat(64), now),
    db.prepare(`insert into tasks (id,org_id,processor,provider_ref,ceiling_micros,state,output,receipt_id,created_at,finished_at)
      values (?,?,'base','synthetic',0,'completed','{"title":"Current"}',?,?,?)`).bind(task, acme.id, receipt, now - 5, now),
  ]);
  return task;
}

export async function exerciseBaseReads(stack: Stack, acme: Workspace, machine: string, paused: boolean) {
  await completedTask(await stack.db("research"), acme);
  const owner = await stack.issue(acme.owner.browser, "acme", ["billing:summary", "research:read"]);
  const anchors = [
    ["candor_evidence_list", "drive:app"],
    ["collab_recent_notifications", "collab:inbox"],
    ["drive_list_files", "drive:read"],
  ] as const;
  const rows = anchors.slice(0, paused ? 2 : 3).map(([name, scope]) => ({ name, scopes: [scope] }));
  const list = formatMcpReadList({ principal: "person", rows });
  const inputs = JSON.stringify(Object.fromEntries(rows.map(r => [r.name, {}])));
  const fixed = await stack.fixedRead(acme.owner.browser, "acme", list, undefined, inputs, true);
  const receipts = new Set<string>();
  let requests = 0;
  const api = createGatewayClient({
    url: gateway + "/acme", client: { name: "base-read-rehearsal", version: "1" },
    fetch: (input, init) => requests++ % 2 ? stack.replica(input, init) : stack.send("mcp", String(input), init),
  });
  const auth = (token: string) => ({ token, signal: AbortSignal.timeout(30_000) });
  type Read = { name: string; arguments: Record<string, unknown> };
  async function group(token: string, reads: Read[], reserve = false) {
    const names = reads.map(r => r.name);
    const prepared = await api.prepareReads({ ...auth(token), names });
    expect(prepared.complete, JSON.stringify(prepared.reads.map(r => [r.name, r.state]))).toBe(true);
    const result = await api.readGroup({ ...auth(token), reads, prepared, ...(reserve && { requireAllTickets: true as const }) });
    if (result.status !== "returned") throw Error("Local read group refused " + result.reason);
    expect(result.complete, JSON.stringify(result.outcomes.map(r => [r.name, r.state]))).toBe(true);
    expect(result.outcomes.map(o => o.name)).toEqual(names);
    for (const item of result.outcomes) {
      if (item.state !== "success") throw Error("No product response for " + item.name);
      expect(receipts.has(item.receipt)).toBe(false);
      receipts.add(item.receipt);
      const body = item.structuredContent;
      switch (item.name) {
        case "billing_wallet_summary": expect(body).toHaveProperty("availableMicros"); break;
        case "research_get_task":
          expect(body).toMatchObject({ id: task, state: "completed", output: { title: "Current" }, receipt: { id: receipt } });
          break;
        case "cards_list_cards": expect(body).toMatchObject({ grants: [] }); break;
        case "messaging_peek": expect(body).toMatchObject({ messages: [] }); break;
        case "connections_linear_list_linear_issues": expect(body).toMatchObject({ data: { issues: [{ id: "ISSUE-1" }] } }); break;
        case "drive_list_files": expect(body).toMatchObject({ files: [], folders: [] }); break;
        case "collab_recent_notifications": expect(body).toMatchObject({ notifications: [] }); break;
        case "candor_evidence_list": expect(body).toMatchObject({ evidence: [], cursor: null }); break;
        default: throw Error("Unexpected fixture");
      }
    }
  }
  await group(owner, [{ name: "billing_wallet_summary", arguments: {} }, { name: "research_get_task", arguments: { id: task } }]);
  await group(machine, ["cards_list_cards", "messaging_peek", "connections_linear_list_linear_issues"]
    .map(name => ({ name, arguments: {} })));
  await group(fixed, rows.map(({ name }) => ({ name, arguments: {} })), true);
  await expect(api.prepareReads({ ...auth(fixed), names: [rows[0]!.name] })).rejects.toThrow(/401/);
  expect(receipts.size).toBe(paused ? 7 : 8);
  return { groups: 3, requests, receipts: receipts.size, fixed: rows.length, agent: 3 };
}
