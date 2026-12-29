import { expect, it, vi } from "vitest";
import { MCP_AUDIENCE, mcpFixedReadInputs } from "@admetos/contracts";
import { saveBoundary } from "../src/mcp-boundaries.js";
import { auditPage } from "../src/pages.js";
import { Browser, tokenRequest } from "./helpers.js";
import { agent, world } from "./mcp-agent-fixture.js";

const path = "/mcp-safety";
const target = "agent:" + agent.id;
const query = "?org=acme&target=" + target;
const form = (revision: number, agentReads: string) =>
  ({ step: "review", org: "acme", target, revision: String(revision), agentReads });

async function review(browser: Browser, revision: number, rule: string, relax = false) {
  const request = form(revision, rule);
  const res = await browser.post(path, request);
  const html = await res.text();
  expect(res.status, html.slice(-430)).toBe(200);
  expect(res.headers.get("cache-control")).toContain("no-store");
  expect(html).not.toContain("<script");
  expect(html).toContain("Combined credential rule after saving");
  const fields = Object.fromEntries([...html.matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)].map(m => [m[1]!, m[2]!]));
  expect(fields).toEqual({ ...request, step: "apply", proof: expect.any(String), until: expect.any(String) });
  expect(html.includes('name="resume"')).toBe(relax);
  return fields;
}

it("limits one named agent, checks live and future grants and keeps credentials out of the review", async () => {
  const { env, acme, form: original, govern, mint, catalog } = await world();
  const { admetos_reads: _, ...general } = original;
  const broad = (await tokenRequest(env, govern, new URLSearchParams({ ...general, resource: MCP_AUDIENCE }))).json.access_token as string;
  const other = { agent_id: "agt_live_mcp76543", agent_name: "Second bot" };
  const exact = { admetos_inputs: JSON.stringify(await mcpFixedReadInputs('{"notes_summary":{}}', ["notes_summary"], crypto.randomUUID())) };
  const single = { ...exact, admetos_once_per_tool: "1" };
  const runs = [broad, ...await Promise.all([{}, exact, single, other].map(async variant =>
    (await mint(variant)).json.access_token as string))];
  const visible = () => Promise.all(runs.map(async token => {
    const response = await catalog(token);
    expect(response.status).toBe(200);
    return ((await response.json()) as { apps: unknown[] }).apps.length > 0;
  }));
  const { browser } = acme.owner;
  const send = (data: Record<string, string>) => browser.post(path, data);
  const page = (name: string) => browser.fetch(name + query).then(r => r.text());
  const ui = await page(path);
  expect(ui).toContain("Combined credential rule · Allow general agent access");
  expect(ui).toContain('id="agent-credentials"');
  expect(ui).toContain('name="agentReads" value="once"');
  expect((await acme.member.browser.post(path, form(0, "once"))).status).toBe(404);
  expect((await send({ ...form(0, "once"), target: "workspace" })).status).toBe(409);
  for (const rule of ["", "off", "Once", "inherit", "any"]) expect((await send(form(0, rule))).status).toBe(409);
  expect((await send({ ...form(0, "once"), safety: "paused" })).status).toBe(409);
  const apply = await review(browser, 0, "once");
  expect((await send({ ...apply, agentReads: "fixed" })).status).toBe(409);
  expect((await send({ ...apply, target: "agent:" + other.agent_id })).status).toBe(409);
  const second = new Browser(env);
  expect((await second.post("/login/password", { email: acme.owner.email, password: "correct horse battery" })).status).toBe(303);
  expect((await second.post(path, apply)).status).toBe(409);
  expect(await visible()).toEqual([true, true, true, true, true]);
  expect((await send(apply)).status).toBe(200);
  expect((await send(apply)).status).toBe(409);
  expect(await visible()).toEqual([false, false, false, true, true]);
  expect((await mint()).status).toBe(400);
  expect((await mint(exact)).status).toBe(400);
  expect((await mint(single)).status).toBe(200);
  expect((await mint(other)).status).toBe(200);
  const active = await page("/mcp-permissions/current");
  expect(active).toContain("one ticket per tool");
  expect(active).toContain("notes_summary");
  expect(active).not.toContain("notes_save");
  const editor = await page("/mcp-permissions");
  expect(editor).toContain("Agent credentials · Require one ticket per tool");
  expect(editor).toContain("#agent-credentials");
  const ease = await review(browser, 1, "fixed", true);
  expect((await send(ease)).status).toBe(409);
  expect((await send({ ...ease, resume: "yes" })).status).toBe(200);
  expect(await visible()).toEqual([false, false, true, true, true]);
  expect((await send({ ...await review(browser, 2, "selected", true), resume: "yes" })).status).toBe(200);
  expect(await visible()).toEqual([false, true, true, true, true]);
  expect((await send({ ...await review(browser, 3, "inherit", true), resume: "yes" })).status).toBe(200);
  expect(await visible()).toEqual([true, true, true, true, true]);
  const { entries } = await env.auth.security.audit.forWorkspace(acme.id);
  const html = await auditPage({ org: { name: "Acme", slug: "acme" }, entries, names: new Map() }).text();
  expect(html).toContain("Agent credentials · Selected reads → Workspace rule");
  expect(html).toContain("Agent credentials · Workspace rule → One ticket per tool");
  expect(html).toContain("Agent read token requested · Agent · " + agent.id.slice(-6));
  expect(html).toContain("Govern");
  expect(html).not.toContain(agent.id);
  for (const secret of [...runs, exact.admetos_inputs, other.agent_id]) {
    expect(html).not.toContain(secret);
    expect(active).not.toContain(secret);
  }
});

it("keeps the stricter rule through ordinary edits, workspace changes and failures to record a relaxation", async () => {
  const { env, acme, mint } = await world();
  const { browser, id } = acme.owner;
  const db = env.sqlite;
  const store = env.auth.security.db;
  const who = { kind: "agent", agentId: agent.id } as const;
  const post = (data: Record<string, string>) => browser.post(path, data);
  const current = () => db.prepare(`select revision,agentReadRevision as marker,json_extract(boundary,'$.mode') as mode,
    json_extract(boundary,'$.agentReads') as policy from mcpBoundary where kind='agent'`).get();
  const exact = { admetos_inputs: JSON.stringify(await mcpFixedReadInputs('{"notes_summary":{}}', ["notes_summary"], crypto.randomUUID())) };
  const single = { ...exact, admetos_once_per_tool: "1" };
  expect((await mint()).status).toBe(200);
  const draft = await review(browser, 0, "fixed");
  // A workspace change invalidates a named-agent review even if the
  // named agent's revision and current tool choices did not change.
  const workspace = async (revision: number, agents: string) => {
    const settings = { org: "acme", list: "connected", intent: "preview", action: "settings", oauth: "all",
      dpop: "off", keys: "on", specialists: "on", agents, agentPolicy: "1", revision: String(revision) };
    const response = await browser.post("/mcp-clients", settings);
    expect(response.status).toBe(200);
    const confirmation = /name="confirmation" value="(v3\.[0-9]+\.[^"]+)"/.exec(await response.text())![1]!;
    expect((await browser.post("/mcp-clients", { ...settings, confirmation, intent: "save" })).status).toBe(200);
  };
  await workspace(0, "once");
  expect((await post(draft)).status).toBe(409);
  expect(current()).toBeUndefined();
  expect((await post(await review(browser, 0, "fixed"))).status).toBe(200);
  const config = await (await browser.fetch(path + query)).text();
  expect(config).toContain("This agent · Require exact read inputs");
  expect(config).toContain("Combined credential rule · Require one ticket per tool");
  expect((await mint(exact)).status).toBe(400);
  expect((await mint(single)).status).toBe(200);
  expect(current()).toEqual({ revision: 1, marker: 1, mode: "inherit", policy: "fixed" });
  const resume = await review(browser, 1, "inherit", true);
  expect((await post(resume)).status).toBe(409);
  db.exec(`create temp trigger missAudit before insert on auditLog when new.action='mcp_permissions.changed'
    begin select raise(ignore); end;`);
  expect((await post({ ...resume, resume: "yes" })).status).toBe(503);
  db.exec("drop trigger missAudit");
  expect(current()).toEqual({ revision: 1, marker: 1, mode: "inherit", policy: "fixed" });
  expect(await saveBoundary(store, acme.id, id, who, 1, { mode: "off", version: 1 })).toBe(false);
  const edit = (preset: string, revision: string) =>
    browser.post("/mcp-permissions", { preset, target, org: "acme", revision });
  expect((await edit("off", "1")).status).toBe(200);
  expect((await mint(single)).status).toBe(400);
  expect(current()).toEqual({ revision: 2, marker: 1, mode: "off", policy: "fixed" });
  expect((await edit("inherit", "2")).status).toBe(200);
  expect(current()).toEqual({ revision: 3, marker: 1, mode: "inherit", policy: "fixed" });
  await workspace(1, "selected");
  expect((await mint()).status).toBe(400);
  expect((await mint(exact)).status).toBe(200);
  expect((await browser.fetch("/mcp-permissions/current" + query)).status).toBe(200);
  const remove = await review(browser, 3, "inherit", true);
  db.exec("update agentPrincipal set name='Renamed' where status='active'");
  expect((await post({ ...remove, resume: "yes" })).status).toBe(409);
  expect(current()).toEqual({ revision: 3, marker: 1, mode: "inherit", policy: "fixed" });
  const route = "/mcp-permissions";
  const settings = await (await browser.fetch(route + query)).text();
  const binding = /name="seen\.notes" value="([^"]+)"/.exec(settings)?.[1]!;
  expect(binding).toBeTruthy();
  const list = "admetos.read-list/v1 agent\nnotes_summary context:read\n";
  const select = { org: "acme", target, revision: "3" };
  const plan = await browser.post(route, { ...select, intent: "read-list", "seen.notes": binding, readList: list });
  expect(plan.status).toBe(200);
  expect(await plan.text()).toContain("Agent credentials · Require exact read inputs");
  const narrow = await browser.post(route, { ...select, preset: "custom", "binding.notes": binding,
    tool: "notes_summary", scope: "notes/context:read" });
  expect(narrow.status).toBe(200);
  expect(await narrow.text()).toContain(list + "</textarea>");
  expect(current()).toEqual({ revision: 4, marker: 1, mode: "custom", policy: "fixed" });
  expect((await mint()).status).toBe(400);
  expect((await mint(exact)).status).toBe(200);
});

it("requires a reviewed revision for a named requirement and keeps workspace deletion available", async () => {
  const { env, acme, mint } = await world();
  const db = env.sqlite;
  expect((await mint()).status).toBe(200);
  const view = await review(acme.owner.browser, 0, "once");
  expect((await acme.owner.browser.post(path, view)).status).toBe(200);
  db.exec("pragma recursive_triggers=off");
  const patch = (fields: string) => db.exec("update mcpBoundary set revision=revision+1," + fields + " where kind='agent'");
  for (const value of ["null", "'other'", "1", "json('true')"]) {
    expect(() => patch("boundary=json_set(boundary,'$.agentReads'," + value + ")")).toThrow("invalid agent rule");
  }
  expect(() => patch("boundary=json_remove(boundary,'$.agentReads')")).toThrow("agent edit required");
  expect(() => patch("boundary=json_set(boundary,'$.agentReads','fixed'),agentReadRevision=revision+1")).toThrow("agent edit required");
  expect(() => patch("agentReadRevision=revision+1")).toThrow("unexpected agent revision");
  expect(() => patch("selector='changed'")).toThrow("immutable permission target");
  expect(() => db.exec("delete from mcpBoundary where kind='agent'")).toThrow("agent edit required");
  expect(() => db.exec(`insert or replace into mcpBoundary(organizationId,selector,kind,revision,boundary,updatedAt,updatedBy)
    select organizationId,selector,kind,1,json_remove(boundary,'$.agentReads'),updatedAt,updatedBy
    from mcpBoundary where kind='agent'`)).toThrow("agent edit required");
  const forged = () => db.prepare(`insert into mcpBoundary(organizationId,selector,kind,revision,boundary,updatedAt,updatedBy)
    values (?, '["workspace"]', 'workspace', 1, '{"version":1,"mode":"inherit","agentReads":"once"}',1,?)`)
    .run(acme.id, acme.owner.id);
  expect(forged).toThrow("invalid agent rule");
  const retained = () => db.prepare("select json_extract(boundary,'$.agentReads') from mcpBoundary where kind='agent'").pluck().get();
  expect(retained()).toBe("once");
  db.prepare("delete from organization where id=?").run(acme.id);
  expect(retained()).toBeUndefined();
});

it.runIf(process.env.MCP_AGENT_REQUIREMENT_WRITE === "1")("checks every subset of changes during the last agent policy write", async () => {
  const { acme, env, mint } = await world();
  const { browser, id: actor } = acme.owner;
  const db = env.sqlite;
  expect((await mint()).status).toBe(200);
  expect(await saveBoundary(env.auth.security.db, acme.id, actor, { kind: "workspace" }, 0, { version: 1, mode: "inherit" })).toBe(true);
  expect((await browser.post(path, await review(browser, 0, "once"))).status).toBe(200);
  const release = await review(browser, 1, "inherit", true);
  const captured: { query: string; args: unknown[] }[] = [];
  const prepare = db.prepare.bind(db);
  const spy = vi.spyOn(db, "prepare").mockImplementation(query => {
    const statement = prepare(query);
    if (query.includes('insert into "mcpBoundary"')) vi.spyOn(statement, "all").mockImplementation((...args: unknown[]) => {
      captured.push({ query, args: args.flat() });
      return [];
    });
    return statement;
  });
  try {
    expect((await browser.post(path, { ...release, resume: "yes" })).status).toBe(409);
    expect(captured).toHaveLength(1);
  } finally { spy.mockRestore(); }
  const { query, args } = captured[0]!;
  const expiry = args.indexOf(Number(release.until));
  expect(expiry).toBeGreaterThan(0);
  const late = args.map((v, i) => i === expiry ? 1 : v);
  db.exec(`create temp table skipped(id integer);
    create temp trigger skip before insert on auditLog when new.action='mcp_permissions.changed'
      and exists(select 1 from skipped) begin select raise(ignore); end;`);
  const run = (query: string, ...values: string[]) => {
    const stmt = db.prepare(query);
    return () => stmt.run(...values);
  };
  const effects = {
    role: run("update member set role='member' where userId=? and organizationId=?", actor, acme.id),
    epoch: run(`insert into membershipVersion (organizationId,userId,version) values (?,?,1)
      on conflict(organizationId,userId) do update set version=version+1`, acme.id, actor),
    verified: run("update user set emailVerified=0 where id=?", actor),
    session: run("delete from session where userId=?", actor),
    slug: run("update organization set slug='other' where id=?", acme.id),
    workspace: run("update mcpBoundary set revision=revision+1 where kind='workspace'"),
    principal: run("update agentPrincipal set id='replacement'"),
    name: run("update agentPrincipal set name='Changed'"),
    app: run("update agentPrincipal set appId='different'"),
    clock: run("update agentPrincipal set updatedAt='2040-02-03T12:00:00Z'"),
    disabled: run("update agentPrincipal set status='revoked'"),
    revision: run("update mcpBoundary set revision=revision+1 where kind='agent'"),
    document: run("update mcpBoundary set boundary=boundary||' ' where kind='agent'"),
    audit: run("insert into skipped values (1)"),
  };
  const edit = db.prepare(query);
  const state = db.prepare(`select revision,agentReadRevision,receipt,boundary,
    (select count(*) from auditLog where action='mcp_permissions.changed') as audits
    from mcpBoundary where kind='agent'`);
  const actions = Object.values(effects);
  const outcomes: number[] = [];
  function simulate(index: number, flags: number) {
    if (index < actions.length) {
      simulate(index + 1, flags);
      db.exec("savepoint mutation");
      actions[index]!();
      simulate(index + 1, flags | (1 << index));
      db.exec("rollback to mutation; release mutation");
      return;
    }
    const before = JSON.stringify(state.get());
    for (const [i, bindings] of [args, late].entries()) {
      const slot = flags | (i << actions.length);
      db.exec("savepoint attempt");
      let changes = 0;
      try { changes = edit.all(...bindings).length; }
      catch (error) {
        if (!(error instanceof Error && error.message.includes("missing safety audit"))) throw error;
      }
      const after = state.get();
      if (slot) {
        if (changes || JSON.stringify(after) !== before) throw new Error("Unsafe policy write " + slot);
      } else {
        expect(changes).toBe(1);
        expect(after).toMatchObject({ revision: 2, agentReadRevision: 2, audits: 3 });
        expect(JSON.parse((after as { boundary: string }).boundary)).toEqual({ version: 1, mode: "inherit" });
      }
      outcomes[slot] = changes;
      db.exec("rollback to attempt; release attempt");
    }
  }
  simulate(0, 0);
  expect(outcomes).toHaveLength(32_768);
  console.log("MCP_AGENT_REQUIREMENT_WRITE " + JSON.stringify({ axes: [...Object.keys(effects), "expiry"], outcomes: outcomes.join("") }));
}, 90_000);
