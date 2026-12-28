import { decodeJwt } from "jose";
import { expect, it, vi } from "vitest";
import * as registry from "../src/mcp-registration.js";
import { MAX_TEAMS_PER_MEMBER, MCP_STATELESS_VERSION, type McpClientRules } from "@admetos/contracts";
import { installFirstPartyApp } from "../src/clients.js";
import { inspectLimits, saveBoundary } from "../src/mcp-boundaries.js";
import { consentState, liveMembership } from "../src/mcp-identity.js";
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

it("shares only an identical verified OAuth approval while retaining the current client revision", async () => {
  const w = await freshReads();
  const { auth, sqlite } = w.env;
  const { owner: { id: userId }, id: org } = w.acme;
  const clientId = w.client_id;
  const { preview, finish } = await w.begin();
  const access = (await finish(await w.send((await preview()).fields))).access!;
  const grant = decodeJwt(access).mcpGrant as string;
  const db = auth.security.db;
  const read = async () => (await consentState(db, org, userId, clientId, undefined, undefined, grant))!;
  const first = await read();
  const subject = { kind: "person" as const, userId, clientId, org: liveMembership(org, first.identity)! };
  const limits = first.limits;
  const client = limits.selections.find(r => r.selector !== null)!;
  expect(client.boundary).toBe(1);
  const selected = inspectLimits(subject, limits);
  expect(selected.layers.at(-1)?.boundary).toBe(limits.firstReads);
  expect(selected.layers.at(-1)?.revision).toBe(1);
  const reject = (snapshot: typeof limits) => expect(() => inspectLimits(subject, snapshot)).toThrow("snapshot");
  reject({ ...limits, firstReads: undefined });
  for (const changed of [
    { boundary: null }, { ruleRevision: null }, { ruleRevision: -1 }, { selector: "other" },
    { boundary: 2 }, { boundary: false },
  ]) {
    const selections = limits.selections.map(r => r === client ? { ...r, ...changed } : r);
    reject({ ...limits, selections } as typeof limits);
  }
  for (const parent of limits.selections.filter(r => r !== client)) {
    const selections = limits.selections.map(r => r === parent
      ? { ...client, selector: parent.target, target: parent.target } : r);
    reject({ ...limits, selections });
  }
  const target = { kind: "client" as const, userId, clientId };
  expect(await saveBoundary(db, org, userId, target, 1, { mode: "inherit", version: 1 })).toBe(true);
  const separate = (await read()).limits;
  expect(separate.selections.find(r => r.selector)?.boundary).toBeTypeOf("string");
  expect(inspectLimits(subject, separate).access.graph).toBe(false);
  expect(await saveBoundary(db, org, userId, target, 2, limits.firstReads!)).toBe(true);
  const same = (await read()).limits;
  const live = inspectLimits(subject, same).layers.at(-1)!;
  expect(live.revision).toBe(3);
  expect(live.boundary).toBe(same.firstReads);
  // Distinct byte sequences stay separate even if JSON semantics agree.
  sqlite.exec(`update mcpBoundary set boundary=' '||boundary where kind='client'`);
  const variant = (await read()).limits;
  expect(variant.selections.find(r => r.selector)?.boundary).toBeTypeOf("string");
  const restored = inspectLimits(subject, variant).layers.at(-1)!;
  expect(restored.boundary).toEqual(variant.firstReads);
  expect(restored.boundary).not.toBe(variant.firstReads);
  expect(await w.tools(access)).toEqual(["read_note"]);
  sqlite.close();
});

it("does callback fingerprint work exactly when a decoded client policy is present", async () => {
  const w = await freshReads();
  const { auth, sqlite } = w.env;
  const { owner: { id: userId }, id: org } = w.acme;
  const { preview, finish } = await w.begin();
  const first = await finish(await w.send((await preview()).fields));
  const next = await w.open("openid context:read");
  const fields = next.fields(["context:read"]);
  fields.set("useCurrent", "yes");
  const later = await (await next.accept(fields))();
  const db = auth.security.db;
  const snapshot = (await consentState(db, org, userId, w.client_id, undefined, undefined,
    decodeJwt(first.access!).mcpGrant as string))!;
  const pin = (await registry.registration(snapshot.identity))!.pin;
  const actors = [first, later].map(issue => decodeJwt(issue.access!));
  const spy = vi.spyOn(registry, "registration");
  try {
    const request = async (expected: boolean, registered: boolean) => {
      for (const actor of actors) {
        spy.mockClear();
        const result = await resolveAuthority(db, actor, auth.accessKeyCheck, ["agenda"]);
        expect(spy).toHaveBeenCalledTimes(Number(registered));
        expect(result.subject.kind === "person" && result.subject.registration).toEqual(registered ? pin : undefined);
        expect(result.products?.map(p => p.id)).toEqual(expected ? ["agenda"] : []);
      }
    };
    let revision = 0;
    const change = async (clients?: McpClientRules) => {
      expect(await saveBoundary(db, org, userId, { kind: "workspace" }, revision++,
        { version: 1, mode: "inherit", requireSelection: true, ...(clients && { clients }) })).toBe(true);
    };
    const rules: McpClientRules = { oauth: "approved", approved: [pin], keys: false, agents: false, specialists: false };
    await request(true, false);
    await change();
    await request(true, false);
    for (const [clients, allow] of [
      [rules, true],
      [{ ...rules, approved: [] }, false],
      [{ ...rules, approved: [{ ...pin, binding: "sha256:" + "0".repeat(64) }] }, false],
      [{ ...rules, oauth: "all", requireDpop: true }, false],
      [{ ...rules, oauth: "all" }, true],
    ] satisfies [McpClientRules, boolean][]) {
      await change(clients);
      await request(allow, true);
    }
    await change();
    await request(true, false);
    sqlite.exec(`update mcpBoundary set boundary='{"version":9,"mode":"inherit"}' where kind='workspace'`);
    for (const actor of actors) await expect(resolveAuthority(db, actor)).rejects.toThrow();
  } finally {
    spy.mockRestore();
    sqlite.close();
  }
});
