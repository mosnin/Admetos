import { DatabaseSync } from "node:sqlite";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { expect, it } from "vitest";
import { z } from "zod";
import { mcpListCatalog, mcpPermit, MCP_STATELESS_VERSION } from "@admetos/contracts";
import { appAudience } from "@admetos/sdk/auth";
import { createMcpProduct, defineMcpCatalog, defineMcpTool, type McpPrincipal } from "@admetos/sdk/mcp";
import { statelessParams } from "@admetos/sdk/mcp-wire";

const app = "records";
const scope = "context:read";
const issuer = "https://accounts.example.invalid";
const url = "https://records.example.invalid/mcp";
const org = { id: "org_12345678", slug: "acme", name: "Acme", role: "member" };
const subject = "usr_example1";
const measure = process.env.MCP_BENCH === "1";
const pair = await generateKeyPair("ES256");
const jwks = createLocalJWKSet({ keys: [{ ...await exportJWK(pair.publicKey), alg: "ES256", kid: "local" }] });

for (const size of [202, 500]) {
  it("checks each entry across " + size + " declarations with one live membership read per page", async () => {
    const input = z.strictObject({ id: z.string() });
    const output = z.strictObject({ title: z.string() });
    const catalog = defineMcpCatalog(app, url, Array.from({ length: size }, (_, i) =>
      defineMcpTool({
        description: "Read the title of one authorized record", input, output,
        policy: { name: "read." + String(i).padStart(3, "0"), effect: "read", output: "untrusted",
          access: { principals: ["person"], scopes: [scope] } },
        async execute(): Promise<never> { throw Error("Discovery cannot execute a tool"); },
      })));
    const permit = await mcpPermit({ id: app, mcp: url, scopes: [scope], tools: catalog.mcp.tools, protocolVersion: MCP_STATELESS_VERSION });
    const names = catalog.mcp.tools.map(t => t.name);
    const selection = await mcpListCatalog(app, names).issue(names);
    const token = await new SignJWT({ org, client_id: "client", scope, admetos_mcp: permit, admetos_mcp_selection: selection })
      .setProtectedHeader({ alg: "ES256", kid: "local", typ: "at+jwt" })
      .setSubject(subject).setAudience(appAudience(app)).setIssuer(issuer).setJti(crypto.randomUUID())
      .setIssuedAt().setExpirationTime("300s").sign(pair.privateKey);
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(`create table members (org text, kind text, actor text, capability text,
        primary key(org,kind,actor)) without rowid;
        with recursive n(i) as (values(1) union all select i+1 from n where i<10000)
        insert into members select 'org_'||i, 'person', 'usr_'||i, 'none' from n;`);
      db.prepare("insert into members values (?, 'person', ?, 'read')").run(org.id, subject);
      const lookup = db.prepare("select capability from members where org=? and kind=? and actor=?");
      let reads = 0, checks = 0;
      async function load(p: McpPrincipal) {
        reads++;
        return lookup.get(p.org.id, p.kind, p.id)?.capability;
      }
      function allowed(capability: unknown, name: string) {
        checks++;
        return capability === "read" && name.startsWith("read.");
      }
      const base = { catalog, issuer, jwks, version: "1" };
      const perTool = createMcpProduct({ ...base, async authorize(p, { tool }) {
        return allowed(await load(p), tool.name);
      } });
      const perPage = createMcpProduct({ ...base, async loadAuthorization(p) {
        const value = await load(p);
        return ({ tool }) => allowed(value, tool.name);
      } });
      async function run(server: typeof perTool) {
        const pages: string[] = [];
        let cursor: string | undefined;
        reads = checks = 0;
        const start = performance.now();
        do {
          const res = await server.fetch(new Request(url, {
            method: "POST", headers: { "content-type": "application/json", "mcp-protocol-version": MCP_STATELESS_VERSION,
              "mcp-method": "tools/list", authorization: "Bearer " + token },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: statelessParams({ cursor }) }),
          }));
          const text = await res.text();
          if (res.status !== 200 || pages.length >= 5) throw Error("Unexpected page " + res.status);
          pages.push(text);
          cursor = JSON.parse(text).result.nextCursor;
        } while (cursor);
        return { elapsed: performance.now() - start, pages, reads, checks };
      }
      const trials = measure ? 40 : 1;
      const warm = measure ? 5 : 0;
      const direct: number[] = [], loaded: number[] = [];
      const pages = Math.ceil(size / 100);
      // Eight at a time until at least one more than 100 is authorized.
      const decisions = Array.from({ length: pages }, (_, i) => Math.min(size - i * 100, 104)).reduce((a, b) => a + b);
      let bytes = 0;
      for (let i = -warm; i < trials; i++) {
        const reverse = i % 2 !== 0;
        const first = await run(reverse ? perPage : perTool);
        const second = await run(reverse ? perTool : perPage);
        const [a, b] = reverse ? [second, first] : [first, second];
        expect([a.reads, b.reads, a.checks, b.checks]).toEqual([decisions, pages, decisions, decisions]);
        expect(b.pages).toEqual(a.pages);
        if (i === 0) {
          expect(a.pages.flatMap(page => JSON.parse(page).result.tools.map((t: { name: string }) => t.name)))
            .toEqual(catalog.mcp.tools.map(t => t.name));
          bytes = a.pages.reduce((n, s) => n + new TextEncoder().encode(s).length, 0);
        }
        if (i >= 0) { direct.push(a.elapsed); loaded.push(b.elapsed); }
      }
      db.prepare("delete from members where org=? and actor=?").run(org.id, subject);
      for (const server of [perTool, perPage]) {
        const revoked = await run(server);
        expect(revoked.pages).toHaveLength(1);
        expect(JSON.parse(revoked.pages[0]!).result.tools).toEqual([]);
        expect(revoked.reads).toBe(server === perTool ? size : 1);
      }
      if (measure) {
        function timing(xs: number[]) {
          xs.sort((a,b) => a-b);
          const rank = (q: number) => +xs[Math.ceil(q * xs.length) - 1]!.toFixed(3);
          return { p50: rank(0.5), p95: rank(0.95) };
        }
        console.log(JSON.stringify({ size, trials, bytes, pages, decisions, perTool: timing(direct), perPage: timing(loaded) }));
      }
    } finally {
      db.close();
    }
  }, 60_000);
}
