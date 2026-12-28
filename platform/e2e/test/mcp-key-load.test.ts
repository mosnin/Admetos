import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import { expect, it } from "vitest";
import { MCP_ACCESS_KEY_CLIENT, MCP_AUDIENCE } from "@admetos/contracts";
import { MCP_FIXED_INPUT_BYTES, MCP_FIXED_INPUT_TOOLS, McpFixedReadInputs, mcpFixedReadInputs } from "@admetos/contracts";
import { ISSUER, manifest, org, register, setup } from "@admetos/accounts/test/helpers.js";
import { httpAccounts } from "@admetos/mcp/src/accounts.js";
import { installFirstPartyApp } from "@admetos/accounts/src/clients.js";
import drive from "../../apps/drive/admetos.app.json";
import collab from "../../apps/collab/admetos.app.json";
import candor from "../../apps/candor/admetos-app.json";

const bundles = process.env.MCP_LOCAL_BUNDLES;
const rounds = 160;
const warmups = 8;
type Mode = "read" | "compare";
const modes: Mode[] = ["read", "compare"];
function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => Number(sorted[Math.ceil(q * sorted.length) - 1]!.toFixed(3));
  return { p50: at(.50), p95: at(.95), p99: at(.99) };
}

it.skipIf(!bundles)("pairs conditional and ordinary key redemptions in compiled Accounts on the same D1", async () => {
  const { fixture } = await import("../workerd/fixture.js");
  const env = await setup();
  const app = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const orgs = await org(env, "acme");
  const stack = await fixture(bundles!, env, app, "keys");
  try {
    const key = await stack.issue(orgs.member.browser, "acme", ["drive:read"]);
    const db = await stack.db("accounts");
    const jwks = createLocalJWKSet(await (await stack.send("accounts", ISSUER + "/.well-known/jwks.json")).json() as JSONWebKeySet);
    const tokens = new Set<string>();
    const build = async (mode: Mode) => {
      const client = httpAccounts({ issuer: ISSUER, clientId: app.clientId, clientSecret: app.clientSecret!,
        fetch: await stack.keyIssuer(mode) });
      return async () => client.accessKeyToken!(key, AbortSignal.timeout(10_000));
    };
    const run = { read: await build("read"), compare: await build("compare") };
    async function phase(count: number, change: boolean) {
      const samples: Record<Mode, number[]> = { read: [], compare: [] };
      const savings = [];
      for (let i = change ? 0 : -warmups; i < count; i++) {
        // Setup is outside both timers. The two issuers observe the
        // same new name. Only the compare issuer may try an old value.
        const name = change ? "New name " + i : undefined;
        if (name) await db.prepare("update organization set name=? where id=?").bind(name, orgs.id).run();
        const pair = { read: 0, compare: 0 };
        for (const mode of i % 2 === 0 ? modes : [...modes].reverse()) {
          const start = performance.now();
          const { access_token } = await run[mode]();
          pair[mode] = performance.now() - start;
          const { payload } = await jwtVerify(access_token, jwks, { issuer: ISSUER, audience: MCP_AUDIENCE,
            typ: "at+jwt", algorithms: ["ES256"] });
          const claim = payload.org as { name?: string; id?: string } | undefined;
          if (claim?.id !== orgs.id || (name && claim.name !== name) || payload.sub !== orgs.member.id || payload.client_id !== MCP_ACCESS_KEY_CLIENT ||
              !payload.jti || payload.scope !== "drive:read" || tokens.has(payload.jti)) {
            throw Error("Unexpected key issue");
          }
          tokens.add(payload.jti);
          if (i >= 0) samples[mode].push(pair[mode]);
        }
        if (i >= 0) savings.push(pair.read - pair.compare);
      }
      return { rounds: count, read: stats(samples.read), compare: stats(samples.compare),
        saving: stats(savings), faster: savings.filter(v => v > 0).length };
    }
    const stable = await phase(rounds, false);
    const changed = await phase(64, true);
    const n = 2 * (rounds + warmups + changed.rounds);
    const uses = await db.prepare("select count(*) as n from auditLog where action='mcp_key.used'").first<number>("n");
    expect(uses).toBe(n);
    expect(tokens.size).toBe(n);
    await db.prepare("update mcpAccessKey set revokedAt = ?").bind(Date.now()).run();
    for (const mode of modes) await expect(run[mode]()).rejects.toMatchObject({ code: "invalid_grant" });
    expect(await db.prepare("select count(*) as n from auditLog where action='mcp_key.used'").first("n")).toBe(n);
    expect(await db.prepare("select count(*) as n from auditLog where action='mcp_key.refused'").first("n")).toBe(2);
    expect(stack.unexpected).toEqual([]);
    console.log("MCP_KEY_COMPARISON " + JSON.stringify({
      warmups, stable, changed, issues: n, uses, refusals: 2,
    }));
  } finally { await stack.dispose(); }
}, 120_000);

// Hold identity, products, scopes, expiry choice and the exact list
// constant. Exercise both cold reads and the optional conditional write.
// Timers stop before local verification. Never print any key or claim.
it.skipIf(!bundles)("measures one and twelve argument commitments on paired fixed keys", async () => {
  const { fixture } = await import("../workerd/fixture.js");
  const env = await setup();
  const app = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const acme = await org(env, "acme");
  for (const product of [drive, collab, candor]) {
    await register(env, product);
    await installFirstPartyApp(env.auth, env.config, { org: "acme", appId: product.id }, { headers: env.operator });
  }
  const stack = await fixture(bundles!, env, app, "keys");
  try {
    const trials = 80;
    const db = await stack.db("accounts");
    const jwks = createLocalJWKSet(await (await stack.send("accounts", ISSUER + "/.well-known/jwks.json")).json() as JSONWebKeySet);
    const clients = await Promise.all(modes.map(async mode => [mode, httpAccounts({
      issuer: ISSUER, clientId: app.clientId, clientSecret: app.clientSecret!, fetch: await stack.keyIssuer(mode),
    })] as const));
    const inventory = [
      "drive_list_files drive:read", "drive_read_file drive:read", "drive_search_files drive:read",
      "drive_get_file drive:read", "drive_get_bulk_plan drive:read", "drive_list_activity drive:read",
      "collab_list_threads collab:read", "collab_list_comments collab:read", "collab_recent_notifications collab:inbox",
      "candor_evidence_get drive:app", "candor_evidence_list drive:app", "candor_review_list drive:app",
    ];
    expect(inventory).toHaveLength(MCP_FIXED_INPUT_TOOLS);
    const ids = new Set<string>();
    const rows = [];
    for (const width of [1, MCP_FIXED_INPUT_TOOLS]) {
      const selection = inventory.slice(0, width).sort();
      const list = ["admetos.read-list/v1 person", ...selection, ""].join("\n");
      const names = selection.map(row => row.split(" ")[0]!);
      // Issuer performance only. Objects need no product-specific fields
      // until a call. Maximize approval form size at the larger width.
      const body = JSON.stringify(Object.fromEntries(names.map(n => [n, n === "drive_list_files" ? { space: "workspace" } : {}])));
      const text = width > 1 ? body.padEnd(MCP_FIXED_INPUT_BYTES) : body;
      const issue = (input?: string) => stack.fixedRead(acme.member.browser, "acme", list, 1, input);
      const keys = { plain: await issue(), fixed: await issue(text) };
      let expected: McpFixedReadInputs | undefined;
      for (const [mode, client] of clients) {
        const ms = { plain: [] as number[], fixed: [] as number[] };
        const sizes = { plain: [] as number[], fixed: [] as number[] };
        const use = async (which: keyof typeof keys) => client.accessKeyToken!(keys[which], AbortSignal.timeout(10_000));
        for (let i = -warmups; i < trials; i++) {
          const order: (keyof typeof keys)[] = i % 2 ? ["plain", "fixed"] : ["fixed", "plain"];
          for (const which of order) {
            const start = performance.now();
            const { access_token } = await use(which);
            const elapsed = performance.now() - start;
            const { payload } = await jwtVerify(access_token, jwks, { issuer: ISSUER, audience: MCP_AUDIENCE, typ: "at+jwt", algorithms: ["ES256"] });
            if (payload.sub !== acme.member.id || payload.client_id !== MCP_ACCESS_KEY_CLIENT || !payload.jti ||
                ids.has(payload.jti) || access_token.length >= 8192) throw Error("Unexpected issuance");
            ids.add(payload.jti);
            if (which === "fixed") {
              const data = McpFixedReadInputs.parse(payload.admetos_read_inputs);
              expected ??= await mcpFixedReadInputs(text, names, data.nonce);
              if (!expected || data.nonce !== expected.nonce || data.hashes.join() !== expected.hashes.join()) throw Error("Wrong commitment");
            } else if ("admetos_read_inputs" in payload) throw Error("Unexpected commitment");
            if (i < 0) continue;
            ms[which].push(elapsed);
            sizes[which].push(access_token.length);
          }
        }
        const difference = ms.fixed.map((v, i) => v - ms.plain[i]!);
        rows.push({
          width, mode, pairs: difference.length, plain: stats(ms.plain), restricted: stats(ms.fixed),
          delta: stats(difference), slower: difference.filter(d => d > 0).length,
          tokenBytes: [Math.max(...sizes.plain), Math.max(...sizes.fixed)],
        });
      }
    }
    const total = (trials + warmups) * 2 * rows.length;
    expect(ids.size).toBe(total);
    expect(await db.prepare("select count(*) as n from auditLog where action='mcp_key.used'").first("n")).toBe(total);
    expect(await db.prepare("select sum(readGrantsUsed) as n from mcpAccessKey").first("n")).toBe(0);
    expect(stack.unexpected).toEqual([]);
    console.log("MCP_INPUT_COMPARISON " + JSON.stringify({ warmups, rows, total }));
  } finally { await stack.dispose(); }
}, 120_000);
