import { decodeJwt } from "jose";
import { expect, it, vi } from "vitest";
import { MAX_TEAMS_PER_MEMBER, MCP_STATELESS_VERSION } from "@admetos/contracts";
import { installFirstPartyApp } from "../src/clients.js";
import { saveBoundary } from "../src/mcp-boundaries.js";
import { resolveAuthority } from "../src/mcp.js";
import { manifest, register } from "./helpers.js";
import { freshReads } from "./mcp-consent-fixture.js";

const bench = process.env.MCP_CONSENT_BENCH === "1";
const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
const measured = async <T>(f: () => Promise<T>) => {
  const start = performance.now();
  const result = await f();
  return { result, ms: performance.now() - start };
};

// Same client, same actor, identical live rules, two independent OAuth
// authorizations. Timings exclude login and instrumentation. Capture
// SQLite result rows separately, without retaining their contents.
it.each([1, 64])("bounds the issuer lookup for an original %i-read approval", async size => {
  const lines = ["admetos.read-list/v1 person", "agenda_read_note context:read"];
  const products = ["agenda"];
  const w = await freshReads();
  const { env, acme } = w;
  const { owner, id: org } = acme;
  const { auth, sqlite } = env;
  if (size === 64) {
    for (let i = 0; i < MAX_TEAMS_PER_MEMBER; i++) {
      const team = "tem_" + String(i).padStart(26, "0");
      sqlite.prepare("insert into orgTeam values (?,?,?,?,?)").run(team, org, team, 1, 1);
      sqlite.prepare("insert into orgTeamMember values (?,?,?,?)").run(team, org, owner.id, 1);
    }
    for (let i = 0; i < 11; i++) {
      const id = "records-" + String(i).padStart(2, "0");
      products.push(id);
      const tools = Array.from({ length: i ? 1 : 53 }, (_, j) => {
        const name = "record_" + String(j).padStart(3, "0") + "_" + "x".repeat(117);
        lines.push(id + "_" + name + " context:read");
        return { name, effect: "read", access: { scopes: ["context:read"], principals: ["person"] } };
      });
      await register(env, {
        ...(manifest({ id, firstParty: true, scopes: ["openid", "org:read", "context:read"] }) as object),
        mcp: { url: "https://" + id + ".example.org/mcp", protocolVersion: MCP_STATELESS_VERSION, tools },
      });
      await installFirstPartyApp(auth, env.config, { org: "acme", appId: id }, { headers: env.operator });
    }
  }
  const spec = lines.join("\n") + "\n";
  const original = await w.begin("openid context:read");
  const { fields } = await original.preview({ readList: spec });
  const first = await original.finish(await w.send(fields));
  const request = await w.open("openid context:read");
  const edited = request.fields(["context:read"]);
  edited.set("useCurrent", "yes");
  const fresh = await (await request.accept(edited))();
  expect(fresh.status).toBe(200);
  const ids = [decodeJwt(fresh.access!), decodeJwt(first.access!)];
  expect(await w.tools(first.access!)).toHaveLength(size);
  const db = auth.security.db;
  const target = { kind: "client" as const, clientId: w.client_id, userId: owner.id };
  const changes = [false, true];
  for (const changed of changes) {
    if (changed) expect(await saveBoundary(db, org, owner.id, target, 1, { version: 1, mode: "inherit" })).toBe(true);
    const expected = await w.tools(first.access!);
    expect(expected).toHaveLength(size);
    expect(expected).not.toContain("private_note");
    expect(await w.tools(fresh.access!)).toHaveLength(size + Number(changed));
    for (const apps of [undefined, products.slice(0, 6)]) {
      const lookup = (i: number) => resolveAuthority(db, ids[i]!, auth.accessKeyCheck, apps);
      const report = [];
      for (const i of [0, 1]) {
        const statements: { rows: number; bytes: number }[] = [];
        const prepare = sqlite.prepare.bind(sqlite);
        const bound = vi.spyOn(sqlite, "prepare").mockImplementation(q => {
          const statement = prepare(q);
          const execute = statement.all.bind(statement);
          vi.spyOn(statement, "all").mockImplementation((...args: unknown[]) => {
            const rows = execute(...args);
            statements.push({ rows: rows.length, bytes: bytes(rows) });
            return rows;
          });
          return statement;
        });
        try {
          const result = await lookup(i);
          expect(result.access.graph).toBe(changed && i === 0);
          if (apps) {
            expect(result.products).toHaveLength(apps.length);
            const tools = result.products!.find(a => a.id === "agenda")!.tools.map(t => t.name).sort();
            expect(tools).toEqual(changed && i === 0 ? ["private_note", "read_note"] : ["read_note"]);
          }
        } finally { bound.mockRestore(); }
        expect(statements).toHaveLength(1);
        report.push(statements[0]!);
      }
      if (bench) {
        const rows: number[][] = [];
        for (let i = -24; i < 160; i++) {
          const pair: number[] = [];
          for (const n of (i & 1 ? [1, 0] : [0, 1])) pair[n] = Math.round((await measured(() => lookup(n))).ms * 1000);
          if (i >= 0) rows.push(pair);
        }
        console.log("MCP_READ_COST " + JSON.stringify({ size, changed, products: apps?.length ?? 0, report, rows }));
      }
    }
  }
  sqlite.close();
}, 60_000);
