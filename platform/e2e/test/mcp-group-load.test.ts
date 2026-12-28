import { expect, it } from "vitest";
import { MCP_AUDIENCE, MCP_ORIGIN, UNTRUSTED_OUTPUT_META } from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { mintAgentToken } from "@admetos/sdk/auth";
import { record } from "@admetos/sdk/mcp-wire";
import { ISSUER, manifest, org, register, setup } from "@admetos/accounts/test/helpers.js";
import { installFirstPartyApp } from "@admetos/accounts/src/clients.js";
import billing from "../../apps/billing/admetos.app.json";
import candor from "../../apps/candor/admetos-app.json";
import cards from "../../apps/cards/admetos.app.json";
import drive from "../../apps/drive/admetos.app.json";

// The local Wrangler harness alone supplies this directory. No external
// host, credential, workload, product arguments or fixture data are inputs.
const bundles = process.env.MCP_LOCAL_BUNDLES;
const signal = () => AbortSignal.timeout(15_000);
const encoder = new TextEncoder();
const cohorts = 5, warmup = 2, samples = 16;
const kinds = ["fixed", "agent"] as const;
type Actor = typeof kinds[number];
type Mode = "parallel" | "group";
type Trial = [microseconds: number, requestBytes: number, responseBytes: number];
type Pair = { cohort: number; order: Mode; parallel: Trial; group: Trial };
const labels = (value: unknown) => record(value) ? { app: value.app, tool: value.tool } : null;

it.skipIf(!bundles)("compares paired guarded groups against concurrent guarded reads on local Workers", async () => {
  const { fixture } = await import("../workerd/fixture.js");
  const env = await setup();
  const client = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const govern = await register(env, manifest({ id: "govern", firstParty: true, scopes: ["openid", "org:read", "agents:read", "agents:act"] }));
  const products = [drive, cards, candor, billing];
  for (const product of products) await register(env, product);
  const workspaces = [];
  for (let i = 0; i < cohorts; i++) {
    const workspace = await org(env, "pair-" + i);
    for (const appId of ["govern", ...products.map(p => p.id)]) {
      await installFirstPartyApp(env.auth, env.config, { org: workspace.slug, appId }, { headers: env.operator });
    }
    workspaces.push(workspace);
  }
  const stack = await fixture(bundles!, env, client);
  const observations: Record<Actor, Pair[]> = { fixed: [], agent: [] };
  try {
    const db = await stack.db("drive");
    for (const [i, w] of workspaces.entries()) {
      const marker = "Group fixture " + i;
      await db.prepare(`insert into folder (id,org_id,space_kind,space_ref,name,created_by_type,created_by,created_at)
        values (?,?,'workspace','',?,'user',?,?)`)
        .bind("fld_groupfixture_" + i, w.id, marker, w.owner.id, Date.now()).run();
      const fixed = await stack.fixedRead(w.owner.browser, w.slug, [
        "admetos.read-list/v1 person", "billing_wallet_summary billing:summary", "candor_evidence_list drive:app",
        "drive_list_files drive:read", "",
      ].join("\n"));
      const mint = (index: number) => mintAgentToken({
        issuer: ISSUER, clientId: govern.clientId, clientSecret: govern.clientSecret!, org: w.slug,
        agent: { id: "agt_group_mcp12345_" + index, name: "Local agent" }, resource: MCP_AUDIENCE,
        fetch: (address, init) => stack.send("accounts", String(address), init),
      });
      // The issuer binds a machine id to one workspace. A mistaken
      // second enrollment must never become a cross-tenant workload.
      if (i) await expect(mint(0)).rejects.toMatchObject({ code: "invalid_grant" });
      const agent = (await mint(i)).access_token;
      for (const kind of i % 2 ? [...kinds].reverse() : kinds) {
        const token = kind === "agent" ? agent : fixed;
        const names = ["drive_list_files", "candor_evidence_list", kind === "agent" ? "cards_list_cards" : "billing_wallet_summary"];
        const reads = names.map(name => ({ name }));
        let requests = 0, sent = 0, received = 0;
        const api = createGatewayClient({
          url: MCP_ORIGIN + "/" + w.slug, client: { name: "group-load", version: "1" },
          fetch: async (address, init) => {
            if (typeof init?.body !== "string") throw Error("Expected a JSON request");
            sent += encoder.encode(init.body).length;
            requests++;
            const response = await stack.send("mcp", String(address), init);
            const body = await response.arrayBuffer();
            received += body.byteLength;
            return new Response(body, { headers: response.headers, status: response.status });
          },
        });
        const prepared = await api.prepareReads({ signal: signal(), token, names });
        expect(prepared.complete).toBe(true);
        // 1 + 2 * 18 * 3 = 109 charged units for each principal.
        async function trial(mode: Mode) {
          requests = sent = received = 0;
          const before = stack.policy.requests.length;
          const input = { signal: signal(), token, prepared, reads };
          const start = performance.now();
          const reply = await (mode === "group" ? api.readGroup(input) : api.readPrepared(input));
          const elapsed = Math.round((performance.now() - start) * 1000);
          if (!reply.complete || !("outcomes" in reply)) throw Error(mode + " failed in fixture " + kind);
          expect(requests).toBe(mode === "group" ? 1 : 3);
          expect(stack.policy.requests.slice(before).map(r => r.action.app + "_" + r.action.tool).sort()).toEqual([...names].sort());
          expect(reply.outcomes.map(row => row.name)).toEqual(names);
          const ids = new Set<string>();
          const data = reply.outcomes.map(row => {
            if (row.state !== "success") throw Error("Incomplete member");
            ids.add(row.receipt);
            if ("result" in row) {
              const { content, structuredContent, _meta } = row.result;
              if (!Array.isArray(content) || !content.every(b => record(b) && b.type === "text")) throw Error("Unexpected content");
              return { text: content.map(b => b.text), structuredContent, label: labels(record(_meta) && _meta[UNTRUSTED_OUTPUT_META]) };
            }
            return { text: row.text, structuredContent: row.structuredContent, label: labels(row.untrustedOutput) };
          });
          expect(ids.size).toBe(3);
          expect(data[0]?.structuredContent).toMatchObject({ folders: [{ name: marker }] });
          return { trial: [elapsed, sent, received] as Trial, data };
        }
        for (let j = 0; j < samples + warmup; j++) {
          const order = (i + j) % 2 === 0 ? "group" : "parallel";
          const first = await trial(order);
          const second = await trial(order === "group" ? "parallel" : "group");
          expect(first.data).toEqual(second.data);
          if (j >= warmup) observations[kind].push({ cohort: i, order,
            parallel: (order === "parallel" ? first : second).trial, group: (order === "group" ? first : second).trial });
        }
      }
    }
    const runs = (samples + warmup) * cohorts * kinds.length;
    expect(stack.unexpected).toEqual([]);
    const health = await stack.health();
    for (const [name, n] of [["admetos_read_group", runs], ["admetos_read", runs * 3]] as const) {
      expect(health.operations.find(o => o.operation === name)).toMatchObject({
        requests: n, serverFailures: 0, clientErrors: 0, rpcErrors: 0, toolErrors: 0,
      });
    }
    expect(health.events["mcp.policy_decision"]).toBe(runs * 6);
    expect(await db.prepare("select count(*) from admetos_mcp_commands").first("count(*)")).toBe(0);
    const audit = await stack.db("accounts");
    const rows = await audit.prepare(`select json_extract(detail,'$.purpose') p, count(*) n from auditLog
      where action='token.exchanged' group by p order by p`).all();
    expect(rows.results).toEqual([{ p: "call", n: runs * 6 }, { p: "list", n: runs * 6 + cohorts * kinds.length * 3 }]);
    console.log("MCP_GROUP_TRIALS " + JSON.stringify({ format: "admetos.group-load/v1", cohorts, warmup, samples, observations }));
  } finally {
    await stack.dispose();
    env.sqlite.close();
  }
}, 300_000);
