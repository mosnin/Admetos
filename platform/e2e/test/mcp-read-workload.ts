import { expect } from "vitest";
import { MCP_AUDIENCE, formatMcpReadList, type Scope } from "@admetos/contracts";
import { mintAgentReadToken, mintAgentToken } from "@admetos/sdk/auth";
import { createGatewayProofs } from "@admetos/sdk/mcp-client";
import { MCP_ORIGIN } from "@admetos/contracts";
import { oauthHost } from "../workerd/oauth.js";
import { ISSUER, manifest, org, register, setup } from "@admetos/accounts/test/helpers.js";
import { installFirstPartyApp } from "@admetos/accounts/src/clients.js";
import { connectionsManifest } from "../../apps/connections/src/manifest.js";
import { messagingManifest } from "../../apps/messaging/src/manifest.js";
import research from "../../apps/research/admetos-app.json";
import billing from "../../apps/billing/admetos.app.json";
import collab from "../../apps/collab/admetos.app.json";
import candor from "../../apps/candor/admetos-app.json";
import cards from "../../apps/cards/admetos.app.json";
import drive from "../../apps/drive/admetos.app.json";

export function planFixture() {
  const file = "urn:admetos:drive:file:fil_" + "a".repeat(22);
  // Static, inert inputs. These runs inspect schemas without opening any record.
  const inputs = {
    candor_access_requests_list: {}, candor_answers_search: { query: "example" }, candor_disclosures_list: {},
    candor_evidence_list: {}, candor_review_list: {}, drive_list_files: {}, drive_search_files: { query: "fixture" },
    candor_disclosure_log_verify: {}, drive_get_bulk_plan: { plan: "bpl_" + "a".repeat(22) },
    drive_get_file: { file }, drive_list_activity: { file }, drive_read_file: { file },
  };
  const select = (count: number, principal: "person" | "agent") => formatMcpReadList({ principal,
    rows: Object.keys(inputs).slice(0, count).map(name => ({
      name, scopes: [name.startsWith("drive_") ? "drive:read" : "drive:app"],
    })),
  });
  return { inputs, select };
}

export function waveList(actor: "fixed" | "agent") {
  const reads = (scope: Scope, ...names: string[]) => names.map(name => ({ name, scopes: [scope] }));
  return formatMcpReadList({ principal: actor === "agent" ? "agent" : "person", rows: [
    ...reads("drive:read", "drive_list_files", "drive_search_files"),
    ...reads("drive:app", "candor_evidence_list", "candor_review_list"),
    ...(actor === "fixed" ? reads("billing:summary", "billing_wallet_summary", "billing_org_budgets") :
      reads("drive:app", "candor_access_requests_list", "candor_disclosures_list")),
  ] });
}

/** Shared disposable workspaces and identical grants for local comparisons. */
export async function readWorkload(bundles: string, cohorts: number, compare?: "resolution" | "waves" | "grants" | "plans" | "bursts" | "menus" | "directory" | "reuse") {
  const { fixture } = await import("../workerd/fixture.js");
  const env = await setup();
  const client = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const govern = await register(env, manifest({ id: "govern", firstParty: true, scopes: ["openid", "org:read", "agents:read", "agents:act"] }));
  const allProducts = compare === "directory" || compare === "reuse";
  const products = [drive, cards, candor, billing, ...(compare === "grants" ? [collab] : []),
    ...(allProducts ? [collab, research, connectionsManifest("https://connections.admetos.org"),
      messagingManifest("https://messaging.admetos.org")] : [])];
  const installed = ["govern"];
  for (const product of products) installed.push((await register(env, product)).appId);
  const workspaces: Awaited<ReturnType<typeof org>>[] = [];
  for (let i = 0; i < cohorts; i++) {
    const workspace = await org(env, "pair-" + i);
    for (const appId of installed) {
      await installFirstPartyApp(env.auth, env.config, { org: workspace.slug, appId }, { headers: env.operator });
    }
    workspaces.push(workspace);
  }
  const stack = await fixture(bundles, env, client, compare === "waves" ? undefined : compare);
  async function actors(i: number) {
    const db = await stack.db("drive");
    const w = workspaces[i]!;
    const marker = "Group fixture " + i;
    await db.prepare(`insert into folder (id,org_id,space_kind,space_ref,name,created_by_type,created_by,created_at)
      values (?,?,'workspace','',?,'user',?,?)`)
      .bind("fld_groupfixture_" + i, w.id, marker, w.owner.id, Date.now()).run();
    const shared = ["admetos.read-list/v1 person", "candor_evidence_list drive:app", "collab_recent_notifications collab:inbox",
      "drive_list_files drive:read", "drive_search_files drive:read", ""].join("\n");
    const capped = compare === "grants" ? await stack.fixedRead(w.member.browser, w.slug, shared, 150) : undefined;
    const fixed = await stack.fixedRead(w.owner.browser, w.slug, compare === "grants" ? shared : compare === "waves" ? waveList("fixed") : [
      "admetos.read-list/v1 person", "billing_wallet_summary billing:summary", "candor_evidence_list drive:app",
      "drive_list_files drive:read", "",
    ].join("\n"));
    const agentId = (index: number) => "agt_group_mcp12345_" + index;
    const mint = (index: number) => mintAgentToken({
      issuer: ISSUER, clientId: govern.clientId, clientSecret: govern.clientSecret!, org: w.slug,
      agent: { id: agentId(index), name: "Local agent" }, resource: MCP_AUDIENCE,
      fetch: (address, init) => stack.send("accounts", String(address), init),
    });
    // The issuer binds a machine id to one workspace. A mistaken
    // second enrollment must never become a cross-tenant workload.
    if (i) await expect(mint(0)).rejects.toMatchObject({ code: "invalid_grant" });
    const agent = (await mint(i)).access_token;
    let withdrawLink: (() => Promise<void>) | undefined;
    if (allProducts) {
      // Connections also checks its local link ACL. List and describe a
      // synthetic link for this agent, without contacting any provider.
      const { getConnection, insertConnection, newId, putGrantStatement, deleteGrantStatement, setStatusStatement } =
        await import("../../apps/connections/src/store.js");
      const links = await stack.db("connections");
      const id = newId("con"), now = Date.now();
      await insertConnection(links, {
        id, orgId: w.id, owner: { kind: "org" }, toolkit: "linear", provider: "composio",
        providerAccountId: "fixture-" + i, providerUserId: "fixture", createdBy: w.owner.id,
      }, now);
      await setStatusStatement(links, id, "active", now).run();
      const link = (await getConnection(links, w.id, id))!;
      await putGrantStatement(links, link, { kind: "agent", id: agentId(i) }, w.owner.id, now).run();
      withdrawLink = async () => { await deleteGrantStatement(links, link, { kind: "agent", id: agentId(i) }).run(); };
    }
    return { marker, fixed, capped, agent, slug: w.slug, withdrawLink };
  }
  async function budgetActors(i: number, three = false, issueTogether?: true) {
    const w = workspaces[i]!;
    const rows = ["candor_evidence_list drive:app", ...(three ? ["collab_recent_notifications collab:inbox"] : []),
      "drive_list_files drive:read", ""].join("\n");
    const list = "admetos.read-list/v1 person\n" + rows;
    const readInputs = JSON.stringify({ candor_evidence_list: {}, ...(three && { collab_recent_notifications: {} }), drive_list_files: {} });
    const key = await stack.fixedRead(w.member.browser, w.slug, list, undefined, readInputs, true, issueTogether);
    const url = MCP_ORIGIN + "/" + w.slug;
    const proofs = await createGatewayProofs({ issuer: ISSUER, url });
    const oauth = (await oauthHost(stack, w.owner.browser, w.slug, proofs, list, readInputs,
      three ? "drive:read drive:app collab:inbox" : undefined, issueTogether)).current;
    const agent = (await mintAgentReadToken({
      issuer: ISSUER, clientId: govern.clientId, clientSecret: govern.clientSecret!, orgId: w.id,
      agent: { id: "agt_budget_mcp12345_" + i, name: "Read observer" }, readInputs, oncePerTool: true, issueTogether,
      readList: "admetos.read-list/v1 agent\n" + rows, fetch: (address, init) => stack.send("accounts", String(address), init),
    })).access_token;
    const pool = three ? await stack.fixedRead(w.member.browser, w.slug, list, 3, readInputs) : undefined;
    return { url, proofs, key, oauth, agent, pool, orgId: w.id };
  }
  async function planActors(i: number) {
    const w = workspaces[i]!;
    const { inputs, select } = planFixture();
    const list = select(12, "person");
    const readInputs = JSON.stringify(inputs);
    const key = await stack.fixedRead(w.member.browser, w.slug, list, undefined, readInputs, true);
    const url = MCP_ORIGIN + "/" + w.slug;
    const proofs = await createGatewayProofs({ issuer: ISSUER, url });
    const oauth = (await oauthHost(stack, w.owner.browser, w.slug, proofs, list, readInputs)).current;
    const agent = (await mintAgentReadToken({
      issuer: ISSUER, clientId: govern.clientId, clientSecret: govern.clientSecret!, orgId: w.id,
      agent: { id: "agt_plan_mcp12345_" + i, name: "Plan observer" }, readInputs, oncePerTool: true,
      readList: select(12, "agent"), fetch: (address, init) => stack.send("accounts", String(address), init),
    })).access_token;
    return { url, proofs, key, oauth, agent, select };
  }
  return { stack, actors, budgetActors, planActors, async close() {
    try { await stack.dispose(); }
    finally { env.sqlite.close(); }
  } };
}
