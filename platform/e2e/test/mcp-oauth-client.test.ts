import workflows from "../../integrations/mcp/workflows.lock.json";
import { Client as Modern, StreamableHTTPClientTransport as Http } from "@modelcontextprotocol/client";
import { StdioClientTransport as Process } from "@modelcontextprotocol/client/stdio";
import { StdioClientTransport as LegacyProcess } from "@modelcontextprotocol/sdk/client/stdio.js";
import { execFile, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { promisify } from "node:util";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { selectPreparedReads } from "@admetos/sdk/mcp-client";
import { Client as Legacy } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport as LegacyHttp } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createLocalJWKSet, decodeJwt, type JSONWebKeySet } from "jose";
import { describe, expect, it, vi } from "vitest";
import { MCP_CORE_TOOL_NAMES, MCP_ORIGIN, McpReadBudgetCheck } from "@admetos/contracts";
import { connectGatewayOAuth, type GatewayOAuthOptions } from "@admetos/sdk/mcp-oauth";
import { ISSUER, consent, follow, manifest, org, queryOf, register, setup } from "@admetos/accounts/test/helpers.js";
import { gatewayRequest } from "@admetos/accounts/src/mcp-gateway-binding.js";
import { httpAccounts } from "@admetos/mcp/src/accounts.js";
import { createGateway, gatewayTokenVerifier } from "@admetos/mcp/src/gateway.js";
import { productRoutes } from "@admetos/mcp/src/routes.js";
import { memoryOperations } from "@admetos/mcp/src/operations.js";
import { memoryPolicy } from "@admetos/mcp/src/policy.js";
import { installFirstPartyApp } from "@admetos/accounts/src/clients.js";
import { http as drive, world as driveDb } from "../../apps/drive/test/harness.js";
import driveManifest from "../../apps/drive/admetos.app.json";
import definitions from "../../apps/mcp/definitions.json";
import { approveReadFields } from "../workerd/oauth.js";

const redirectUri = "http://127.0.0.1:61231/oauth/callback";
const url = MCP_ORIGIN + "/acme";
const signal = () => AbortSignal.timeout(15_000);

async function world(installDrive = false, grouped = false, guarded = false) {
  const env = await setup({ publicRecheck: "compare" });
  const { owner } = await org(env, "acme");
  const service = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const jwks = createLocalJWKSet(await env.auth.api.getJwks() as unknown as JSONWebKeySet);
  const calls: string[] = [];
  async function product() {
    await register(env, driveManifest);
    await installFirstPartyApp(env.auth, env.config, { org: "acme", appId: "drive" }, { headers: env.operator });
    const target = (await drive(driveDb(), { issuer: ISSUER, jwks })).app;
    return productRoutes(JSON.stringify([{ app: "drive", url: driveManifest.mcp.url, binding: "MCP_PRODUCT_DRIVE" }]), {
      MCP_PRODUCT_DRIVE: {
        async fetch(req: Request) {
          calls.push(req.headers.get("mcp-method")!);
          return target.request(req);
        },
      },
    }, definitions);
  }
  const routes = installDrive ? await product() : undefined;
  const store = new Set<string>();
  const gateway = createGateway({
    ticketTools: guarded ? "guarded" : "standard",
    origin: MCP_ORIGIN, issuer: ISSUER, enterprise: true, verify: gatewayTokenVerifier({ issuer: ISSUER, jwks }),
    ...(routes ? { routes, policy: memoryPolicy(), operations: memoryOperations() } : {}),
    proofs: { reserve({ key }) { if (store.has(key)) return false; store.add(key); return true; } },
    accounts: httpAccounts({
      issuer: ISSUER, clientId: service.clientId, clientSecret: service.clientSecret!,
      privateSubjects: true, requireAccessVersion: true, checkListing: routes?.checkListing,
      groupService: grouped ? routes?.readService : undefined,
      fetch: async (input, init) => {
        const req = new Request(input, init);
        return gatewayRequest(req, ISSUER, () => Promise.resolve(env.app.request(req)));
      },
    }),
    resolve: async () => [], log: () => {},
    fetch: async () => { throw new Error("Unexpected outbound request"); },
  });
  const paths: string[] = [];
  const rejected = new Set<string>();
  const network: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    const address = new URL(req.url);
    paths.push(address.pathname);
    if (req.redirect !== "manual" || req.credentials !== "omit" || req.headers.has("cookie")) {
      rejected.add(address.pathname);
      throw new Error("Unsafe transport");
    }
    if (address.origin === MCP_ORIGIN) return gateway.fetch(req);
    if (address.origin === ISSUER) return env.app.request(req);
    throw new Error("Unexpected destination");
  };
  const approve: GatewayOAuthOptions["authorize"] = async ({ url: auth }) => {
    const page = await follow(owner.browser, auth);
    expect(new URL(page.url).pathname).toBe("/consent");
    return consent(owner.browser, page.url);
  };
  const options: GatewayOAuthOptions = {
    issuer: ISSUER, gatewayBase: MCP_ORIGIN, workspace: "acme", redirectUri,
    client: { name: "Local reader", version: "1" }, signal: signal(),
    scopes: ["drive:read", "offline_access"], authorize: approve, fetch: network,
  };
  const readConsent = (list: string, inputs?: string): GatewayOAuthOptions["authorize"] => async ({ url }) => {
    const page = await follow(owner.browser, url);
    const stamp = /name="mcp_review" value="([^"]+)"/.exec(await page.res.text())![1]!;
    const fields = new URLSearchParams({ oauth_query: queryOf(page.url), mcp_review: stamp });
    const post = (body: URLSearchParams) => owner.browser.fetch("/consent/reads", {
      method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    if (new URL(url).searchParams.get("scope")?.split(" ").includes("offline_access")) fields.set("stay", "yes");
    await approveReadFields(fields, list, post, inputs);
    const response = await post(fields);
    expect(response.status).toBe(303);
    return response.headers.get("location")!;
  };
  const login = (overrides?: Partial<GatewayOAuthOptions>) => connectGatewayOAuth({ ...options, ...overrides });
  return { env, owner, network, approve, login, paths, store, rejected, calls, readConsent };
}

describe("a proof-bound Admetos OAuth client", () => {
  it("requires a signed ticket lineage before returning a session and closes broader refresh grants", async () => {
    const w = await world(true, true);
    const list = "admetos.read-list/v1 person\ndrive_list_files drive:read\n";
    const inputs = JSON.stringify({ drive_list_files: {} });
    const paths = () => w.paths.filter(path => path === "/acme").length;
    try {
      const results = [];
      for (const invalid of [false, null, "true", 1]) {
        await expect(w.login({ requireTickets: invalid as unknown as true })).rejects.toMatchObject({ stage: "configuration" });
      }
      expect(w.paths).toHaveLength(0);
      for (const refresh of [false, true]) {
        for (const kind of ["ordinary", "firstReads", "tickets"] as const) {
          const at = paths(), start = w.paths.length;
          const login = w.login({
            signal: signal(), scopes: refresh ? ["drive:read", "offline_access"] : ["drive:read"],
            requireTickets: true,
            authorize: kind === "ordinary" ? w.approve : w.readConsent(list, kind === "tickets" ? inputs : undefined),
          });
          if (kind === "tickets") {
            const session = await login;
            expect(paths()).toBe(at);
            expect(session.info().refreshable).toBe(refresh);
            if (refresh) await session.refresh(signal());
            const check = await session.checkReadBudget({ signal: signal(), names: ["drive_list_files"] });
            expect(check).toMatchObject({ complete: true, fits: true });
            await session.disconnect(signal());
          } else await expect(login).rejects.toMatchObject({ stage: "tickets" });
          const revoked = w.paths.slice(start).filter(path => path === "/oauth2/revoke").length;
          expect(revoked).toBe(Number(refresh));
          const forwarded = paths() - at;
          expect(forwarded).toBe(Number(kind === "tickets"));
          results.push({ kind, refresh, revoked, forwarded });
        }
      }
      expect(w.calls.filter(method => method === "tools/call")).toHaveLength(0);
      expect(w.env.sqlite.prepare("select id from oauthRefreshToken where revoked is null").all()).toEqual([]);
      if (process.env.MCP_EVIDENCE) console.log("MCP_TICKET_OAUTH_GRANTS " + JSON.stringify({ results }));
    } finally { w.env.sqlite.close(); }
  }, 30_000);

  it("reports a failed refresh revocation after an incompatible approved consent", async () => {
    const w = await world();
    try {
      let revoked = 0;
      await expect(w.login({
        requireTickets: true,
        fetch: async (input, init) => {
          if (new URL(new Request(input, init).url).pathname === "/oauth2/revoke") {
            revoked++;
            return new Response(null, { status: 503 });
          }
          return w.network(input, init);
        },
      })).rejects.toMatchObject({ stage: "revocation" });
      expect(revoked).toBe(1);
      expect(w.paths.includes("/acme")).toBe(false);
    } finally { w.env.sqlite.close(); }
  });

  it("accepts a limited lineage, preserves read guards on refresh and never assumes a wider scope grant", async ({ onTestFinished }) => {
    const w = await world(true);
    onTestFinished(() => { w.env.sqlite.close(); });
    const name = "drive_list_files";
    const session = await w.login({
      scopes: ["drive:read", "drive:write", "events:read", "offline_access"],
      authorize: w.readConsent("admetos.read-list/v1 person\ndrive_list_files drive:read\n"),
    });
    expect(session.info().scopes).toEqual(["openid", "offline_access", "drive:read"]);
    const prepared = await session.prepareReads({ signal: signal(), names: [name] });
    expect(prepared.complete).toBe(true);
    await session.refresh(signal());
    const check = await session.checkReads({ signal: signal(), names: [name, "drive_search_files"] });
    expect(check.reads.map(x => x.state)).toEqual(["listed", "unavailable"]);
    const reply = await session.readPrepared({ signal: signal(), prepared, reads: [{ name }] });
    expect(reply.complete).toBe(true);
    expect(w.calls.filter(x => x === "tools/call")).toHaveLength(1);
    expect(w.rejected.size).toBe(0);
    await session.disconnect(signal());
  }, 30_000);

  it("requires current tickets on a reviewed OAuth plan across refresh, with no unmetered fallback", async () => {
    const w = await world(true, true);
    try {
      const list = "admetos.read-list/v1 person\ndrive_list_files drive:read\ndrive_search_files drive:read\n";
      const args = { query: "approved" };
      const reads = [{ name: "drive_list_files" }, { name: "drive_search_files", arguments: args }];
      const inputs = JSON.stringify({ drive_list_files: {}, drive_search_files: args });
      const session = await w.login({ authorize: w.readConsent(list, inputs) });
      const sibling = await w.login({ clientId: session.clientId });
      const open = await w.login();
      expect(open.clientId).not.toBe(session.clientId);
      const inspect = () => ({ signal: signal(), list, principal: "person" as const });
      const paths = w.paths.length;
      await expect(session.prepareTicketList({ ...inspect(), principal: "agent" as "person" })).rejects.toThrow(TypeError);
      await expect(session.prepareTicketList({ ...inspect(), list: list.replace("person", "agent") })).rejects.toThrow(TypeError);
      expect(w.paths).toHaveLength(paths);
      expect(await open.prepareTicketList(inspect())).toMatchObject({ complete: false, ticketIssue: "unmetered" });
      expect(await sibling.prepareTicketList(inspect())).toMatchObject({ complete: true, ticketMode: "per_tool" });
      const report = await session.prepareTicketList(inspect());
      expect(report).toMatchObject({ complete: true, ticketMode: "per_tool" });
      const plan = session.reviewReadPlan({ report, reads, requireAllTickets: true });
      expect(() => open.reviewReadPlan({ report, reads })).toThrow(TypeError);
      expect(() => sibling.reviewReadPlan({ report, reads })).toThrow(TypeError);
      await expect(open.runReadPlan({ plan, signal: signal() })).rejects.toThrow(TypeError);
      await session.refresh(signal());
      const before = w.store.size;
      expect(await session.runReadPlan({ plan, signal: signal() })).toMatchObject({
        status: "complete", successes: 2, requestsStarted: 1,
      });
      expect(w.store.size).toBe(before + 1);
      expect(await session.prepareTicketList(inspect())).toMatchObject({ complete: false, ticketIssue: "spent" });
      expect(await sibling.prepareTicketList(inspect())).toMatchObject({ complete: false, ticketIssue: "spent" });
      expect(w.calls.filter(m => m === "tools/call")).toHaveLength(2);
      expect(w.rejected.size).toBe(0);
      await session.disconnect(signal());
      await sibling.disconnect(signal());
      await open.disconnect(signal());
    } finally { w.env.sqlite.close(); }
  }, 30_000);

  it("keeps a reviewed change private through OAuth refresh and refuses a second session before delivery", async () => {
    const w = await world(true);
    const scopes = ["drive:read", "drive:write", "offline_access"] as const;
    const change = { name: "drive_create_folder", idempotencyKey: "confirmed-project", arguments: { name: "Next project" } };
    let inspect: ((body: Record<string, unknown>) => Promise<void>) | undefined;
    const frames: string[] = [];
    const session = await w.login({ scopes, fetch: async (input, init) => {
      const req = new Request(input, init);
      if (req.headers.get("mcp-method") === "tools/call") {
        const body = await req.clone().text();
        frames.push(body);
        if (req.headers.get("mcp-name") === "admetos_change") await inspect?.(JSON.parse(body).params);
      }
      return w.network(input, init);
    } });
    const other = await w.login({ clientId: session.clientId, scopes });
    const pending = session.reviewChange({ change, signal: signal() });
    change.arguments.name = "Different";
    const review = await pending;
    expect(review.change.arguments).toEqual({ name: "Next project" });
    expect(frames).toHaveLength(1);
    expect(frames[0]).not.toMatch(/Next project|Different|privateNonce/);
    const after = await session.reviewChange({ change, signal: signal() });
    const before = w.paths.length;
    await expect(other.submitChange({ review, signal: signal() })).rejects.toThrow(TypeError);
    await expect(session.submitChange({ review: structuredClone(review), signal: signal() })).rejects.toThrow(TypeError);
    await expect(session.submitChange({ review, signal: signal(), ...{ token: "injected" } })).rejects.toThrow(TypeError);
    expect(w.paths).toHaveLength(before);
    await session.refresh(signal());
    let cross: unknown;
    inspect = async params => { cross = await other.request({ method: "tools/call", id: 22, signal: signal(), params }); };
    const result = session.submitChange({ review, signal: signal() });
    await expect(session.submitChange({ review, signal: signal() })).rejects.toThrow(TypeError);
    expect(await result).toMatchObject({ status: "returned", receipt: expect.stringMatching(/^pdr_/),
      result: { structuredContent: { name: "Next project" } } });
    expect(cross).toMatchObject({ result: { isError: true } });
    expect(w.calls).toEqual(["tools/list", "tools/list", "tools/list", "tools/list", "tools/call"]);
    expect(frames).toHaveLength(3);
    expect(frames[2]).toContain("Next project");
    await session.disconnect(signal());
    const closed = w.paths.length;
    await expect(session.submitChange({ review: after, signal: signal() })).rejects.toThrow();
    expect(w.paths).toHaveLength(closed);
    await other.disconnect(signal());
    w.env.sqlite.close();
  }, 30000);

  it("binds each private read plan to one OAuth session across rotation and enforces local cancellation", async () => {
    const w = await world(true);
    const session = await w.login(), other = await w.login({ clientId: session.clientId });
    const reads = [{ name: "drive_list_files" }, { name: "drive_search_files", arguments: { query: "reviewed" } }];
    const list = ["admetos.read-list/v1 person", ...reads.map(r => r.name + " drive:read")].join("\n");
    const report = await session.prepareReadList({ signal: signal(), principal: "person", list });
    const paths = w.paths.length;
    const plan = session.reviewReadPlan({ reads, report });
    const after = session.reviewReadPlan({ reads, report });
    expect(() => other.reviewReadPlan({ reads, report })).toThrow(TypeError);
    await expect(other.runReadPlan({ plan, signal: signal() })).rejects.toThrow(TypeError);
    await expect(session.runReadPlan({ plan: structuredClone(plan), signal: signal() })).rejects.toThrow(TypeError);
    await expect(session.runReadPlan({ plan, signal: signal(), ...{ token: "other" } })).rejects.toThrow(TypeError);
    expect(w.paths).toHaveLength(paths);
    await session.refresh(signal());
    const before = w.store.size;
    const pending = session.runReadPlan({ plan, signal: signal() });
    await expect(session.runReadPlan({ plan, signal: signal() })).rejects.toThrow(TypeError);
    expect(await pending).toMatchObject({ complete: true, successes: 2, wavesStarted: 1, requestsStarted: 1 });
    expect(w.store.size).toBe(before + 1);
    expect(w.calls).toEqual(["tools/list", "tools/list", "tools/call", "tools/call"]);
    await session.disconnect(signal());
    const disconnected = w.paths.length;
    expect(await session.runReadPlan({ plan: after, signal: signal() })).toMatchObject({
      status: "cancelled", complete: false, requestsStarted: 0, readsStarted: 0,
    });
    expect(w.paths).toHaveLength(disconnected);
    await other.disconnect(signal());
    w.env.sqlite.close();
  });

  it("uses one proof for a guarded group across refresh, with no group on malformed inputs or changed consent", async () => {
    const w = await world(true);
    const session = await w.login();
    const reads = [{ name: "drive_list_files" },
      { name: "drive_search_files", arguments: { query: "reviewed" } }];
    const prepared = await session.prepareReads({ signal: signal(), names: reads.map(r => r.name) });
    expect(prepared.complete).toBe(true);
    const before = w.paths.length;
    for (const invalid of [
      reads.slice(0, 1), [...reads].reverse(), reads.map(({ name }) => ({ name })),
      [reads[0]!, { name: reads[1]!.name, arguments: { query: "reviewed", other: "unknown" } }],
      [reads[0]!, { name: reads[1]!.name, arguments: { query: Array.from({ length: 49 }).reduce<unknown>(v => ({ v }), 0) } }],
    ]) {
      await expect(session.readGroup({ signal: signal(), reads: invalid, prepared })).rejects.toThrow(TypeError);
    }
    expect(w.paths).toHaveLength(before);
    await session.refresh(signal());
    const proofs = w.store.size;
    const copy = structuredClone(reads), checked = structuredClone(prepared);
    const waiting = session.readGroup({ signal: signal(), reads: copy, prepared: checked });
    copy[1]!.arguments!.query = "";
    checked.reads.reverse();
    expect(await waiting).toMatchObject({ status: "returned", complete: true });
    expect(w.store.size).toBe(proofs + 1);
    expect(w.calls).toEqual(["tools/list", "tools/list", "tools/call", "tools/call"]);
    const other = await w.login({ clientId: session.clientId });
    expect(other.clientId).toBe(session.clientId);
    expect(await other.readGroup({ signal: signal(), prepared, reads })).toMatchObject({
      status: "refused", complete: false, reason: "confirmation",
    });
    expect(w.calls.filter(x => x === "tools/call")).toHaveLength(2);
    expect(w.rejected.size).toBe(0);
    await other.disconnect(signal());
    await session.disconnect(signal());
    w.env.sqlite.close();
  });

  it("keeps a prepared read through refresh and rejects another grant of the same public client", async () => {
    const w = await world(true);
    const session = await w.login();
    const name = "drive_list_files";
    const names = [name];
    const checking = session.prepareReads({ signal: signal(), names });
    names[0] = "drive_get_file";
    const prepared = await checking;
    expect(prepared).toMatchObject({ readCheck: 2, complete: true, reads: [{ name, state: "listed" }] });
    expect(w.calls).toEqual(["tools/list"]);
    await session.refresh(signal());
    const copy = structuredClone(prepared);
    const reads = [{ name }];
    const result = session.readPrepared({ signal: signal(), prepared: copy, reads });
    copy.reads.length = 0;
    reads[0]!.name = "drive_get_file";
    expect((await result).complete).toBe(true);
    expect(w.calls).toEqual(["tools/list", "tools/list", "tools/call"]);
    const other = await w.login({ clientId: session.clientId });
    const blocked = await other.readPrepared({ signal: signal(), prepared, reads: [{ name }] });
    expect(blocked.complete).toBe(false);
    expect(w.calls.at(-1)).toBe("tools/list");
    expect(w.calls.filter(row => row === "tools/call")).toHaveLength(1);
    const again = await other.prepareReads({ signal: signal(), names: [name] });
    expect(again.complete).toBe(true);
    expect(again.reads).not.toEqual(prepared.reads);
    const list = "admetos.read-list/v1 person\ndrive_list_files drive:read\n";
    const planned = await other.prepareReadList({ signal: signal(), principal: "person", list });
    expect(planned.complete).toBe(true);
    expect(planned.prepared).toEqual([again]);
    const before = w.paths.length;
    const selected = selectPreparedReads(planned, [name]);
    expect(w.paths).toHaveLength(before);
    expect(selected).toEqual(again);
    expect((await session.readPrepared({ signal: signal(), prepared: selected, reads: [{ name }] })).complete).toBe(false);
    expect(w.calls.filter(row => row === "tools/call")).toHaveLength(1);
    expect((await other.readPrepared({ signal: signal(), prepared: selected, reads: [{ name }] })).complete).toBe(true);
    expect(w.calls.filter(row => row === "tools/call")).toHaveLength(2);
    const workflow = workflows.find(t => t.id === "file-discussion")!;
    const approved = { server: other.url, reviewId: workflow.reviewId };
    const report = await other.prepareWorkflow({ signal: signal(), approved, workflow });
    expect(report.state).toBe("blocked");
    expect(report.prepared).toBeUndefined();
    const requests = w.paths.length;
    await expect(other.prepareReadList({ signal: signal(), principal: "person", list: list.replace("person", "agent") }))
      .rejects.toThrow(TypeError);
    await expect(other.prepareReadList({ signal: signal(), principal: "agent" as "person", list: list.replace("person", "agent") }))
      .rejects.toThrow(TypeError);
    await expect(other.readPrepared({ signal: signal(), prepared, reads: [{ name: "drive_get_file" }] })).rejects.toThrow(TypeError);
    await expect(other.prepareWorkflow({ signal: signal(), approved, workflow: { ...workflow, title: "changed" } }))
      .rejects.toThrow(TypeError);
    expect(w.paths).toHaveLength(requests);
    expect(w.rejected.size).toBe(0);
    await other.disconnect(signal());
    await session.disconnect(signal());
  }, 30_000);

  it("discovers, registers, approves, lists, rotates once for a burst and disconnects", async () => {
    const w = await world();
    const client = await w.login();
    expect(client.url).toBe(url);
    expect(client.info()).toMatchObject({ workspace: "acme", refreshable: true });
    expect(client.info().scopes.sort()).toEqual(["drive:read", "offline_access", "openid"]);
    expect(w.paths.slice(0, 2).sort()).toEqual([
      "/.well-known/oauth-authorization-server", "/.well-known/oauth-protected-resource/acme",
    ]);
    expect(w.rejected.size).toBe(0);
    expect(w.paths.filter(path => path.endsWith("jwks.json"))).toHaveLength(1);
    expect(Object.isFrozen(client)).toBe(true);
    expect(Object.keys(JSON.parse(JSON.stringify(client))).sort()).toEqual(["clientId", "url"]);
    const list = () => client.request({ signal: signal(), id: 1, method: "tools/list" });
    expect((await list()).status).toBe(200);
    expect((await client.search({ signal: signal(), query: "notes" })).hits).toEqual([]);
    expect(await client.checkReads({ signal: signal(), names: ["notes_get.note"] })).toEqual({
      readCheck: 1, complete: false, reads: [{ name: "notes_get.note", state: "unavailable" }],
    });
    const workflow = workflows[0]!;
    const approved = { server: client.url, reviewId: workflow.reviewId };
    await expect(client.checkWorkflow({ signal: signal(), approved, workflow: { ...workflow, title: "Edited" } }))
      .rejects.toThrow("Invalid Admetos workflow approval");
    expect(w.store.size).toBe(3);
    const preview = await client.checkWorkflow({ signal: signal(), approved, workflow });
    expect(preview.state).toBe("blocked");
    expect(preview.reads).toEqual(workflow.steps.map(t => ({ name: t.name, state: "unavailable" })));
    const pages = [];
    for await (const page of client.pages(signal())) pages.push(page);
    expect(pages.map(p => p.tools.length)).toEqual([MCP_CORE_TOOL_NAMES.length]);
    const group = await Promise.all(Array.from({ length: 12 }, () => client.refresh(signal())));
    expect(group.every(g => g.refreshable)).toBe(true);
    expect(w.paths.filter(path => path === "/oauth2/token")).toHaveLength(2);
    expect((await list()).status).toBe(200);
    expect(w.store.size).toBe(6);
    await client.disconnect(signal());
    expect(w.paths.at(-1)).toBe("/oauth2/revoke");
    await expect(list()).rejects.toMatchObject({ stage: "closed" });
  });

  it("respects a partial grant and reuses one reviewed public registration on either surface", async () => {
    const w = await world();
    const initial = await w.login({
      surface: "all", scopes: ["drive:read", "drive:write", "offline_access"],
      authorize: async ({ url }) => {
        const page = await follow(w.owner.browser, url);
        const html = await page.res.text();
        const stamp = /name="mcp_review" value="([^"]+)"/.exec(html)![1]!;
        const fields = new URLSearchParams({
          mcp_review: stamp, accept: "true", oauth_query: queryOf(page.url), permission: "drive:read",
        });
        const response = await w.owner.browser.fetch("/consent", {
          method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" },
          body: fields.toString(),
        });
        return response.headers.get("location")!;
      },
    });
    expect(initial.url).toBe(url + "/all");
    expect(initial.info().scopes.sort()).toEqual(["drive:read", "openid"]);
    expect(initial.info().refreshable).toBe(false);
    await expect(initial.refresh(signal())).rejects.toMatchObject({ stage: "not_refreshable" });
    const reply = await initial.request({ signal: signal(), id: 1, method: "tools/list" });
    expect(reply.status).toBe(200);
    await initial.disconnect(signal());
    expect(w.paths).not.toContain("/oauth2/revoke");
    const next = await w.login({ clientId: initial.clientId, scopes: [] });
    expect(next.info().scopes).toEqual(["openid"]);
    expect(w.paths.filter(path => path === "/oauth2/register")).toHaveLength(1);
    expect(next.clientId).toBe(initial.clientId);
    next.close();
  });

  it("carries current and initialize-era official clients without sharing tokens with either SDK", async () => {
    const w = await world();
    const session = await w.login();
    const transport = { fetch: session.fetch };
    const legacy = new Legacy({ name: "proof-host", version: "1" });
    const modern = new Modern({ name: "proof-host", version: "2" }, {
      versionNegotiation: { mode: "auto" }, enforceStrictCapabilities: true,
    });
    try {
      await legacy.connect(new LegacyHttp(new URL(session.url), transport));
      expect((await legacy.listTools()).tools).toHaveLength(MCP_CORE_TOOL_NAMES.length);
      await modern.connect(new Http(new URL(session.url), transport));
      expect(modern.getNegotiatedProtocolVersion()).toBe("2026-07-28");
      const skills = new SkillsClient(modern);
      expect((await skills.list()).skills).toHaveLength(7);
      expect((await modern.listTools()).tools).toHaveLength(MCP_CORE_TOOL_NAMES.length);
      expect(w.store.size).toBeGreaterThanOrEqual(6);
    } finally {
      await legacy.close();
      await modern.close();
      await session.disconnect(signal());
    }
  });

  it("limits a host transport to this workspace and forwards only MCP headers", async () => {
    const w = await world();
    const forwarded: { method: string; custom: boolean; bound: boolean }[] = [];
    const client = await w.login({ fetch: async (input, init) => {
      const req = new Request(input, init);
      if (req.url.startsWith(url)) {
        const token = req.headers.get("authorization")?.split(" ")[1];
        const confirmation = token && decodeJwt(token).cnf;
        forwarded.push({ method: req.method, custom: req.headers.has("x-custom"),
          bound: !!confirmation && !!req.headers.get("dpop") && req.headers.get("authorization")?.startsWith("DPoP ") === true });
      }
      return w.network(input, init);
    } });
    const options = {
      method: "POST", headers: { "content-type": "application/json", "x-custom": "omit" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    };
    for (const address of [url + "/all", url + "?query=1", url.replace("acme", "other"), ISSUER]) {
      await expect(client.fetch(address, options)).rejects.toThrow();
    }
    for (const key of ["authorization", "cookie", "dpop"]) {
      await expect(client.fetch(url, { ...options, headers: { ...options.headers, [key]: "custom" } })).rejects.toThrow();
    }
    await expect(client.fetch(url)).rejects.toThrow();
    await expect(client.fetch(url, { ...options, body: "x".repeat(1024 * 1024 + 1) })).rejects.toThrow();
    for (const body of ["[]", "null", "invalid", new Uint8Array([0xff]), JSON.stringify({
      jsonrpc: "2.0", id: 2, method: "tools/call", params: { _meta: { "com.admetos/accept-credential": true } },
    })]) await expect(client.fetch(url, { ...options, body })).rejects.toThrow();
    expect(forwarded).toEqual([]);
    const reply = await client.fetch(new Request(url, options));
    expect(reply.status).toBe(200);
    const status = await client.approval("apr_" + "q".repeat(26), signal());
    expect(status.status).toBe(404);
    expect(forwarded).toEqual([
      { method: "POST", custom: false, bound: true },
      { method: "GET", custom: false, bound: true },
    ]);
    client.close();
  });

  it("keeps one in-flight renewal usable for other callers after cancellation", async () => {
    const w = await world();
    let release!: () => void;
    let started!: () => void;
    const barrier = new Promise<void>(done => { release = done; });
    const wait = new Promise<void>(done => { started = done; });
    let rotations = 0;
    const client = await w.login({ fetch: async (input, init) => {
      const req = new Request(input, init);
      if (req.url.endsWith("/oauth2/token") && (await req.clone().text()).includes("grant_type=refresh_token")) {
        rotations++;
        started();
        await barrier;
      }
      return w.network(input, init);
    } });
    const a = new AbortController();
    const one = client.refresh(a.signal);
    await wait;
    const two = client.refresh(signal());
    const list = client.request({ id: 2, method: "tools/list", signal: signal() });
    a.abort();
    await expect(one).rejects.toMatchObject({ stage: "cancelled" });
    expect(w.paths).not.toContain("/acme");
    release();
    expect((await two).refreshable).toBe(true);
    expect((await list).status).toBe(200);
    expect(rotations).toBe(1);
    await client.disconnect(signal());
  });

  it("renews before expiry only with consent, and never implicitly signs in again", async () => {
    const w = await world();
    const renewing = await w.login();
    const foreground = await w.login({ scopes: ["drive:read"] });
    const before = renewing.info().expiresAt;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime((before - 31) * 1000);
      const list = () => renewing.request({ signal: signal(), id: 1, method: "tools/list" });
      expect((await list()).status).toBe(200);
      expect(w.paths.filter(path => path === "/oauth2/token")).toHaveLength(2);
      vi.setSystemTime((before - 30) * 1000);
      const burst = await Promise.all(Array.from({ length: 4 }, list));
      expect(burst.map(reply => reply.status)).toEqual([200, 200, 200, 200]);
      expect(renewing.info().expiresAt).toBeGreaterThan(before);
      expect(w.paths.filter(path => path === "/oauth2/token")).toHaveLength(3);
      vi.setSystemTime((foreground.info().expiresAt + 1) * 1000);
      const calls = w.paths.length;
      await expect(foreground.request({ signal: signal(), id: 2, method: "tools/list" }))
        .rejects.toMatchObject({ stage: "expired" });
      expect(w.paths).toHaveLength(calls);
      await renewing.disconnect(signal());
    } finally {
      renewing.close();
      foreground.close();
      vi.useRealTimers();
    }
  });

  it("never repeats an uncertain rotation or a refused or unconfirmed RPC", async () => {
    const w = await world();
    let lose = false;
    let sent = 0;
    const client = await w.login({ fetch: async (input, init) => {
      const address = String(input);
      if (address === url) {
        if (++sent === 1) return Response.json({ error: "test" }, { status: 401 });
        throw new Error("private transport error");
      }
      const res = await w.network(input, init);
      if (address.endsWith("/oauth2/token") && lose) {
        await res.body?.cancel();
        throw new Error("private token error");
      }
      return res;
    } });
    const call = () => client.request({ signal: signal(), id: 1, method: "tools/list" });
    expect(await call()).toEqual({ status: 401 });
    await expect(call()).rejects.toThrow("Gateway outcome unconfirmed");
    expect(sent).toBe(2);
    lose = true;
    await expect(client.refresh(signal())).rejects.toMatchObject({ stage: "refresh" });
    await expect(client.refresh(signal())).rejects.toMatchObject({ stage: "closed" });
    await expect(call()).rejects.toMatchObject({ stage: "closed" });
    expect(w.paths.filter(path => path === "/oauth2/token")).toHaveLength(2);
    expect(sent).toBe(2);
  });
});
describe("authorization boundaries", () => {
  it("pins metadata, endpoints, registration, callback and identity without leaking a cause", async () => {
    const w = await world();
    const initial = await w.login({ scopes: [] });
    const clientId = initial.clientId;
    initial.close();
    const change = (path: string, fields: Record<string, unknown>): typeof fetch => async (input, init) => {
      const res = await w.network(input, init);
      if (new URL(String(input)).pathname !== path) return res;
      const data = await res.json() as Record<string, unknown>;
      return Response.json({ ...data, ...fields });
    };
    const origin = "https://other.example";
    for (const [path, extra] of [
      ["/.well-known/oauth-protected-resource/acme", { authorization_servers: [origin] }],
      ["/.well-known/oauth-protected-resource/acme", { resource: url + "/all" }],
      ["/.well-known/oauth-protected-resource/acme", { dpop_signing_alg_values_supported: [] }],
      ["/.well-known/oauth-authorization-server", { jwks_uri: origin + "/.well-known/jwks.json" }],
      ["/.well-known/oauth-authorization-server", { token_endpoint: origin + "/token" }],
      ["/.well-known/oauth-authorization-server", { code_challenge_methods_supported: ["plain"] }],
    ] as const) {
      await expect(w.login({ clientId, fetch: change(path, extra) })).rejects.toMatchObject({ stage: "discovery" });
    }
    await expect(w.login({ fetch: change("/oauth2/register", { dpop_bound_access_tokens: false }) }))
      .rejects.toMatchObject({ stage: "registration" });
    for (const field of ["uri", "state", "iss", "duplicate", "fragment", "error"]) {
      await expect(w.login({ clientId, authorize: async input => {
        const callback = new URL(redirectUri);
        callback.searchParams.set("code", "private-code");
        callback.searchParams.set("iss", ISSUER);
        callback.searchParams.set("state", new URL(input.url).searchParams.get("state")!);
        if (field === "uri") callback.pathname = "/other";
        if (field === "state") callback.searchParams.set("state", "different");
        if (field === "iss") callback.searchParams.delete("iss");
        if (field === "duplicate") callback.searchParams.append("code", "private-code");
        if (field === "fragment") callback.hash = "#unexpected";
        if (field === "error") callback.searchParams.append("error", "access_denied");
        return callback.href;
      } })).rejects.toMatchObject({ stage: "callback" });
    }
    expect(w.paths.filter(path => path === "/oauth2/token")).toHaveLength(1);
    for (const login of [
      () => w.login({ clientId, scopes: [], expected: { organizationId: "other", subject: w.owner.id } }),
      () => w.login({ clientId, scopes: [], fetch: change("/oauth2/token", { token_type: "bearer" }) }),
      () => w.login({ clientId, scopes: [], fetch: change("/oauth2/token", { scope: "openid drive:write" }) }),
    ]) {
      const failure = await login().catch(e => e as Error);
      expect(failure).toMatchObject({ stage: "token", name: "GatewayOAuthError" });
      expect(failure).not.toHaveProperty("cause");
      expect(String(failure)).toBe("GatewayOAuthError: Admetos OAuth could not continue (token)");
    }
  }, 30_000);

  it("closes during a rotation, stops queued RPCs and revokes the newly issued refresh grant", async () => {
    const w = await world();
    let entered!: () => void;
    let unlock!: () => void;
    const started = new Promise<void>(done => { entered = done; });
    const proceed = new Promise<void>(done => { unlock = done; });
    let delay = false;
    const client = await w.login({ fetch: async (input, init) => {
      const result = await w.network(input, init);
      if (delay && String(input).endsWith("/oauth2/token")) { entered(); await proceed; }
      return result;
    } });
    delay = true;
    const rotating = client.refresh(signal());
    await started;
    const queued = client.request({ signal: signal(), id: 1, method: "tools/list" });
    const ended = client.disconnect(signal());
    const again = client.disconnect(signal());
    unlock();
    const outcomes = await Promise.allSettled([rotating, queued, ended, again]);
    expect(outcomes.map(o => o.status)).toEqual(["rejected", "rejected", "fulfilled", "fulfilled"]);
    expect(w.paths.filter(path => path === "/oauth2/revoke")).toHaveLength(1);
    expect(w.store.size).toBe(0);
    expect(w.paths.at(-1)).toBe("/oauth2/revoke");
    const live = w.env.sqlite.prepare("select id from oauthRefreshToken where clientId=? and revoked is null").all(client.clientId);
    expect(live).toEqual([]);
  });
});
describe("distributed OAuth stdio host", () => {
  it.each(["standard", "ticketed", "selected", "inventory"] as const)(
    "enrolls once and exercises a one-shot loopback callback for %s", async mode => {
    const ticketed = mode === "ticketed" || mode === "selected";
    const named = mode === "selected";
    const local = "admetos.read-list/v1 person\ndrive_list_files drive:read\n";
    const list = local + "drive_search_files drive:read\n";
    const inputs = JSON.stringify({ drive_list_files: {}, drive_search_files: { query: "approved" } });
    const w = await world(mode !== "standard", ticketed, ticketed);
    const root = await mkdtemp(join(tmpdir(), "admetos-oauth-"));
    const install = join(root, "standalone");
    const profile = join(root, "profile");
    const bundle = join(install, "admetos-stdio.mjs");
    const file = join(profile, "profile.json");
    const fixture = fileURLToPath(new URL("../workerd/stdio-fixture.mjs", import.meta.url));
    const callbacks: number[] = [];
    const states = new Set<string>();
    const keys = new Set<string>();
    const faults: string[] = [];
    let allow = true;
    let loopback = "";
    let unavailable: "inventory" | "revocation" | undefined;
    let simulated = 0;
    const server = createServer(async (req, res) => {
      try {
        if (req.method !== "POST") throw Error();
        let body = "";
        for await (const chunk of req) body += chunk;
        const input = JSON.parse(body);
        if (req.url === "/consent") {
          const link = new URL(input.url);
          if (link.origin !== ISSUER || link.pathname !== "/oauth2/authorize" ||
              link.searchParams.get("redirect_uri") !== loopback) throw Error();
          states.add(link.searchParams.get("state")!);
          keys.add(link.searchParams.get("dpop_jkt")!);
          let callback: string;
          if (ticketed && link.searchParams.get("scope") !== "openid drive:read") throw Error("Unexpected scope union");
          // The second approved sign-in shares the original selection
          // and deadline. Accounts cannot mint replacement tickets here.
          if (ticketed && allow && !callbacks.length) {
            callback = await w.readConsent(list, inputs)({ url: link.href, redirectUri: loopback, signal: signal() });
          } else {
            const page = await follow(w.owner.browser, link.href);
            if (new URL(page.url).pathname !== "/consent") throw Error();
            callback = await consent(w.owner.browser, page.url, allow);
          }
          if (!callback.startsWith(loopback + "?")) throw Error();
          const result = await fetch(callback, { redirect: "manual", signal: signal() });
          callbacks.push(result.status);
          const content = await result.text();
          if (result.headers.get("cache-control") !== "no-store" || content.includes(link.searchParams.get("state")!)) throw Error();
          res.writeHead(204).end();
          return;
        }
        if (req.url !== "/request") throw Error();
        const { method, headers, redirect, credentials } = input;
        if (unavailable === "inventory" && new URL(input.url).origin === MCP_ORIGIN && method === "POST") {
          simulated++;
          res.writeHead(503).end();
          return;
        }
        const reply = await w.network(input.url, {
          method, headers, redirect, credentials, ...(method === "POST" && { body: input.body }),
        });
        if (unavailable === "revocation" && new URL(input.url).pathname === "/oauth2/revoke") {
          // The issuer did revoke it. Simulate losing confirmation.
          await reply.body?.cancel();
          simulated++;
          res.writeHead(503).end();
          return;
        }
        res.writeHead(reply.status, Object.fromEntries(reply.headers.entries()));
        res.end(await reply.text());
      } catch {
        faults.push(req.url === "/request" ? "request" : "consent");
        res.writeHead(500).end();
      }
    });
    try {
      const builder = fileURLToPath(new URL("../../integrations/mcp/stdio/build.mjs", import.meta.url));
      execFileSync(process.execPath, [builder, "--out", install, "--base", MCP_ORIGIN, "--issuer", ISSUER,
        ...(ticketed ? ["--profile", "ticketed"] : [])]);
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw Error("Missing loopback address");
      const args = [fixture, bundle, "http://127.0.0.1:" + address.port];
      const invoke = (...argv: string[]) => promisify(execFile)(process.execPath, [...args, ...argv], { timeout: 10_000 });
      const source = join(root, "review.txt");
      if (named) await writeFile(source, local.replaceAll("\n", "\r\n"), { mode: 0o600 });
      const registration = await invoke("register", "--workspace", "acme", "--out", profile,
        ...(named ? ["--reads", source] : ["--scope", "drive:read"]),
        ...(ticketed ? [] : ["--scope", "offline_access"]));
      expect(registration).toMatchObject({ stdout: "", stderr: "" });
      expect(w.paths).not.toContain("/oauth2/token");
      const saved = await readFile(file, "utf8");
      const settings = JSON.parse(saved);
      expect(Object.keys(settings).sort()).toEqual([
        "clientId", "format", "gatewayBase", "issuer", ...(named ? ["reads"] : []), "redirectUri", "scopes", "surface", "workspace",
      ]);
      expect(settings.format).toBe(ticketed ? "admetos.stdio.tickets/v1" : "admetos.stdio/v1");
      expect(settings.scopes).toEqual(ticketed ? ["drive:read"] : ["drive:read", "offline_access"]);
      expect(settings.reads).toBe(named ? local : undefined);
      expect(settings.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/);
      loopback = settings.redirectUri;
      const launch = await readFile(join(profile, "mcp.json"), "utf8");
      const label = ticketed ? "admetos-tickets" : "admetos";
      const servers = JSON.parse(launch).mcpServers;
      expect(Object.keys(servers)).toEqual([label]);
      expect(launch).not.toContain("drive_list_files");
      const command = servers[label];
      const pin = ticketed ? ["--expect-profile", "sha256:" + createHash("sha256").update(saved).digest("hex")] : [];
      expect(command).toEqual({ command: process.execPath, args: [bundle, "serve", "--profile", file, ...pin, "--browser"] });
      if (mode === "inventory") {
        const hash = (s: string) => "sha256:" + createHash("sha256").update(s).digest("hex");
        const opts = ["inventory", "--profile", file, "--expect-profile", hash(saved), "--browser"];
        const initial = join(root, "first"), removed = join(root, "removed");
        const snapshot = join(initial, "inventory.json");
        const diff = join(removed, "changes.json");
        const report = await invoke(...opts, "--out", initial);
        const observed = JSON.parse(report.stdout);
        const text = await readFile(snapshot, "utf8");
        const rows = JSON.parse(text);
        expect(observed).toMatchObject({ format: "admetos.inventory-report/v1", windows: 1,
          tools: rows.tools.length, digest: hash(text), counts: { read: rows.tools.length, write: 0, external: 0, destructive: 0 } });
        expect(rows.tools).toContainEqual(["drive_list_files", "read"]);
        expect(rows.profile).toBe(hash(saved));
        expect(report.stderr).toBe("");
        expect(report.stdout).not.toContain("drive");
        expect(text).not.toMatch(/access_token|refresh_token|authorization|DPoP|drive:read|http:|https:|usr_|org_/);
        expect(await readdir(initial)).toEqual(["inventory.json"]);
        expect((await stat(snapshot)).mode & 0o777).toBe(0o600);
        expect((await stat(initial)).mode & 0o777).toBe(0o700);
        const compare = [...opts, "--baseline", snapshot, "--expect-baseline", hash(text), "--check"];
        const before = w.paths.length;
        for (const more of [["--effect", "read"], ["--out", initial], ["--check"]]) {
          await expect(invoke(...compare, ...more)).rejects.toMatchObject({ code: 1, stdout: "" });
        }
        expect(w.paths).toHaveLength(before);
        const unchanged = await invoke(...compare);
        expect(JSON.parse(unchanged.stdout).changes).toEqual({ added: 0, removed: 0, effectChanged: 0 });
        w.env.sqlite.exec("update oauthClient set disabled=1 where softwareId='drive'");
        const changed = await invoke(...compare, "--out", removed).then(() => { throw Error("Expected a visible difference"); },
          (error: { code: number; stdout: string; stderr: string }) => error);
        expect(changed).toMatchObject({ code: 2, stderr: "" });
        const gone = JSON.parse(changed.stdout);
        const after = await readFile(join(removed, "inventory.json"), "utf8");
        const delta = await readFile(diff, "utf8");
        expect(gone).toMatchObject({ tools: 0, digest: hash(after), changesDigest: hash(delta),
          changes: { added: 0, removed: rows.tools.length, effectChanged: 0 } });
        expect(changed.stdout).not.toContain("drive");
        expect(JSON.parse(delta)).toEqual({ format: "admetos.inventory-changes/v1", before: hash(text),
          after: hash(after), differences: rows.tools.map(([name]: string[]) => ({ name, before: "read", after: null })) });
        expect((await stat(diff)).mode & 0o777).toBe(0o600);
        expect(await readFile(snapshot, "utf8")).toBe(text);
        for (const failure of ["inventory", "revocation"] as const) {
          unavailable = failure;
          const target = join(root, "withheld-" + failure);
          await expect(invoke(...compare, "--out", target)).rejects.toMatchObject({ code: 1, stdout: "" });
          await expect(stat(target)).rejects.toMatchObject({ code: "ENOENT" });
        }
        expect(simulated).toBe(2);
        expect(w.calls).toEqual(["tools/list", "tools/list"]);
        expect(w.rejected.size).toBe(0);
        expect(faults).toEqual([]);
        expect(callbacks).toEqual(Array(5).fill(200));
        const revoked = w.paths.filter(path => path === "/oauth2/revoke").length;
        expect([revoked, states.size, keys.size]).toEqual([5, 5, 5]);
        expect(w.env.sqlite.prepare("select id from oauthRefreshToken where clientId=? and revoked is null")
          .all(settings.clientId)).toEqual([]);
        if (process.env.MCP_EVIDENCE) console.log("MCP_INVENTORY_DESKTOP " + JSON.stringify({
          tools: observed.tools, unchanged: JSON.parse(unchanged.stdout).changes,
          changes: gone.changes, status: changed.code, callbacks: callbacks.length, revoked, withheld: simulated, methods: w.calls,
        }));
        return;
      }
      const serve = command.args.slice(1);
      const cmd = { command: process.execPath, args: [...args, ...serve] };
      const legacy = new Legacy({ name: "stdio-reader", version: "1" });
      try {
        await legacy.connect(new LegacyProcess(cmd));
        expect((await legacy.listTools()).tools).toHaveLength(ticketed ? 4 : MCP_CORE_TOOL_NAMES.length);
        if (ticketed) {
          expect((await legacy.listPrompts()).prompts).toHaveLength(named ? 0 : 1);
          const before = w.paths.length;
          await expect(legacy.callTool({ name: "admetos_read", arguments: { name: "drive_list_files" } }))
            .rejects.toThrow(/Request not sent/);
          if (named) await expect(legacy.callTool({ name: "admetos_search", arguments: {} })).rejects.toThrow(/Request not sent/);
          expect(w.paths.length).toBe(before);
        }
        await expect(fetch(loopback, { signal: signal() })).rejects.toThrow();
      } finally { await legacy.close(); }
      const modern = new Modern({ name: "stdio-reader", version: "2" }, { versionNegotiation: { mode: "auto" } });
      try {
        await modern.connect(new Process(cmd));
        expect(modern.getNegotiatedProtocolVersion()).toBe("2026-07-28");
        const skills = new SkillsClient(modern);
        const listed = await skills.list();
        expect(listed.skills).toHaveLength(ticketed ? 1 : 7);
        expect((await modern.listTools()).tools).toHaveLength(ticketed ? 4 : MCP_CORE_TOOL_NAMES.length);
        if (ticketed) {
          const guide = await skills.read(listed.skills[0]!);
          expect(guide.verified).toBe(true);
          expect(Buffer.from(guide.bytes)).toEqual(await readFile(join(install, "skills/admetos-ticket-reads/SKILL.md")));
          const call = (name: string, args: Record<string, unknown>) => modern.callTool({ name, arguments: args });
          const one = "drive_list_files", second = "drive_search_files";
          const guard = "sha256:" + "0".repeat(64);
          const before = w.paths.length;
          if (named) {
            const pair = [one, second].map(name => ({ name, ifReadMatches: guard }));
            for (const { name, args } of [
              { name: "admetos_search", args: { reads: [second], includeReadBudget: true } },
              { name: "admetos_describe", args: { name: second } },
              { name: "admetos_read", args: pair[1]! },
              { name: "admetos_read_group", args: { reads: pair, requireAllTickets: true } },
            ]) await expect(call(name, args)).rejects.toThrow(/Request not sent/);
            expect(w.paths.length).toBe(before);
          }
          const inspect = await call("admetos_search", { reads: named ? [one] : [one, second], includeReadBudget: true });
          const report = McpReadBudgetCheck.parse(inspect.structuredContent);
          expect(report).toMatchObject({ complete: true, fits: true });
          const first = report.reads[0];
          if (first?.state !== "listed" || first.name !== one) throw Error("Expected approved read");
          expect((await call("admetos_read", { name: one, ifReadMatches: first.ifReadMatches })).isError).not.toBe(true);
          expect(w.calls.filter(method => method === "tools/call")).toHaveLength(1);
          expect(w.paths.length - before).toBe(2);
        }
      } finally { await modern.close(); }
      allow = false;
      const denied = new Promise<{ stdout: string; stderr: string; refused: boolean }>(done => {
        const proc = execFile(process.execPath, [...args, ...serve], { timeout: 10_000 }, (error, stdout, stderr) => {
          done({ stdout, stderr, refused: !!error });
        });
        proc.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) + "\n");
      });
      const refusal = await denied;
      expect(refusal).toMatchObject({ refused: true, stderr: "Local stdio fixture stopped during callback\n" });
      expect(JSON.parse(refusal.stdout)).toMatchObject({ id: 1, error: { code: -32001 } });
      expect(faults).toEqual([]);
      expect(callbacks).toEqual([200, 200, 200]);
      expect(states.size).toBe(3);
      expect(keys.size).toBe(3);
      expect(w.paths.filter(path => path === "/oauth2/register")).toHaveLength(1);
      expect(w.paths.filter(path => path === "/oauth2/token")).toHaveLength(2);
      const revocations = w.paths.filter(path => path === "/oauth2/revoke").length;
      expect(revocations).toBe(ticketed ? 0 : 2);
      if (process.env.MCP_EVIDENCE) console.log("MCP_TICKET_DESKTOP_HOST " + JSON.stringify({
        mode, states: states.size, keys: keys.size, callbacks, revocations,
        results: w.calls.filter(m => m === "tools/call").length, profilePin: pin.length === 2,
      }));
      expect(w.rejected.size).toBe(0);
      expect(await readFile(file, "utf8")).toBe(saved);
      expect((await readdir(profile)).sort()).toEqual(["mcp.json", "profile.json"]);
      expect(w.env.sqlite.prepare("select id from oauthRefreshToken where clientId=? and revoked is null")
        .all(settings.clientId)).toEqual([]);
    } finally {
      server.close();
      server.closeAllConnections();
      w.env.sqlite.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 45_000);
});

it("walks only approved inventory on a guarded OAuth session across rotation and stops on close", async () => {
  const w = await world(true, true, true);
  try {
    const selected = "admetos.read-list/v1 person\ndrive_list_files drive:read\n";
    const session = await w.login({ requireTickets: true, authorize: w.readConsent(selected, JSON.stringify({ drive_list_files: {} })) });
    const before = w.paths.length;
    await expect(session.inventory({ signal: signal(), maxWindows: 0 })).rejects.toThrow(TypeError);
    expect(w.paths).toHaveLength(before);
    const expected = [{ app: "drive", name: "drive_list_files", effect: "read" }];
    expect((await session.inventory({ signal: signal() })).tools).toEqual(expected);
    await session.refresh(signal());
    expect((await session.inventory({ signal: signal(), effect: "read" })).tools).toEqual(expected);
    await expect(session.inventory({ signal: signal(), effect: "external" })).rejects.toMatchObject({ code: "unavailable" });
    expect(w.calls).toEqual(["tools/list", "tools/list"]);
    expect(await session.checkReadBudget({ signal: signal(), names: ["drive_list_files"] }))
      .toMatchObject({ complete: true, fits: true, budget: { mode: "per_tool", spent: [] } });
    await session.disconnect(signal());
    const stopped = w.paths.length;
    await expect(session.inventory({ signal: signal() })).rejects.toMatchObject({ stage: "closed" });
    expect(w.paths).toHaveLength(stopped);
    expect(w.rejected.size).toBe(0);
  } finally { w.env.sqlite.close(); }
}, 30_000);
