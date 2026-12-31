import { checkFixtureListing } from "./mcp-fixture-listing.js";
import { createHash } from "node:crypto";
import { changeSession, oauthHost } from "../workerd/oauth.js";
import { expect, it } from "vitest";
import { durableObjectLimiter } from "@admetos/sdk/ratelimit";
import { d1McpCommands } from "@admetos/sdk/mcp-commands";
import { compareMcpReceipts, verifyMcpCommandOrder, verifyMcpCommands, verifyMcpReadRedemptions } from "@admetos/conformance";
import { d1McpReadRedemptions } from "@admetos/sdk/mcp";
import { createGatewayClient, createGatewayProofs } from "@admetos/sdk/mcp-client";
import { mintAgentReadToken, mintAgentToken } from "@admetos/sdk/auth";
import { deleteGrantStatement, getConnection, insertConnection, putGrantStatement, setStatusStatement } from "../../apps/connections/src/store.js";
import { MCP_CORE_TOOL_NAMES, MAX_TEAMS_PER_MEMBER, MCP_AUDIENCE, MCP_ORIGIN, MCP_SCOPES } from "@admetos/contracts";
import { ISSUER, manifest, org, person, register, setup } from "@admetos/accounts/test/helpers.js";
import { installFirstPartyApp } from "@admetos/accounts/src/clients.js";
import billing from "../../apps/billing/admetos.app.json";
import { newId as candorId, candorUrn } from "../../apps/candor/src/ids.js";
import candor from "../../apps/candor/admetos-app.json";
import cards from "../../apps/cards/admetos.app.json";
import collab from "../../apps/collab/admetos.app.json";
import drive from "../../apps/drive/admetos.app.json";
import research from "../../apps/research/admetos-app.json";
import { connectionsManifest } from "../../apps/connections/src/manifest.js";
import { messagingManifest } from "../../apps/messaging/src/manifest.js";

// The release command supplies an isolated set of Wrangler dry-run bundles.
// The ordinary test suite needs neither a running server nor hosted services.
// Allow for all eleven bundles and migrations on a shared runner. The test
// deadline covers the whole sequence. Individual call budgets stay in force.
const bundles = process.env.MCP_LOCAL_BUNDLES;
it.skipIf(!bundles)("runs the enterprise address and all product bundles on local workerd", async () => {
  const { fixture } = await import("../workerd/fixture.js");
  const env = await setup();
  const acme = await org(env, "acme");
  const reviewer = await person(env, "reviewer@acme.example");
  await env.auth.api.addMember({ body: { userId: reviewer.id, organizationId: acme.id, role: "admin" } });
  const client = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const govern = await register(env, manifest({ id: "govern", firstParty: true, scopes: ["openid", "org:read", "agents:read", "agents:act"] }));
  await installFirstPartyApp(env.auth, env.config, { org: "acme", appId: "govern" }, { headers: env.operator });
  const products = [billing, candor, cards, collab, drive, research,
    connectionsManifest("https://connections.admetos.org"), messagingManifest("https://messaging.admetos.org")];
  for (const product of products) {
    if (typeof product.id !== "string") throw Error("Missing fixture product id");
    await register(env, product);
    await installFirstPartyApp(env.auth, env.config, { org: "acme", appId: product.id }, { headers: env.operator });
  }
  const stack = await fixture(bundles!, env, client);
  try {
    // D1 has a smaller compound SELECT limit than the SQLite adapter.
    // Exercise the full team projection together with a six-product grant,
    // a single-product call and the separate agent path in the real bundle.
    const accounts = await stack.db("accounts");
    const teams = Array.from({ length: MAX_TEAMS_PER_MEMBER }, (_, i) => "tem_" + String(i).padStart(26, "0"));
    const at = Date.now();
    await accounts.batch(teams.flatMap(team => [
      accounts.prepare("insert into orgTeam values (?,?,?,?,?)").bind(team, acme.id, team, at, at),
      accounts.prepare("insert into orgTeamMember values (?,?,?,?)").bind(team, acme.id, acme.owner.id, at),
    ]));
    const issue = (scopes: readonly string[]) => stack.issue(acme.owner.browser, "acme", scopes);
    const key = await issue(MCP_SCOPES);
    let seq = 0;
    type Result = { tools?: { name: string }[]; nextCursor?: string; isError?: boolean; structuredContent?: Record<string, unknown>; content?: unknown[] };
    async function rpc(method: string, params: Record<string, unknown> = {}, suffix = "", token = key) {
      const response = await stack.send("mcp", MCP_ORIGIN + "/acme" + suffix, {
        method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + token },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++seq, method, params }),
      });
      expect(response.status).toBe(200);
      const message = await response.json() as { result: Result; error?: unknown };
      expect(message.error).toBeUndefined();
      return message.result;
    }
    const list = async (token = key) => {
      const result = new Set<string>();
      let cursor: string | undefined;
      for (let page = 0; page < 8; page++) {
        const resp = await rpc("tools/list", cursor ? { cursor } : {}, "/all", token);
        for (const { name } of resp.tools!) {
          expect(result.has(name)).toBe(false);
          result.add(name);
        }
        if (!resp.nextCursor) return [...result];
        cursor = resp.nextCursor;
      }
      throw Error("Unexpected continuation");
    };
    const blocked = await stack.send("mcp", MCP_ORIGIN + "/acme", {
      method: "POST", headers: { origin: "https://browser.example.invalid", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "tools/list" }),
    });
    expect(blocked.status).toBe(403);
    await blocked.text();
    expect((await rpc("tools/list")).tools).toHaveLength(MCP_CORE_TOOL_NAMES.length);
    const names = await list();
    checkFixtureListing(names, "workerOwner");
    const counts = Object.fromEntries(products.map(p => [String(p.id), names.filter(n => n.startsWith(p.id + "_")).length]));
    expect(counts).toEqual({ billing: 2, candor: 18, cards: 3, collab: 3, drive: 21, research: 8, connections: 0, messaging: 0 });
    expect(names).not.toContain("cards_pay");
    // One full group on the actual D1 binding, including all 72 bound
    // parameters. Each decision retains its own id and application.
    const audited = await accounts.prepare(`select at, count(*) n, count(distinct target) targets,
      count(distinct id) ids from auditLog where organizationId=? and actorId=? and action='token.exchanged'
      and json_extract(detail,'$.purpose')='list' group by at order by n desc limit 1`)
      .bind(acme.id, acme.owner.id).first<{ n: number; targets: number; ids: number }>();
    expect(audited?.n).toBeGreaterThanOrEqual(6);
    expect(audited?.targets).toBe(audited?.n);
    expect(audited?.ids).toBe(audited?.n);
    // A fresh workspace has no connector grants. Create a separate grant
    // for this agent only, using the product's own store and a local schema.
    const agent = { id: "agt_local_mcp12345", name: "Scout" };
    const machine = (await mintAgentToken({
      issuer: ISSUER, clientId: govern.clientId, clientSecret: govern.clientSecret!,
      org: "acme", agent, resource: MCP_AUDIENCE,
      fetch: (url, options) => stack.send("accounts", String(url), options),
    })).access_token;
    const links = await stack.db("connections");
    const id = "con_local_mcp12345";
    const now = Date.now();
    await insertConnection(links, {
      id, orgId: acme.id, owner: { kind: "org" }, toolkit: "linear", provider: "composio",
      providerAccountId: "test-only", providerUserId: "test-org", createdBy: acme.owner.id,
    }, now);
    await setStatusStatement(links, id, "active", now).run();
    const connection = (await getConnection(links, acme.id, id))!;
    await putGrantStatement(links, connection, { kind: "agent", id: agent.id }, acme.owner.id, now).run();
    const delegated = await list(machine);
    checkFixtureListing(delegated, "workerAgent");
    expect(delegated).toContain("messaging_peek");
    expect(delegated).toContain("cards_pay");
    expect(delegated).toContain("connections_linear_list_linear_issues");
    expect(delegated.filter(name => name.startsWith("billing_"))).toEqual([]);
    expect((await list()).some(name => name.startsWith("connections_"))).toBe(false);
    await deleteGrantStatement(links, connection, { kind: "agent", id: agent.id }).run();
    const revoked = await rpc("tools/call", {
      name: "admetos_call", arguments: { name: "connections_linear_list_linear_issues", arguments: {} },
    }, "", machine);
    expect(revoked.isError).toBe(true);
    const { current: oauth, previous } = await oauthHost(stack, acme.owner.browser, "acme");
    for (const stale of previous) expect(await list(stale)).toHaveLength(MCP_CORE_TOOL_NAMES.length);
    const address = MCP_ORIGIN + "/acme";
    const proofs = await createGatewayProofs({ issuer: ISSUER, url: address });
    const bound = await oauthHost(stack, acme.owner.browser, "acme", proofs);
    const impact = await stack.submit(acme.owner.browser, "/mcp-clients", new URLSearchParams({
      org: "acme", list: "connected", action: "settings", revision: "0", intent: "preview",
      oauth: "all", dpop: "on", keys: "on", agents: "on", specialists: "on",
    }));
    expect(impact).toContain("1 of 2 connected public OAuth registrations");
    const signed = createGatewayClient({
      url: address, client: { name: "workerd-proof", version: "1" }, fetch: stack.replica, proofs,
    });
    const directoryWithProof = await signed.search({
      query: "list files", app: "drive", effect: "read", token: bound.current, signal: AbortSignal.timeout(10_000),
    });
    expect(directoryWithProof.hits.map(row => row.name)).toContain("drive_list_files");
    const rankedInput = {
      query: "list files", effect: "read" as const, token: bound.current, includeSchemas: true, signal: AbortSignal.timeout(20_000),
    };
    const grouped = await signed.search({ ...rankedInput, windowsPerRequest: 3 });
    expect(grouped.hits.map(row => row.name)).toContain("drive_list_files");
    expect(grouped).toEqual(await signed.search(rankedInput));
    const proofInventory = await signed.inventory({ token: bound.current, effect: "read", signal: AbortSignal.timeout(20_000) });
    expect(proofInventory.tools).toContainEqual({ name: "drive_list_files", app: "drive", effect: "read" });
    expect(proofInventory.tools.every(t => t.effect === "read")).toBe(true);
    const callWithProof = await signed.request({
      token: bound.current, signal: AbortSignal.timeout(10_000), id: 1, method: "tools/call",
      params: { name: "admetos_call", arguments: { name: "drive_list_files", arguments: {} } },
    });
    expect(callWithProof.result?.structuredContent).toMatchObject({ files: [], folders: [] });
    const once = await proofs.resourceProof(bound.current);
    const opts = {
      method: "POST", headers: { "content-type": "application/json", authorization: "DPoP " + bound.current, dpop: once },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    };
    const race = await Promise.all([stack.send("mcp", address, opts), stack.replica(address, opts)]);
    expect(race.map(r => r.status).sort()).toEqual([200, 401]);
    await Promise.all(race.map(r => r.body?.cancel()));
    const plain = await stack.send("mcp", address, { ...opts, headers: {
      "content-type": "application/json", authorization: "Bearer " + bound.current,
    } });
    expect(plain.status).toBe(401);
    await plain.body?.cancel();
    const chosen = ["drive_list_files", "candor_evidence_list"];
    const readHost = await oauthHost(stack, acme.owner.browser, "acme", proofs, [
      "admetos.read-list/v1 person", "candor_evidence_list drive:app", "drive_list_files drive:read", "",
    ].join("\n"));
    const consentId = await accounts.prepare("select id from oauthConsent where mcpReadMode=1").first<string>("id");
    expect(consentId).toBeTruthy();
    expect(await accounts.prepare("select count(*) from mcpReadApproval").first("count(*)")).toBe(1);
    await stack.submit(acme.owner.browser, "/mcp-permissions",
      new URLSearchParams({ org: "acme", target: "client:" + consentId, revision: "1", preset: "inherit" }));
    expect(await accounts.prepare("select revision from mcpBoundary where kind='client'").first("revision")).toBe(2);
    const reviewed = { token: readHost.current, signal: AbortSignal.timeout(15_000) };
    const visibility = await signed.checkReads({ ...reviewed, names: [...chosen, "drive_search_files"] });
    expect(visibility.reads.map(row => row.state)).toEqual(["listed", "listed", "unavailable"]);
    const approved = await signed.prepareReads({ ...reviewed, names: chosen });
    const reviewedList = await signed.prepareReadList({ ...reviewed, principal: "person", list: [
      "admetos.read-list/v1 person", "candor_evidence_list drive:app", "drive_list_files drive:read",
    ].join("\n") });
    const runSelection = () => signed.reviewReadPlan({ report: reviewedList, reads: chosen.map(name => ({ name })), limits: { maxMixedGroups: 1 } });
    const afterPause = runSelection();
    expect(await signed.runReadPlan({ ...reviewed, plan: runSelection() })).toMatchObject({
      complete: true, requestsStarted: 1, successes: 2, reads: chosen.map(name => ({ name, state: "success" })),
    });
    const useSelection = () => signed.readGroup({
      token: readHost.current, signal: AbortSignal.timeout(15_000), prepared: approved, reads: chosen.map(name => ({ name })),
    });
    expect(await useSelection()).toMatchObject({ status: "returned", complete: true,
      outcomes: chosen.map(name => ({ state: "success", name })) });
    // All decisions below use the same sender-bound OAuth token and
    // grant. A safety change must reach even an already-prepared group.
    let revision = 2;
    const safetyChecks = [
      ["basic", "listed", "unavailable"], ["paused", "unavailable", "unavailable"],
      ["reads", "listed", "listed"], ["normal", "listed", "listed"],
    ] as const;
    for (const [level, drive, candor] of safetyChecks) {
      const before = stack.policy.requests.length;
      const proposed = await stack.submit(acme.owner.browser, "/mcp-safety", new URLSearchParams({
        org: "acme", target: "client:" + consentId, revision: String(revision++), step: "review", safety: level,
      }));
      const form = new URLSearchParams([...proposed.matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)]
        .map(m => [m[1]!, m[2]!]));
      if (level === "reads" || level === "normal") form.set("resume", "yes");
      expect(await stack.submit(acme.owner.browser, "/mcp-safety", form)).toContain("Safety limit saved");
      const visible = await signed.checkReads({
        token: readHost.current, signal: AbortSignal.timeout(15_000), names: [...chosen, "drive_search_files"],
      });
      expect(visible.reads.map(row => row.state)).toEqual([drive, candor, "unavailable"]);
      if (candor === "unavailable") expect((await useSelection()).status).toBe("refused");
      if (level === "paused") {
        const blocked = await signed.runReadPlan({ ...reviewed, plan: afterPause });
        expect(blocked).toMatchObject({ status: "stopped", successes: 0, groups: [{ status: "refused" }] });
      }
      expect(stack.policy.requests.length).toBe(before);
    }
    const limited = await issue(["drive:read"]);
    const preview = await stack.submit(acme.owner.browser, "/mcp-permissions", new URLSearchParams({
      org: "acme", target: "workspace", preset: "inherit", enrollment: "require", revision: "0", intent: "preview",
    }));
    expect(preview).toMatch(/access keys<\/strong> · 2 total\s+· 2 inherit/);
    expect(preview).toMatch(/agents<\/strong> · 1 total\s+· 1 inherit/);
    const narrow = await list(limited);
    expect(narrow).toContain("drive_list_files");
    expect(await list(oauth)).toEqual(narrow);
    const request = { name: "drive_list_files", arguments: {} };
    const oauthRead = () => rpc("tools/call", { name: "admetos_read", arguments: request }, "", oauth);
    expect((await oauthRead()).structuredContent).toMatchObject({ files: [], folders: [] });
    expect(narrow).not.toContain("drive_create_folder");
    expect(narrow).not.toContain("cards_list_cards");
    const call = (name: string, args: Record<string, unknown> = {}, idempotencyKey?: string) =>
      rpc("tools/call", { name: "admetos_call", arguments: { name, arguments: args, idempotencyKey } });
    const read = await call("drive_list_files");
    expect(read.isError, JSON.stringify(read.content)).not.toBe(true);
    const create = () => call("drive_create_folder", { name: "Local fixture" }, "workerd-intent-1");
    const status = async (checkProduct = false) => (await rpc("tools/call", {
      name: "admetos_describe", arguments: { name: "drive_create_folder", idempotencyKey: "workerd-intent-1", checkProduct },
    })).structuredContent?.operation;
    expect(await status()).toMatchObject({ state: "absent" });
    expect(await status(true)).toMatchObject({ assessment: "no_record", state: "absent", productState: "absent", retrySafe: false });
    // Interleave legacy core calls and native stateless ones at a distinct
    // gateway Worker. The durable identity is independent of both spellings.
    const replica = createGatewayClient({
      url: MCP_ORIGIN + "/acme/all", client: { name: "workerd-test", version: "1" }, fetch: stack.replica,
    });
    const find = () => replica.search({
      query: "list files", app: "drive", effect: "read", token: key, signal: AbortSignal.timeout(10_000),
    });
    const directory = await find();
    expect(directory.complete).toBe(true);
    expect(directory.hits.map(h => h.name)).toContain("drive_list_files");
    const keySearch = await replica.search({
      query: "list files", effect: "read", windowsPerRequest: 3, token: key, signal: AbortSignal.timeout(10_000),
    });
    expect(keySearch.hits.map(h => h.name)).toContain("drive_list_files");
    expect(keySearch.complete).toBe(true);
    const namesForGroup = ["drive_list_files", "candor_evidence_list", "billing_wallet_summary"];
    const preparedGroup = await replica.prepareReads({ token: key, signal: AbortSignal.timeout(15_000), names: namesForGroup });
    const primary = createGatewayClient({
      url: MCP_ORIGIN + "/acme", client: { name: "group-host", version: "1" },
      fetch: (url, init) => stack.send("mcp", String(url), init),
    });
    const inventoryInput = { token: key, signal: AbortSignal.timeout(20_000) };
    const [firstInventory, secondInventory] = await Promise.all([
      primary.inventory(inventoryInput), replica.inventory(inventoryInput),
    ]);
    expect(firstInventory.tools).toEqual(secondInventory.tools);
    expect(firstInventory.tools.map(t => t.name)).toContain("drive_list_files");
    // Govern issues an input-pinned read set through the compiled issuer.
    // One replica checks the declarations, the other obtains the tickets.
    const job = { ...agent, id: "agt_local_run12345" };
    const run = (await mintAgentReadToken({
      issuer: ISSUER, clientId: govern.clientId, clientSecret: govern.clientSecret!, orgId: acme.id, agent: job,
      readList: "admetos.read-list/v1 agent\ndrive_list_files drive:read\ndrive_search_files drive:read\n",
      readInputs: '{"drive_list_files":{},"drive_search_files":{"query":"sample"}}',
      fetch: (url, options) => stack.send("accounts", String(url), options),
    })).access_token;
    const agentPair = [{ name: "drive_list_files" }, { name: "drive_search_files", arguments: { query: "sample" } }];
    const authorization = () => ({ token: run, signal: AbortSignal.timeout(15_000) });
    const runPlan = await replica.prepareReads({ ...authorization(), names: agentPair.map(r => r.name) });
    expect(runPlan.complete).toBe(true);
    const runPair = () => primary.readGroup({ ...authorization(), prepared: runPlan, reads: agentPair });
    expect(await runPair()).toMatchObject({ status: "returned", complete: true, outcomes:
      agentPair.map(({ name }) => ({ state: "success", name, receipt: expect.any(String) })) });
    const runMenu = await list(run);
    expect(runMenu.sort()).toEqual(["admetos_describe", "admetos_read", "admetos_read_group", "admetos_search",
      "drive_list_files", "drive_search_files"]);
    const variable = (await mintAgentReadToken({
      issuer: ISSUER, clientId: govern.clientId, clientSecret: govern.clientSecret!, orgId: acme.id, agent: job,
      readList: "admetos.read-list/v1 agent\ndrive_list_files drive:read\ndrive_search_files drive:read\n",
      fetch: (url, options) => stack.send("accounts", String(url), options),
    })).access_token;
    const onePass = await mintAgentReadToken({
      issuer: ISSUER, clientId: govern.clientId, clientSecret: govern.clientSecret!, orgId: acme.id, agent,
      readList: "admetos.read-list/v1 agent\ndrive_list_files drive:read\ndrive_search_files drive:read\n",
      readInputs: '{"drive_list_files":{},"drive_search_files":{"query":"sample"}}', oncePerTool: true,
      fetch: (url, options) => stack.send("accounts", String(url), options),
    });
    let policyRevision = 0;
    const agentPolicy = async (agents: string) => {
      const fields = new URLSearchParams({
        org: "acme", list: "connected", action: "settings", revision: String(policyRevision++), intent: "preview",
        oauth: "all", dpop: "off", keys: "on", agents, agentPolicy: "1", specialists: "on",
      });
      const preview = await stack.submit(acme.owner.browser, "/mcp-clients", fields);
      expect(preview).toContain("Active agent identities · 2");
      const proof = /name="confirmation" value="(v3\.[0-9]+\.[^"]+)"/.exec(preview)?.[1];
      expect(proof).toBeDefined();
      fields.set("intent", "save");
      fields.set("confirmation", proof!);
      expect(await stack.submit(acme.owner.browser, "/mcp-clients", fields)).toContain("Workspace client rules saved.");
    };
    const offered = async (token: string) => (await list(token)).includes("drive_list_files");
    // Keep all four issued credentials across every transition.
    const qualify = () => Promise.all([machine, variable, run, onePass.access_token].map(offered));
    await agentPolicy("selected");
    expect(await qualify()).toEqual([false, true, true, true]);
    await agentPolicy("fixed");
    expect(await qualify()).toEqual([false, false, true, true]);
    expect(await runPair()).toMatchObject({ status: "returned", complete: true });
    await agentPolicy("once");
    expect(await qualify()).toEqual([false, false, false, true]);
    await agentPolicy("off");
    expect(await qualify()).toEqual([false, false, false, false]);
    expect((await runPair()).complete).toBe(false);
    await agentPolicy("on");
    expect(await qualify()).toEqual([true, true, true, true]);
    // Restrict one identity without changing either credential of the
    // other. Both the policy revision and the live grant must be checked.
    for (const [rev, setting] of ["once", "inherit"].entries()) {
      const proposed = await stack.submit(acme.owner.browser, "/mcp-safety", new URLSearchParams({
        org: "acme", target: "agent:" + job.id, revision: String(rev), step: "review", agentReads: setting,
      }));
      expect(proposed).toContain("Combined credential rule after saving");
      const confirm = new URLSearchParams([...proposed.matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)]
        .map(m => [m[1]!, m[2]!]));
      if (rev) confirm.set("resume", "yes");
      expect(await stack.submit(acme.owner.browser, "/mcp-safety", confirm)).toContain("Safety limit saved");
      expect(await qualify()).toEqual([true, !!rev, !!rev, true]);
      expect((await runPair()).complete).toBe(!!rev);
    }
    const policyEvents = await accounts.prepare(`select json_extract(detail,'$.agentReads') as mode
      from auditLog where action='mcp_clients.changed' and organizationId=? order by seq`).bind(acme.id).all();
    expect(policyEvents.results.map(row => row.mode)).toEqual(["selected", "fixed", "once", "off", "general"]);
    await accounts.prepare("update agentPrincipal set status='revoked' where agentId=?").bind(job.id).run();
    await expect(runPair()).rejects.toThrow();
    const readTogether = () => primary.readGroup({
      token: key, signal: AbortSignal.timeout(15_000), prepared: preparedGroup, reads: namesForGroup.map(name => ({ name })),
    });
    expect(await readTogether()).toMatchObject({ status: "returned", complete: true, outcomes:
      namesForGroup.map(name => ({ state: "success", name })) });
    const readGroup = () => replica.readMany({
      token: key, signal: AbortSignal.timeout(15_000),
      reads: [{ name: "drive_list_files" }, { name: "drive_create_folder", arguments: { name: "Never via read" } }],
    });
    expect((await readGroup()).outcomes.map(o => o.state)).toEqual(["success", "tool_error"]);
    const direct = async () => {
      const reply = await replica.request({
        token: key, signal: AbortSignal.timeout(15_000), id: ++seq, method: "tools/call",
        params: { name: "drive_create_folder", arguments: { name: "Local fixture", admetosOperationKey: "workerd-intent-1" } },
      });
      expect(reply.status).toBe(200);
      expect(reply.error).toBeUndefined();
      expect(reply.result).toBeDefined();
      return reply.result as Result;
    };
    const burst = await Promise.all(Array.from({ length: 8 }, (_, i) => i % 2 ? direct() : create()));
    for (const duplicate of burst.filter(r => r.isError)) {
      expect(JSON.stringify(duplicate.content)).toMatch(/already completed|was submitted/);
    }
    const winners = burst.filter(r => r.isError !== true);
    expect(winners).toHaveLength(1);
    const first = winners[0]!;
    expect(first.structuredContent).toMatchObject({ name: "Local fixture", items: 0 });
    expect(await status()).toMatchObject({ state: "complete" });
    expect(await status(true)).toMatchObject({ assessment: "acknowledged", state: "complete", productState: "complete", retrySafe: false });
    expect(await replica.inspectOperation({
      name: "drive_create_folder", idempotencyKey: "workerd-intent-1", token: key, signal: AbortSignal.timeout(15_000),
    })).toMatchObject({ assessment: "acknowledged", state: "complete", productState: "complete", retrySafe: false });
    expect((await create()).isError).toBe(true);
    const db = await stack.db("drive");
    const folders = () => db.prepare("select count(*) as n from folder where org_id = ?").bind(acme.id).first("n");
    expect(await folders()).toBe(1);
    expect(await db.prepare("select count(*) as n from admetos_mcp_commands where completed_at is not null").first("n")).toBe(1);
    stack.setPolicyAvailable(false);
    expect((await call("drive_create_folder", { name: "Unavailable" }, "workerd-intent-2")).isError).toBe(true);
    expect(await folders()).toBe(1);
    stack.setPolicyAvailable(true);
    // Two hosts observe the same unused operation key before either
    // dispatches. The private previews differ, the durable intent is one.
    const action = { name: "drive_create_folder", arguments: { name: "Reviewed folder" }, idempotencyKey: "workerd-intent-3" };
    const auth = () => ({ token: key, signal: AbortSignal.timeout(15_000) });
    const hosts = [primary, replica];
    const changeRequirement = async (required: boolean, approvals = false) => {
      const number = await accounts.prepare("select coalesce(max(revision),0) r from mcpBoundary where organizationId=? and kind='workspace'")
        .bind(acme.id).first<number>("r");
      const proposed = await stack.submit(acme.owner.browser, "/mcp-safety", new URLSearchParams({
        org: "acme", target: "workspace", revision: String(number), step: "review",
        ...(approvals ? {
          changePeople: required ? "2" : "0", changeAdmins: required ? "1" : "0",
          irreversiblePeople: required ? "3" : "0", irreversibleAdmins: required ? "2" : "0",
        } : { changeReview: required ? "require" : "inherit" }),
      }));
      const form = new URLSearchParams([...proposed.matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)]
        .map(m => [m[1]!, m[2]!]));
      if (!required) form.set("resume", "yes");
      expect(await stack.submit(acme.owner.browser, "/mcp-safety", form)).toContain("Safety limit saved");
    };
    const old = await primary.reviewChange({ change: action, ...auth() });
    const beforeReview = stack.policy.requests.length;
    await changeRequirement(true);
    expect(await primary.submitChange({ review: old, ...auth() })).toMatchObject({ status: "unconfirmed" });
    expect((await call(action.name, action.arguments, action.idempotencyKey)).isError).toBe(true);
    expect(await list()).not.toContain(action.name);
    expect(await list(machine)).not.toContain("cards_pay");
    expect((await replica.search({ ...auth(), app: "drive", query: "create folder", effect: "write" })).hits)
      .toContainEqual(expect.objectContaining({ name: action.name, requiresChangeReview: true }));
    expect((await replica.checkReads({ ...auth(), names: namesForGroup })).reads.map(r => r.state))
      .toEqual(["listed", "listed", "listed"]);
    expect(stack.policy.requests).toHaveLength(beforeReview);
    const reviews = await Promise.all(hosts.map(host => host.reviewChange({ change: action, ...auth() })));
    expect(new Set(reviews.map(r => r.check.intentId)).size).toBe(2);
    expect(await folders()).toBe(1);
    const changeResults = await Promise.all(hosts.map((host, i) => host.submitChange({ review: reviews[i]!, ...auth() })));
    expect(changeResults.filter(d => d.status === "returned")).toEqual([
      expect.objectContaining({ receipt: expect.any(String), result: expect.objectContaining({
        structuredContent: expect.objectContaining({ name: "Reviewed folder", items: 0 }),
      }) }),
    ]);
    expect(changeResults.filter(d => d.status === "unconfirmed")).toHaveLength(1);
    for (const [i, host] of hosts.entries()) {
      await expect(host.submitChange({ review: reviews[i]!, ...auth() })).rejects.toThrow(TypeError);
      expect(await host.inspectOperation({ ...auth(), name: action.name, idempotencyKey: action.idempotencyKey }))
        .toMatchObject({ assessment: "acknowledged", state: "complete", productState: "complete", retrySafe: false });
    }
    expect(await folders()).toBe(2);
    expect(await db.prepare("select count(*) as n from admetos_mcp_commands where completed_at is not null").first("n")).toBe(2);
    // A local minimum independently escalates the remote allow. A
    // demotion at Accounts must block the exchange even after approval.
    await changeRequirement(true, true);
    await changeRequirement(false);
    expect(await list()).not.toContain(action.name);
    const heldAction = { ...action, idempotencyKey: "workerd-intent-4", arguments: { name: "Independent review" } };
    const heldReview = await primary.reviewChange({ change: heldAction, ...auth() });
    expect(heldReview.check.requiresApproval).toEqual({ people: 2, admins: 1 });
    const pending = await primary.submitChange({ review: heldReview, ...auth() });
    expect(pending.status).toBe("pending_approval");
    if (pending.status !== "pending_approval") throw Error("No approval");
    let handle = pending.approval.id;
    expect(stack.approvals.opened).toHaveLength(1);
    expect(JSON.stringify(stack.approvals.opened)).not.toContain("Independent review");
    const follow = async (host: typeof primary, mode: "status" | "execute") => {
      const response = await host.request({
        ...auth(), id: ++seq, method: "tools/call", params: { name: "admetos_approval", arguments: { id: handle, mode } },
      });
      expect(response.status).toBe(200);
      expect(response.error).toBeUndefined();
      expect(response.result).toBeDefined();
      return response.result as Result;
    };
    const vote = (id: string, role: string) => stack.approvals.vote(handle, { principal: { kind: "person", id, role },
      decision: "approve", at: new Date().toISOString() });
    expect(vote(acme.owner.id, "owner")).toBe("pending");
    expect(vote(acme.member.id, "member")).toBe("pending");
    expect((await follow(replica, "status")).structuredContent?.status).toBe("pending");
    expect(await folders()).toBe(2);
    expect(vote(reviewer.id, "admin")).toBe("approved");
    expect((await follow(primary, "status")).structuredContent?.status).toBe("approved");
    const role = (value: string) => accounts.prepare("update member set role=? where organizationId=? and userId=?")
      .bind(value, acme.id, reviewer.id).run();
    const granted = () => accounts.prepare(`select count(*) n from auditLog where action='token.exchanged' and target='drive'
      and json_extract(detail,'$.approvalPeople')=2 and json_extract(detail,'$.approvalAdmins')=1`).first("n");
    await role("member");
    expect((await follow(replica, "execute")).structuredContent?.status).toBe("approval_unconfirmed");
    expect(await granted()).toBe(0);
    expect(await folders()).toBe(2);
    expect(stack.approvals.reports).toMatchObject([{ handle, outcome: { outcome: "refused", reason: "approval_unconfirmed" } }]);
    await role("admin");
    expect((await follow(primary, "execute")).structuredContent?.status).toBe("approval_unconfirmed");
    expect(await granted()).toBe(0);
    // An explicitly reviewed different intent requires new votes.
    const freshAction = { ...heldAction, idempotencyKey: "workerd-intent-5", arguments: { name: "Second independent review" } };
    const fresh = await replica.reviewChange({ change: freshAction, ...auth() });
    const next = await replica.submitChange({ review: fresh, ...auth() });
    if (next.status !== "pending_approval" || next.approval.id === handle) throw Error("No new approval");
    handle = next.approval.id;
    expect(vote(acme.member.id, "member")).toBe("pending");
    expect(vote(reviewer.id, "admin")).toBe("approved");
    const approvedDeliveries = await Promise.all(hosts.map(host => follow(host, "execute")));
    expect(approvedDeliveries.some(d => d.structuredContent?.name === freshAction.arguments.name)).toBe(true);
    expect(await granted()).toBe(1);
    expect(await folders()).toBe(3);
    expect(stack.approvals.reports).toHaveLength(2);
    expect(stack.approvals.reports.at(-1)).toMatchObject({ handle, outcome: { outcome: "executed" } });
    expect((await follow(replica, "status")).structuredContent?.status).toBe("executed");
    // Round-trip a guarded change through the OAuth SDK and both Workers.
    // Rotation preserves the original host while a bare execution cannot
    // take over the operation even on the very same OAuth session.
    const session = await changeSession(stack, acme.owner.browser, "acme");
    const signal = AbortSignal.timeout(20_000);
    const lockedAction = { ...heldAction, idempotencyKey: "workerd-intent-6", arguments: { name: "Bound approval" } };
    const locked = await session.reviewChange({ change: lockedAction, signal, requireApprovalCheck: true });
    expect(locked.check.requiresApprovalCheck).toBe(true);
    const guarded = await session.submitChange({ review: locked, signal });
    if (guarded.status !== "pending_approval" || !guarded.requiresApprovalCheck) throw Error("No guarded approval");
    handle = guarded.approval.id;
    expect(vote(acme.member.id, "member")).toBe("pending");
    expect(await session.inspectApproval({ pending: guarded, signal })).toMatchObject({
      status: "pending", canResume: false, approvals: { given: 1 },
    });
    expect(vote(reviewer.id, "admin")).toBe("approved");
    expect((await session.request({ method: "tools/call", id: ++seq, signal, params: {
      name: "admetos_approval", arguments: { mode: "execute", id: handle },
    } })).result?.isError).toBe(true);
    const inspection = await session.inspectApproval({ pending: guarded, signal });
    expect(inspection).toMatchObject({ status: "approved", canResume: true, approvals: { given: 2 } });
    expect(await granted()).toBe(1);
    expect(await folders()).toBe(3);
    expect((await session.refresh(signal)).refreshable).toBe(true);
    const guardedAttempts = await Promise.allSettled([1, 2].map(() => session.resumeChange({ inspection, signal })));
    expect(guardedAttempts).toMatchObject([
      { status: "fulfilled", value: { status: "returned", result: { structuredContent: { name: lockedAction.arguments.name } } } },
      { status: "rejected" },
    ]);
    expect(await granted()).toBe(2);
    expect(await folders()).toBe(4);
    expect(stack.approvals.reports).toHaveLength(3);
    expect(stack.approvals.reports.at(-1)).toMatchObject({ handle, outcome: { outcome: "executed" } });
    expect(await session.inspectApproval({ pending: guarded, signal })).toEqual({
      status: "executed", canResume: false, tool: lockedAction.name, id: handle, expiresAt: guarded.approval.expiresAt,
    });
    await session.disconnect(signal);
    await expect(session.inspectApproval({ pending: guarded, signal })).rejects.toThrow();
    await changeRequirement(false, true);
    expect(await list()).toContain(action.name);
    // One team among the full membership set limits a real change.
    // The form, save, exchange and dispatch run in the compiled Workers.
    {
      const target = "team:" + teams[0];
      const page = await stack.send("accounts", ISSUER + "/mcp-inputs?" +
        new URLSearchParams({ org: "acme", target, app: "candor" }),
      { headers: { cookie: acme.owner.browser.cookieHeader() } });
      const html = await page.text();
      expect(page.status).toBe(200);
      const binding = /name="binding" value="([^"]+)"/.exec(html)?.[1];
      if (!binding) throw Error("Missing Candor input options");
      const proposed = await stack.submit(acme.owner.browser, "/mcp-inputs", new URLSearchParams({
        org: "acme", target, app: "candor", binding, step: "review", action: "set", revision: "0",
        tool: "evidence_restrict_tier", fact: "tier", allow: "approval", page: "1",
      }));
      const form = new URLSearchParams([...proposed.matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)]
        .map(m => [m[1]!, m[2]!]));
      expect(await stack.submit(acme.owner.browser, "/mcp-inputs", form)).toContain("Input limits saved");
      const store = await stack.db("candor");
      const id = candorId("evidence"), evidence = candorUrn("evidence", id);
      const when = new Date(Date.now() - 1000).toISOString();
      await store.prepare("insert into evidence(org_id,id,drive_urn,title,tier,created_at,updated_at) values (?,?,?,?,'nda',?,?)")
        .bind(acme.id, id, "urn:admetos:drive:file:fil_" + "0".repeat(26), "Example", when, when).run();
      const tier = () => store.prepare("select tier from evidence where id=?").bind(id).first("tier");
      const name = "candor_evidence_restrict_tier";
      const change = { name, idempotencyKey: "worker-tier-1", arguments: { evidence, tier: "approval" } };
      const decisions = stack.policy.requests.length;
      expect((await call(name, change.arguments, "worker-tier-direct")).isError).toBe(true);
      const denied = await primary.reviewChange({ ...auth(), change: { ...change, arguments: { evidence, tier: "nda" } } });
      expect(denied.check.restrictedInputs).toEqual([{ argument: "tier", type: "enum" }]);
      await primary.submitChange({ ...auth(), review: denied });
      expect(stack.policy.requests).toHaveLength(decisions);
      expect(await tier()).toBe("nda");
      const review = await replica.reviewChange({ ...auth(), change });
      const sent = await replica.submitChange({ ...auth(), review });
      expect(sent, JSON.stringify(sent)).toMatchObject({ status: "returned", result: { structuredContent: { tier: "approval" } } });
      expect(await tier()).toBe("approval");
      expect(stack.policy.requests).toHaveLength(decisions + 1);
    }
    const saved = await stack.submit(acme.owner.browser, "/mcp-permissions",
      new URLSearchParams({ org: "acme", target: "me", revision: "0", preset: "off" }));
    const digest = /name="digest" value="(sha256:[a-f0-9]{64})"/.exec(saved)?.[1];
    expect(digest).toBeDefined();
    const receipt = await stack.submit(acme.owner.browser, "/mcp-permissions/receipt",
      new URLSearchParams({ org: "acme", target: "me", revision: "1", digest: digest! }));
    expect(JSON.parse(receipt)).toMatchObject({ target: ["person", acme.owner.id], boundary: { mode: "off" } });
    expect("sha256:" + createHash("sha256").update(receipt).digest("hex")).toBe(digest);
    const auditDigest = () => accounts.prepare(`select json_extract(detail,'$.receipt') as receipt from auditLog
      where organizationId=? and action='mcp_permissions.changed' and target='person' order by seq desc limit 1`)
      .bind(acme.id).first<string>("receipt");
    const earlier = await auditDigest();
    expect(earlier).toBe(digest);
    expect(await list()).toHaveLength(MCP_CORE_TOOL_NAMES.length);
    await stack.submit(acme.owner.browser, "/mcp-permissions",
      new URLSearchParams({ org: "acme", target: "me", revision: "1", preset: "inherit" }));
    const later = await auditDigest();
    const after = await stack.submit(acme.owner.browser, "/mcp-permissions/receipt",
      new URLSearchParams({ org: "acme", target: "me", revision: "2", digest: later! }));
    expect(await compareMcpReceipts(
      { bytes: new TextEncoder().encode(receipt), expected: earlier! },
      { bytes: new TextEncoder().encode(after), expected: later! },
    )).toMatchObject({ ok: true, kind: "person", relation: "broader", skippedRevisions: 0 });
    expect(await list()).toContain("drive_list_files");
    await stack.submit(acme.owner.browser, "/mcp-permissions",
      new URLSearchParams({ org: "acme", target: "team:" + teams.at(-1), revision: "0", preset: "off" }));
    expect(await list()).toHaveLength(MCP_CORE_TOOL_NAMES.length);
    expect(await list(oauth)).toHaveLength(MCP_CORE_TOOL_NAMES.length);
    expect(await useSelection()).toMatchObject({ status: "refused", reason: "confirmation", complete: false });
    expect(await readTogether()).toMatchObject({ status: "refused", reason: "confirmation", complete: false });
    expect((await oauthRead()).isError).toBe(true);
    expect((await find()).hits).toEqual([]);
    expect((await readGroup()).outcomes.map(o => o.state)).toEqual(["tool_error", "tool_error"]);
    await expect(replica.inspectOperation({
      name: "drive_create_folder", idempotencyKey: "workerd-intent-1", token: key, signal: AbortSignal.timeout(15_000),
    })).rejects.toThrow(/unavailable/);
    expect((await call("drive_list_files")).isError).toBe(true);
    expect(await list(machine)).toContain("messaging_peek");
    const meters = await stack.db("mcp");
    const audit = await meters.prepare("select * from gateway_decisions where org_id = ? and decision = 'unavailable'")
      .bind(acme.id).all();
    expect(audit.results).toMatchObject([{ app: "drive", tool: "create_folder", principal_kind: "person" }]);
    expect(JSON.stringify(audit.results)).not.toMatch(/Unavailable|workerd-intent-|Local fixture|Reviewed folder|amk_/);
    expect(stack.unexpected).toEqual([]);
    // A dedicated synthetic bucket, shared between both actual bindings.
    const quota = await Promise.all([false, true].map(async second =>
      durableObjectLimiter(await stack.quota(second), { weighted: true, timeoutMs: 5000 })));
    const scope = "org:quota-fixture";
    const caps = [7, 11].map((max, index) => ({ key: "quota-" + index, max, windowSeconds: 3600 }));
    const rush = await Promise.all(Array.from({ length: 40 }, (_, i) => quota[i % 2]!.takeUnits!(scope, caps, 3)));
    expect(rush.filter(x => x.ok)).toHaveLength(2);
    expect((await quota[0]!.take(scope, caps)).ok).toBe(true);
    expect(await quota[1]!.take(scope, caps)).toMatchObject({ ok: false, key: caps[0]!.key });
    const peer = [{ ...caps[0]!, key: "quota-peer" }, caps[1]!];
    expect((await quota[1]!.takeUnits!(scope, peer, 4)).ok).toBe(true);
    expect(await quota[0]!.take(scope, peer)).toMatchObject({ ok: false, key: caps[1]!.key });
    const report = await stack.health();
    expect(report.events["mcp.policy_unavailable"]).toBeGreaterThanOrEqual(1);
    expect(report.operations[0]).toMatchObject({ operation: "all", principals: {
      person: expect.any(Number), agent: expect.any(Number),
    } });
    expect(report.operations.find(o => o.operation === "admetos_read")).toMatchObject({ requests: 6, toolErrors: 4 });
    // Eight personal requests and six agent calls. Three agent groups
    // succeeded. The other three hit the workspace rule, named rule or revocation.
    expect(report.operations.find(o => o.operation === "admetos_read_group")).toMatchObject({
      requests: 14, toolErrors: 7, principals: { person: 8, agent: 6 },
    });
    expect(report.operations[0]!.toolErrors).toBeGreaterThan(0);
    expect(report.operations[0]!.clientErrors).toBeGreaterThan(0);
    // A lifetime limit belongs to a key, even when two isolates each
    // admit a complete group. This member has no blocked team.
    const spent = () => db.prepare("select count(*) n from admetos_mcp_read_redemptions").first("n");
    expect(await spent()).toBe(0);
    const capped = await stack.fixedRead(acme.member.browser, "acme", [
      "admetos.read-list/v1 person", "drive_list_files drive:read", "drive_search_files drive:read", "",
    ].join("\n"), 3);
    const provision = () => ({ token: capped, signal: AbortSignal.timeout(15_000) });
    const reads = [{ name: "drive_list_files" }, { name: "drive_search_files", arguments: { query: "fixture" } }];
    const ready = await replica.prepareReads({ ...provision(), names: reads.map(r => r.name) });
    expect(ready.complete).toBe(true);
    expect(await primary.checkReadBudget({ ...provision(), names: reads.map(r => r.name) })).toMatchObject({
      fits: true, budget: { mode: "shared", available: 2 }, prepared: ready,
    });
    const deliveries = await Promise.all([primary, replica].map(api => api.readGroup({ ...provision(), prepared: ready, reads })));
    const states = deliveries.flatMap(r => r.status === "returned" ? r.outcomes.map(o => o.state) : []);
    expect(states).toHaveLength(4);
    expect(states.filter(s => s === "success")).toHaveLength(3);
    expect(deliveries.filter(r => r.complete)).toHaveLength(1);
    const usage = await accounts.prepare("select readGrantsUsed from mcpAccessKey where readGrantLimit=3").first("readGrantsUsed");
    expect(usage).toBe(3);
    expect(await spent()).toBe(3);
    const numbers = await accounts.prepare(`select action,json_extract(detail,'$.readGrantNumber') n from auditLog
      where json_extract(detail,'$.readGrantRef')=(select readGrantRef from mcpAccessKey where readGrantLimit=3)
      order by seq`).all();
    expect(numbers.results).toEqual([
      { action: "mcp_key.created", n: null }, ...[1, 2, 3].map(n => ({ action: "token.exchanged", n })),
    ]);
    expect((await primary.request({ ...provision(), method: "tools/list", id: 1 })).status).toBe(401);
    // Both files are accessible to this same member. Only a matching
    // exact-argument key can release the requested metadata and bytes.
    const author = await stack.issue(acme.member.browser, "acme", ["drive:read", "drive:write"]);
    const makeFile = async (n: number) => {
      const result = await rpc("tools/call", { name: "admetos_call", arguments: {
        name: "drive_create_file", idempotencyKey: "fixture-exact-" + n, arguments: {
          name: "Example " + n + ".txt", text: "Example " + n + " private content", mediaType: "text/plain",
        },
      } }, "", author);
      expect(result.structuredContent?.urn, JSON.stringify(result.content)).toMatch(/^urn:admetos:drive:file:/);
      return String(result.structuredContent!.urn);
    };
    const file = await makeFile(1);
    const other = await makeFile(2);
    expect(other).not.toBe(file);
    const retrieve = (token: string, args: unknown) => rpc("tools/call", {
      name: "admetos_read", arguments: { name: "drive_read_file", arguments: args },
    }, "", token);
    for (const urn of [file, other]) {
      const open = await retrieve(author, { file: urn });
      expect(open.structuredContent?.content, JSON.stringify(open.content)).toContain("private content");
    }
    const exactKey = await stack.fixedRead(acme.member.browser, "acme", [
      "admetos.read-list/v1 person", "drive_get_file drive:read", "drive_read_file drive:read", "",
    ].join("\n"), 4, JSON.stringify({ drive_read_file: { maxBytes: 9, file }, drive_get_file: { file } }));
    const exactUsage = () => accounts.prepare("select readGrantsUsed from mcpAccessKey where readGrantLimit=4").first("readGrantsUsed");
    const exactCred = () => ({ token: exactKey, signal: AbortSignal.timeout(15_000) });
    const selected = [{ name: "drive_get_file", arguments: { file } }, { name: "drive_read_file", arguments: { file, maxBytes: 9 } }];
    const prepared = await replica.prepareReads({ ...exactCred(), names: selected.map(r => r.name) });
    expect(prepared.complete).toBe(true);
    const baseline = stack.policy.requests.length;
    for (const changed of [{ file: other, maxBytes: 9 }, { file, maxBytes: 10 }, { file }]) {
      const failed = await retrieve(exactKey, changed);
      expect(failed.isError).toBe(true);
      expect(JSON.stringify(failed)).not.toContain(file);
    }
    const directDenied = await replica.request({ ...exactCred(), id: 300, method: "tools/call",
      params: { name: "drive_get_file", arguments: { file: other } } });
    expect(directDenied.error?.code).toBe(-32602);
    const refused = await primary.readGroup({ ...exactCred(), prepared, reads: [
      selected[0]!, { ...selected[1]!, arguments: { file: other, maxBytes: 9 } },
    ] });
    expect(refused).toMatchObject({ status: "refused", reason: "confirmation" });
    expect(stack.policy.requests.length).toBe(baseline);
    expect(await exactUsage()).toBe(0);
    const pair = await primary.readGroup({ ...exactCred(), prepared, reads: selected });
    expect(pair.complete).toBe(true);
    if (pair.status !== "returned") throw Error("Expected the approved group");
    expect(pair.outcomes[0]).toMatchObject({ state: "success", structuredContent: { urn: file } });
    expect(pair.outcomes[1]).toMatchObject({ state: "success", structuredContent: { content: "Example 1", truncated: true } });
    expect((await retrieve(exactKey, { file, maxBytes: 9 })).structuredContent?.content).toBe("Example 1");
    const directAllowed = await replica.request({ ...exactCred(), id: 301, method: "tools/call",
      params: { name: "drive_get_file", arguments: { file } } });
    expect(directAllowed.result?.structuredContent).toMatchObject({ urn: file });
    expect(await exactUsage()).toBe(4);
    expect(await spent()).toBe(7);
    const redemptions = await verifyMcpReadRedemptions({ open: () => d1McpReadRedemptions(db) });
    expect(redemptions).toMatchObject({ ok: true, contenders: 32, unique: 34, repeats: 65 });
    expect(await spent()).toBe(41);
    // Each isolate attempts the same two once-per-tool agent reads. The
    // Accounts mask and the two distinct product tickets must agree.
    const spendAuth = () => ({ token: onePass.access_token, signal: AbortSignal.timeout(15_000) });
    const checked = await primary.prepareReads({ ...spendAuth(), names: agentPair.map(r => r.name) });
    expect(checked.complete).toBe(true);
    const agentBudget = () => replica.checkReadBudget({ ...spendAuth(), names: agentPair.map(r => r.name) });
    expect(await agentBudget()).toMatchObject({ fits: true, budget: { mode: "per_tool", spent: [] }, prepared: checked });
    const runOnce = (api: typeof primary) => api.readGroup({ ...spendAuth(), prepared: checked, reads: agentPair });
    const races = await Promise.all([runOnce(primary), runOnce(replica)]);
    const agentDeliveries = races.flatMap(r => r.status === "returned" ? r.outcomes.filter(o => o.state === "success").map(o => o.name) : []);
    expect(agentDeliveries.sort()).toEqual(agentPair.map(r => r.name));
    expect(await agentBudget()).toMatchObject({
      fits: false, complete: true, budget: { mode: "per_tool", spent: agentPair.map(r => r.name) },
    });
    const lateRead = await runOnce(primary);
    expect(lateRead.status === "returned" && lateRead.outcomes.every(o => o.state !== "success")).toBe(true);
    expect((await accounts.prepare("select spent from mcpAgentReadUse").all()).results).toEqual([{ spent: 3 }]);
    expect(await spent()).toBe(43);
    const issuedRows = await accounts.prepare(`select json_extract(detail,'$.agentReadNumber') as n from auditLog
      where action='token.exchanged' and json_type(detail,'$.agentReadRef')='text' order by n`).all();
    expect(issuedRows.results).toEqual([{ n: 1 }, { n: 2 }]);
    expect((await primary.request({ ...exactCred(), method: "tools/list", id: 302 })).status).toBe(401);
    // Apply both personal rules with a proof requirement on the live D1
    // migration. Existing general keys stop working on the next exchange.
    const currentPolicy = await accounts.prepare("select revision from mcpBoundary where organizationId=? and kind='workspace'")
      .bind(acme.id).first("revision");
    const controls = new URLSearchParams({
      org: "acme", list: "connected", action: "settings", revision: String(currentPolicy), intent: "preview",
      oauth: "all", dpop: "on", keys: "once", agents: "on", agentPolicy: "1", specialists: "on", ticketPolicy: "1", oauthTickets: "on",
    });
    const personalReview = await stack.submit(acme.owner.browser, "/mcp-clients", controls);
    expect(personalReview).toContain("Unexpired, unrevoked keys");
    expect(personalReview).toContain("Consents for public MCP registrations");
    controls.set("confirmation", /name="confirmation" value="(v3\.[0-9]+\.[^"]+)"/.exec(personalReview)![1]!);
    controls.set("intent", "save");
    expect(await stack.submit(acme.owner.browser, "/mcp-clients", controls)).toContain("Workspace client rules saved.");
    expect((await retrieve(author, { file })).isError).toBe(true);
    expect(await accounts.prepare("select ticketRevision from mcpBoundary where organizationId=? and kind='workspace'")
      .bind(acme.id).first("ticketRevision")).toBe(Number(currentPolicy) + 1);
    // A single-use key has two separate tickets. Race the first one
    // through both replicas, then include it alongside the second.
    const allocated = await stack.fixedRead(acme.member.browser, "acme", [
      "admetos.read-list/v1 person", "drive_get_file drive:read", "drive_read_file drive:read", "",
    ].join("\n"), undefined, JSON.stringify({ drive_read_file: { maxBytes: 9, file }, drive_get_file: { file } }), true);
    const personal = () => ({ token: allocated, signal: AbortSignal.timeout(15_000) });
    const allowed = await primary.prepareReads({ ...personal(), names: selected.map(r => r.name) });
    expect(allowed.complete).toBe(true);
    const row = () => accounts.prepare(`select readGrantsUsed as n, readGrantMask as mask
      from mcpAccessKey where readGrantMask is not null`).all();
    expect((await row()).results).toEqual([{ n: 0, mask: 0 }]);
    const claims = await Promise.all([primary, replica].map((api, i) => api.request({
      ...personal(), id: 900 + i, method: "tools/call", params: selected[0]!,
    })));
    expect(claims.filter(r => (r.result?.structuredContent as Record<string, unknown> | undefined)?.urn === file)).toHaveLength(1);
    const perKey = await replica.checkReadBudget({ ...personal(), names: selected.map(r => r.name) });
    expect(perKey).toMatchObject({ fits: false, complete: true, budget: { mode: "per_tool", spent: ["drive_get_file"] } });
    expect(perKey.prepared).toBeUndefined();
    expect(JSON.stringify(perKey)).not.toContain(file);
    expect((await row()).results).toEqual([{ n: 1, mask: 1 }]);
    const remaining = await replica.readGroup({ ...personal(), prepared: allowed, reads: selected });
    expect(remaining).toMatchObject({ status: "returned", complete: false, outcomes: [
      { name: "drive_get_file", state: "unconfirmed" },
      { name: "drive_read_file", state: "success", structuredContent: { content: "Example 1", truncated: true } },
    ] });
    expect((await row()).results).toEqual([{ n: 2, mask: 3 }]);
    expect(await spent()).toBe(45);
    expect((await primary.request({ ...personal(), method: "tools/list", id: 903 })).status).toBe(401);
    const savedInputs = await accounts.prepare("select boundary from mcpBoundary where json_type(boundary,'$.fixedReadInputs')='object'").all();
    expect(savedInputs.results).toHaveLength(2);
    expect(JSON.stringify(savedInputs.results)).not.toContain(file);
    // A task belongs to the user's consent even after rotation and while
    // two independently compiled gateways share the same proof key.
    const task = await oauthHost(stack, acme.member.browser, "acme", proofs, [
      "admetos.read-list/v1 person", "drive_get_file drive:read", "drive_read_file drive:read", "",
    ].join("\n"), JSON.stringify({ drive_read_file: { maxBytes: 9, file }, drive_get_file: { file } }));
    const taskPeer = createGatewayClient({
      url: address, client: { name: "task-host", version: "1" }, proofs,
      fetch: (url, init) => stack.send("mcp", String(url), init),
    });
    const asClient = (token = task.current) => ({ token, signal: AbortSignal.timeout(15_000) });
    const reserved = async () => (await accounts.prepare("select slot from mcpOAuthTicketUse order by slot").all()).results;
    const reviewedTask = await taskPeer.prepareReads({ ...asClient(), names: selected.map(r => r.name) });
    expect(reviewedTask.complete).toBe(true);
    const taskBudget = () => signed.checkReadBudget({ ...asClient(task.original), names: selected.map(r => r.name) });
    expect(await taskBudget()).toMatchObject({ fits: true, budget: { mode: "per_tool", spent: [] }, prepared: reviewedTask });
    const wrongFile = await taskPeer.request({ ...asClient(), id: 904, method: "tools/call",
      params: { name: "drive_get_file", arguments: { file: other } } });
    expect(wrongFile.result?.isError).toBe(true);
    expect(await reserved()).toEqual([]);
    expect(task.original).toBeTruthy();
    const contenders = await Promise.all([taskPeer, signed].map((api, i) => api.request({
      ...asClient(i ? task.original : task.current), id: 905 + i, method: "tools/call", params: selected[0]!,
    })));
    expect(contenders.filter(r => (r.result?.structuredContent as Record<string, unknown> | undefined)?.urn === file)).toHaveLength(1);
    expect(await reserved()).toEqual([{ slot: 0 }]);
    expect(await taskBudget()).toMatchObject({ fits: false, complete: true, budget: perKey.budget });
    const repeatTask = () => signed.readGroup({ ...asClient(), prepared: reviewedTask, reads: selected });
    expect(await repeatTask()).toMatchObject({ status: "returned", complete: false, outcomes: [
      { name: "drive_get_file", state: "unconfirmed" },
      { name: "drive_read_file", state: "success", structuredContent: { content: "Example 1", truncated: true } },
    ] });
    expect(await reserved()).toEqual([{ slot: 0 }, { slot: 1 }]);
    expect(await taskBudget()).toMatchObject({ fits: false, budget: { mode: "per_tool", spent: selected.map(r => r.name) } });
    expect((await repeatTask()).complete).toBe(false);
    expect(await spent()).toBe(47);
    const commitments = await accounts.prepare("select tickets from mcpReadApproval where tickets is not null").all();
    expect(commitments.results).toHaveLength(1);
    expect(JSON.stringify(commitments.results)).not.toContain(file);
    const taskConsentId = await accounts.prepare("select consentId from mcpReadApproval where tickets is not null").first("consentId");
    const disconnectPath = "/mcp-permissions/disconnect";
    const end = new URLSearchParams({ org: "acme", target: "client:" + taskConsentId, intent: "review" });
    const reviewEnd = await stack.submit(acme.member.browser, disconnectPath, end);
    expect(reviewEnd).toContain("Save any receipt you need");
    expect(reviewEnd).not.toContain(file);
    end.set("intent", "disconnect");
    end.set("confirm", "yes");
    end.set("proof", /name="proof" value="(d1\.[0-9]+\.[^"]+)"/.exec(reviewEnd)![1]!);
    expect(await stack.submit(acme.member.browser, disconnectPath, end)).toContain("Client disconnected");
    expect(await reserved()).toEqual([]);
    expect(await accounts.prepare("select count(*) as n from mcpReadApproval").first("n")).toBe(1);
    expect(await accounts.prepare("select count(*) as n from auditLog where action='mcp_consent.disconnected'").first("n")).toBe(1);
    // The short-lived signed JWT can still load the static control
    // schema. A workspace lookup must recheck the now-deleted consent.
    await expect(taskBudget()).rejects.toThrow(/401/);
    const afterDisconnect = await taskPeer.request({ ...asClient(), id: 910, method: "tools/list" });
    expect(afterDisconnect.status).toBe(200);
    expect(JSON.stringify(afterDisconnect.result)).not.toContain(file);
    expect((await taskPeer.request({ ...asClient(), id: 911, method: "tools/call",
      params: { name: "admetos_search", arguments: {} } })).status).toBe(401);
    expect((await signed.request({ ...asClient(task.original), id: 912, method: "tools/call", params: selected[0]! })).status).toBe(401);
    expect(await spent()).toBe(47);
    const policyTraces = stack.policy.requests.map(r => r.context.traceId);
    expect(policyTraces.length).toBeGreaterThan(1);
    expect(new Set(policyTraces).size).toBe(policyTraces.length);
    expect(stack.unexpected).toEqual([]);
    const commandCheck = await verifyMcpCommands({ open: () => d1McpCommands(db) });
    expect(commandCheck).toMatchObject({ ok: true, completed: 1, unresolved: 2, observations: 11, contenders: 8 });
    console.log("MCP_D1", JSON.stringify(commandCheck));
    const order = await verifyMcpCommandOrder({ open: () => d1McpCommands(db) });
    expect(order.ok).toBe(true);
    console.log("MCP_D1_ORDER", JSON.stringify(order));
    console.log("MCP_WORKERS", JSON.stringify({ products: products.length, teams: teams.length, oauthTools: narrow.length, boundRead: true, boundedChange: true, oauthSelectedReads: chosen.length, budgetChecks: 8, fixedReadGrants: usage, sharedQuota: rush.length, oneProof: true, personTools: names.length, agentTools: delegated.length, agentPolicies: policyRevision, oncePerTool: agentDeliveries.length, keySlots: 2, oauthTickets: 2, personalTicketRules: 2, taskDisconnected: true, contenders: burst.length, reviewedAttempts: reviews.length, approvedAttempts: approvedDeliveries.length, guardedAttempts: guardedAttempts.length, executedReports: stack.approvals.reports.filter(r => r.outcome.outcome === "executed").length, reviewedReceipts: changeResults.filter(d => d.status === "returned").length, decisions: stack.policy.requests.length }));
  } finally {
    await stack.dispose();
    env.sqlite.close();
  }
}, 240_000);
