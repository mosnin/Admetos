import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import { expect, it } from "vitest";
import { MCP_ACCESS_KEY_CLIENT, MCP_AUDIENCE } from "@admetos/contracts";
import { ISSUER, manifest, org, register, setup } from "@admetos/accounts/test/helpers.js";
import { httpAccounts } from "@admetos/mcp/src/accounts.js";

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
