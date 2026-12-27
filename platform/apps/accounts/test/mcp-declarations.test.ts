import { describe, expect, it } from "vitest";
import {
  AGENT_ROLE, MCP_STATELESS_VERSION, canonicalJson, effectiveTools, mcpAccess, mcpBinding,
  type ToolPolicyDeclaration,
} from "@admetos/contracts";
import { declarationReader } from "../src/mcp-declarations.js";
import { mcpCatalog, productsFor } from "../src/mcp-directory.js";
import { appRecord, pinned } from "../src/installations.js";
import { type Subject } from "../src/mcp.js";
import { org, setup } from "./helpers.js";

const scope = "context:read";
const tools = (length = 8): ToolPolicyDeclaration[] => Array.from({ length }, (_, i) => ({
  name: "list_" + i, access: { scopes: [scope], principals: ["person", "agent"] },
  effect: "read", output: "untrusted",
}));
function row(appId = "notes", list = tools()) {
  const meta = {
    appId, firstParty: true, agentScopes: [scope], mcpUrl: "https://" + appId + ".example.org/mcp",
    mcpProtocolVersion: MCP_STATELESS_VERSION, mcpTools: list,
  };
  return { appId, metadata: JSON.stringify({ admetos: meta }), tools: JSON.stringify(list) };
}
type Source = Parameters<ReturnType<typeof declarationReader>>[0];

/** Previous path, including the independent parser for installation pins. */
function reference(input: Source) {
  const app = appRecord({ clientId: "fixture", metadata: input.metadata }, input.appId);
  if (!app?.mcpUrl) return;
  const names = new Set(app.mcpTools?.map(t => t.name));
  return {
    mcpUrl: app.mcpUrl, mcpProtocolVersion: app.mcpProtocolVersion,
    agentScopes: app.agentScopes ?? [],
    registeredNames: (app.mcpTools ?? []).map(t => t.name),
    tools: effectiveTools((pinned(input.tools) ?? []).filter(t => names.has(t.name)), app.mcpTools ?? []),
  };
}

describe("reusing only validated public declarations", () => {
  it("matches independent registration and pin decoders for all ordered changes and restorations", () => {
    const base = row();
    const current = JSON.parse(base.metadata).admetos;
    const varied = tools();
    varied[0] = { ...varied[0]!, access: { scopes: ["context:write"], principals: ["agent"] }, effect: "write" };
    const states = [
      base, row("notes", varied), row("notes", tools(7)), row("notes", tools(9)),
      ...[null, "{", "null", "[]", JSON.stringify([{}, ...tools(2)]), JSON.stringify(varied)]
        .map(value => ({ ...base, tools: value })),
      ...[null, "{", "[]", JSON.stringify({ admetos: { ...current, appId: "unexpected" } }),
          JSON.stringify({ admetos: { ...current, mcpTools: varied } }),
          JSON.stringify({ admetos: { ...current, agentScopes: [] } }),
          JSON.stringify({ admetos: { ...current, mcpUrl: "https://notes.example.org/another" } }),
          JSON.stringify({ admetos: { ...current, mcpTools: [{}] } })]
        .map(metadata => ({ ...base, metadata })),
    ];
    const expected = states.map(reference);
    const read = declarationReader();
    for (const [i, initial] of states.entries()) for (const [j, next] of states.entries()) {
      expect(read(initial)).toEqual(expected[i]);
      expect(read(next)).toEqual(expected[j]);
      expect(read(initial)).toEqual(expected[i]);
    }
  });

  it("keeps reused values immutable, skips noncanonical data, unknown fields and third-party rows", () => {
    const base = row();
    const read = declarationReader();
    const answer = read(base)!;
    expect(read(base)).toBe(answer);
    expect(() => answer.tools.splice(0,1)).toThrow();
    expect(() => answer.tools[0]!.access!.principals.pop()).toThrow();
    expect(() => answer.agentScopes.pop()).toThrow();
    const registered = JSON.parse(base.metadata);
    const current = registered.admetos;
    for (const metadata of [
      " " + base.metadata, JSON.stringify({ ...registered, extension: "private" }),
      ...[{ firstParty: false }, { mcpProtocolVersion: undefined }, { extension: "private" }]
        .map(fields => JSON.stringify({ admetos: { ...current, ...fields } })),
    ]) {
      const source = { ...base, metadata };
      expect(read(source)).toEqual(reference(source));
      expect(read(source)).not.toBe(read(source));
    }
    expect(read(base)).toBe(answer);
    for (const source of [row("tiny", tools(2)), { ...base, tools: base.tools + " " }, { ...base, tools: null }]) {
      expect(read(source)).not.toBe(read(source));
    }
  });

  it("evicts by installed source payload, product and declared tool count independently", () => {
    const first = row("alpha");
    const second = row("bravo");
    const charge = 2 * (first.metadata.length + first.tools.length);
    const tiny = declarationReader(charge - 1);
    expect(tiny(first)).not.toBe(tiny(first));
    const room = declarationReader(charge);
    const a = room(first);
    expect(room(first)).toBe(a);
    room(second);
    expect(room(first)).not.toBe(a);
    for (const [size, limit] of [[8, 32], [500, 4]] as const) {
      const read = declarationReader();
      const item = row("alpha", tools(size));
      const old = read(item);
      expect(read(item)).toBe(old);
      for (let i = 1; i < limit; i++) read(row("test-" + i, tools(size)));
      expect(read(item)).toBe(old);
      read(row("overflow", tools(size)));
      expect(read(item)).not.toBe(old);
    }
  });

  it("reuses the declaration across tenants while reevaluating every live installation, subject, boundary and registration", async () => {
    const env = await setup();
    const a = await org(env, "alpha");
    const b = await org(env, "bravo");
    const db = env.auth.security.db;
    const sql = env.sqlite;
    const src = row();
    const scopes = JSON.stringify([scope]);
    sql.prepare(`insert into "oauthClient"
      ("id","clientId","softwareId","applicationType","redirectUris","name","metadata","scopes","disabled")
      values ('app','cl-notes','notes','web','[]','Notes',?,?,0)`).run(src.metadata, scopes);
    const url = JSON.parse(src.metadata).admetos.mcpUrl;
    const grant = (agents: string[]) => canonicalJson({ v: 1, agents, url, protocolVersion: MCP_STATELESS_VERSION });
    const add = sql.prepare(`insert into "appInstallation"
      ("id","organizationId","appId","scopes","status","installedBy","createdAt","updatedAt","tools","mcpGrant")
      values (?,?,'notes',?,'active',?,?,?,?,?)`);
    add.run("a", a.id, scopes, a.owner.id, 1, 1, src.tools, grant([scope]));
    add.run("b", b.id, scopes, b.owner.id, 1, 1, src.tools, grant([]));
    const subject = (org: typeof a, agent: boolean): Subject => {
      const base = { clientId: "cl-test", exp: 2_000_000_000, scopes: [scope] };
      const tenant = { id: org.id, slug: org.slug, name: org.slug };
      return agent ? { ...base, kind: "agent", agentId: "agt_testagent1", app: "govern", name: "Assistant",
        org: { ...tenant, role: AGENT_ROLE } } : { ...base, kind: "person", userId: org.owner.id,
        org: { ...tenant, role: "owner" } };
    };
    const one = subject(a,true);
    const two = subject(b,true);
    const get = (who: Subject, access = mcpAccess([])) => mcpCatalog(db, who, access, "notes");
    const installed = (await productsFor(db, a.id, "notes"))[0]!;
    expect(installed.tools).toBe((await productsFor(db, b.id, "notes"))[0]!.tools);
    const selected = mcpAccess([{ mode: "custom", version: 1, graph: false, apps: [
      { app: "notes", scopes: [scope], binding: await mcpBinding(installed), tools: ["list_1"] },
    ] }]);
    expect((await get(one))[0]?.tools).toHaveLength(8);
    expect(await get(two)).toEqual([]);
    expect((await get(subject(b,false)))[0]?.tools).toHaveLength(8);
    expect((await get(one, selected))[0]?.tools.map(t => t.name)).toEqual(["list_1"]);
    expect(await get(one, mcpAccess([{ mode: "off", version: 1 }]))).toEqual([]);
    expect(await get({ ...one, scopes: [] })).toEqual([]);
    sql.prepare(`update "appInstallation" set "mcpGrant" = ? where id = 'a'`).run(grant([]));
    expect(await get(one)).toEqual([]);
    sql.prepare(`update "appInstallation" set "mcpGrant" = ? where id = 'a'`).run(grant([scope]));
    expect(await get(one)).toHaveLength(1);
    sql.exec(`update "appInstallation" set scopes = '[]' where id = 'a'`);
    expect(await get(one)).toEqual([]);
    sql.prepare(`update "appInstallation" set scopes = ?, tools = ? where id = 'a'`).run(scopes, JSON.stringify(tools(1)));
    expect((await get(one))[0]?.tools).toHaveLength(1);
    expect(await get(one, selected)).toEqual([]);
    sql.prepare(`update "appInstallation" set tools = ? where id = 'a'`).run(src.tools);
    expect(await get(one, selected)).toHaveLength(1);
    const policies = tools();
    policies[1]!.access!.personRoles = ["owner"];
    const managers = row("notes", policies);
    // Registration tightens an existing installation. Keep the agent
    // branch and require a fresh binding, even in a warm reader.
    sql.prepare(`update "oauthClient" set metadata = ? where id = 'app'`).run(managers.metadata);
    expect(await get(one, selected)).toEqual([]);
    expect((await get(one))[0]!.tools).toHaveLength(8);
    const person = subject(a, false);
    expect((await get(person))[0]!.tools).toHaveLength(8);
    const restricted = await get({ ...person, org: { ...person.org, role: "admin" } });
    expect(restricted[0]!.tools).toHaveLength(7);
    expect(restricted[0]!.tools.some(t => t.name === "list_1")).toBe(false);
    // With the restrictive installation pinned, removing the role on
    // registration cannot silently expose that tool to another role.
    sql.prepare(`update "appInstallation" set tools = ? where id = 'a'`).run(managers.tools);
    const cached = (await productsFor(db, a.id, "notes"))[0]!;
    expect(() => cached.tools[1]!.access!.personRoles!.pop()).toThrow();
    sql.prepare(`update "oauthClient" set metadata = ? where id = 'app'`).run(src.metadata);
    expect((await get({ ...person, org: { ...person.org, role: "member" } }))[0]!.tools).toHaveLength(7);
    sql.prepare(`update "appInstallation" set tools = ? where id = 'a'`).run(src.tools);
    expect(await get(one, selected)).toHaveLength(1);
    sql.exec(`update "oauthClient" set disabled = 1`);
    expect(await get(one)).toEqual([]);
    sql.exec(`update "oauthClient" set disabled = 0, scopes = '[]' where id = 'app'`);
    expect(await get(one)).toEqual([]);
    sql.prepare(`update "oauthClient" set scopes = ?, metadata = ? where id = 'app'`).run(scopes, row("notes", tools(7)).metadata);
    expect((await get(one))[0]?.tools).toHaveLength(7);
    expect(await get(one, selected)).toEqual([]);
    sql.exec(`update "appInstallation" set status = 'removed' where id = 'a'`);
    expect(await get(one)).toEqual([]);
  }, 15_000);
});
