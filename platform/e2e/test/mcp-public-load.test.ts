import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import { expect, it } from "vitest";
import { canonicalJson, mcpPermit } from "@admetos/contracts";
import { appAudience, ISSUER, manifest, org, register, setup } from "@admetos/accounts/test/helpers.js";
import { installFirstPartyApp } from "@admetos/accounts/src/clients.js";
import { httpAccounts } from "@admetos/mcp/src/accounts.js";
import drive from "../../apps/drive/admetos.app.json";

// No remote mode. Pair two isolated Workers against the same disposable
// D1 state. All exchanges stop before dispatch to any business service.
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

it.skipIf(!bundles)("compares a public verification key with live authority on a private Worker binding", async () => {
  const { fixture } = await import("../workerd/fixture.js");
  const env = await setup();
  const app = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  await register(env, drive);
  const workspace = await org(env, "acme");
  await installFirstPartyApp(env.auth, env.config, { org: workspace.slug, appId: "drive" }, { headers: env.operator });
  const stack = await fixture(bundles!, env, app, "public");
  try {
    const key = await stack.issue(workspace.member.browser, "acme", ["drive:read"]);
    const db = await stack.db("accounts");
    // Mint a fresh key pair inside workerd instead of relying on the
    // seeded Node issuer to have the same JSON representation.
    await db.exec("delete from jwks");
    const jwks = createLocalJWKSet(await (await stack.send("accounts", ISSUER + "/.well-known/jwks.json")).json() as JSONWebKeySet);
    const keyRow = await db.prepare('select id, "publicKey" from jwks where alg=? and crv=? and "expiresAt" is null')
      .bind("ES256", "P-256").first<{ id: string; publicKey: string }>();
    if (!keyRow || Object.keys(JSON.parse(keyRow.publicKey)).sort().join() !== "crv,kty,x,y") {
      throw Error("Review the Worker issuer's public projection");
    }
    const client = async (mode: Mode) => httpAccounts({
      issuer: ISSUER, clientId: app.clientId, clientSecret: app.clientSecret!,
      requireAccessVersion: true, privateSubjects: true, fetch: await stack.privateIssuer(mode),
    });
    const pair = { read: await client("read"), compare: await client("compare") };
    const signal = () => AbortSignal.timeout(10_000);
    const { access_token: token } = await pair.read.accessKeyToken!(key, signal());
    const [product] = await pair.read.catalog(token, signal(), "drive", workspace);
    if (!product || product.id !== "drive" || !product.tools?.some(t => t.name === "list_files")) {
      throw Error("Missing installed Drive read");
    }
    const permit = await mcpPermit(product);
    const expected = canonicalJson([product]);
    const issued = new Set<string>();
    const catalog = (mode: Mode, app?: string) => pair[mode].catalog(token, signal(), app, workspace);
    const exchange = (mode: Mode) => pair[mode].exchange(token, "drive", signal(), permit, product);
    async function phase(action: "target" | "catalog" | "exchange") {
      const samples: Record<Mode, number[]> = { read: [], compare: [] };
      const deltas = [];
      for (let i = -warmups; i < rounds; i++) {
        const elapsed = { read: 0, compare: 0 };
        for (const mode of i % 2 === 0 ? modes : [...modes].reverse()) {
          const start = performance.now();
          if (action === "exchange") {
            const out = await exchange(mode);
            elapsed[mode] = performance.now() - start;
            const { payload } = await jwtVerify(out.access_token, jwks, {
              issuer: ISSUER, audience: appAudience("drive"), typ: "at+jwt", algorithms: ["ES256"],
            });
            if (payload.sub !== workspace.member.id || payload.scope !== "drive:read" ||
                canonicalJson(payload.admetos_mcp) !== canonicalJson(permit) || !payload.jti || issued.has(payload.jti)) {
              throw Error("Unexpected signed product grant");
            }
            issued.add(payload.jti);
          } else {
            const apps = await catalog(mode, action === "target" ? "drive" : undefined);
            elapsed[mode] = performance.now() - start;
            if (canonicalJson(apps) !== expected) throw Error("Unexpected authority result");
          }
          if (i >= 0) samples[mode].push(elapsed[mode]);
        }
        if (i >= 0) deltas.push(elapsed.read - elapsed.compare);
      }
      return { read: stats(samples.read), compare: stats(samples.compare), saving: stats(deltas),
        faster: deltas.filter(v => v > 0).length };
    }
    const results = { target: await phase("target"), catalog: await phase("catalog"), exchange: await phase("exchange") };
    const n = 2 * (warmups + rounds);
    expect(issued.size).toBe(n);
    const audits = () => db.prepare("select count(*) as n from auditLog where action='token.exchanged'").first<number>("n");
    expect(await audits()).toBe(n);
    // Normal rotation leaves the key published during retention.
    await db.prepare('update jwks set "expiresAt"=? where id=?').bind(new Date().toISOString(), keyRow.id).run();
    for (const mode of modes) expect((await catalog(mode, "drive")).length).toBe(1);
    // Early retirement takes it out of the live JWKS immediately.
    await db.prepare("delete from jwks where id=?").bind(keyRow.id).run();
    for (const mode of modes) {
      await expect(exchange(mode)).rejects.toMatchObject({ code: "invalid_grant" });
      await expect(catalog(mode)).rejects.toMatchObject({ code: "invalid_token" });
    }
    expect(await audits()).toBe(n);
    expect(stack.unexpected).toEqual([]);
    console.log("MCP_ISSUER_COMPARISON " + JSON.stringify({ rounds, warmups, ...results, issued: n, refusals: 4 }));
  } finally {
    await stack.dispose();
    env.sqlite.close();
  }
}, 180_000);
