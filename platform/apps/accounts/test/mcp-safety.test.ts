import { expect, it, vi } from "vitest";
import { mcpBoundaryBytes, type McpBoundary } from "@admetos/contracts";
import { fitsEditableBoundary, saveBoundary } from "../src/mcp-boundaries.js";
import { freshReads } from "./mcp-consent-fixture.js";
import { mintAccessKey } from "../src/access-keys.js";
import { Browser, cheapPasswordHasher, ISSUER, org, setup } from "./helpers.js";

const path = "/mcp-safety";
const form = (target: string, revision: number, safety: string) =>
  ({ org: "acme", target, revision: String(revision), step: "review", safety });

const maximum = { changes: { people: 5, admins: 5 }, irreversible: { people: 5, admins: 5 } };
const minimumForm = (target: string, revision: number, counts: string) => ({
  org: "acme", target, revision: String(revision), step: "review",
  changePeople: counts[0]!, changeAdmins: counts[1]!, irreversiblePeople: counts[2]!, irreversibleAdmins: counts[3]!,
});

async function minimum(browser: Browser, target: string, revision: number, counts: string, relax = false) {
  const input = minimumForm(target, revision, counts);
  const res = await browser.post(path, input);
  const html = await res.text();
  expect(res.status, html.slice(0, 140)).toBe(200);
  expect(res.headers.get("cache-control")).toContain("no-store");
  expect(html).not.toContain("<script");
  expect(html).toContain("Owners count as admins");
  const fields = Object.fromEntries([...html.matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)].map(m => [m[1]!, m[2]!]));
  expect(fields).toEqual({ ...input, step: "apply", proof: expect.any(String), until: expect.any(String) });
  expect(html.includes('name="resume"')).toBe(relax);
  return fields;
}

async function route(browser: Browser, target: string, revision: number, changeReview = "require") {
  const input = { org: "acme", target, revision: String(revision), step: "review", changeReview };
  const res = await browser.post(path, input);
  const html = await res.text();
  expect(res.status, html.slice(0, 140)).toBe(200);
  expect(res.headers.get("cache-control")).toContain("no-store");
  expect(html).not.toContain("<script");
  expect(html).toContain("An agent can request a preview itself");
  const fields = Object.fromEntries([...html.matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)].map(m => [m[1]!, m[2]!]));
  expect(fields).toEqual({ ...input, step: "apply", proof: expect.any(String), until: expect.any(String) });
  expect(html.includes('name="resume"')).toBe(changeReview === "inherit");
  return fields;
}

async function preview(browser: Browser, target: string, revision: number, safety: string) {
  const res = await browser.post(path, form(target, revision, safety));
  const html = await res.text();
  expect(res.status, html.slice(0, 140)).toBe(200);
  expect(res.headers.get("cache-control")).toContain("no-store");
  expect(html).not.toContain("<script");
  const fields = Object.fromEntries([...html.matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)].map(m => [m[1]!, m[2]!]));
  expect(fields).toMatchObject({ ...form(target, revision, safety), step: "apply" });
  expect(Object.keys(fields).sort()).toEqual(["org", "proof", "revision", "safety", "step", "target", "until"]);
  return { html, fields };
}

it("saves and explicitly releases a pause without rewriting the underlying choices", async () => {
  const env = await setup({ passwordHasher: cheapPasswordHasher });
  const { id, member } = await org(env, "acme");
  const { browser } = member;
  const db = env.auth.security.db;
  const prior: McpBoundary = {
    mode: "custom", version: 1, graph: true, apps: [], expiresAt: 1956000000, requireSelection: true,
  };
  const target = { kind: "person", userId: member.id } as const;
  expect(await saveBoundary(db, id, member.id, target, 0, prior)).toBe(true);
  const { fields } = await preview(browser, "me", 1, "paused");
  const saved = await browser.post(path, fields);
  expect(saved.status).toBe(200);
  expect(await saved.text()).toContain("Safety limit saved");
  const current = () => JSON.parse(env.sqlite.prepare("select boundary from mcpBoundary where kind='person'").pluck().get() as string);
  expect(current()).toEqual({ ...prior, safety: "paused" });
  expect(await saveBoundary(db, id, member.id, target, 2, prior)).toBe(false);
  const resume = await preview(browser, "me", 2, "normal");
  expect((await browser.post(path, resume.fields)).status).toBe(409);
  expect((await browser.post(path, { ...resume.fields, resume: "yes" })).status).toBe(200);
  expect(current()).toEqual(prior);
});

it("preserves every off-page selection, original deadline and graph choice through all levels", async () => {
  const env = await setup({ passwordHasher: cheapPasswordHasher });
  const { id, owner, member } = await org(env, "acme");
  const { browser } = owner;
  const prior: McpBoundary = {
    version: 1, mode: "custom", graph: true,
    expiresAt: 1956000000, requireSelection: true,
    clients: { oauth: "approved", keys: true, agents: false, specialists: true, approved: [] },
    apps: Array.from({ length: 256 }, (_, i) => ({
      app: "private" + i, tools: ["private_name"], binding: "sha256:" + "7".repeat(64), scopes: ["context:read"],
    })),
  };
  const db = env.auth.security.db;
  const target = { kind: "workspace" as const };
  expect(await saveBoundary(db, id, owner.id, target, 0, prior)).toBe(true);
  const view = "/mcp-safety?org=acme&target=workspace";
  expect((await member.browser.fetch(view)).status).toBe(404);
  expect((await browser.fetch(view)).status).toBe(200);
  let revision = 1;
  for (const level of ["paused", "basic", "reads", "normal"]) {
    const { fields, html } = await preview(browser, "workspace", revision++, level);
    expect(html).not.toMatch(/private_name|private255|sha256:/);
    const form = level === "paused" ? fields : { ...fields, resume: "yes" };
    expect((await browser.post(path, form)).status).toBe(200);
    const stored = env.sqlite.prepare("select revision,boundary from mcpBoundary where kind='workspace'").get() as
      { revision: number; boundary: string };
    expect(stored.revision).toBe(revision);
    expect(JSON.parse(stored.boundary)).toEqual({ ...prior, ...(level === "normal" ? {} : { safety: level }) });
    const event = env.sqlite.prepare("select detail from auditLog where action='mcp_permissions.changed' order by seq desc limit 1").pluck().get() as string;
    expect(event).not.toContain("private_name");
    expect(JSON.parse(event).safety).toBe(level === "normal" ? undefined : level);
    expect(JSON.parse(event).receipt).toMatch(/^sha256:[0-9a-f]{64}$/);
  }
});

it("binds review and lifting to the actor, session, target, choice and saved text", async () => {
  const env = await setup({ passwordHasher: cheapPasswordHasher });
  const { owner, member } = await org(env, "acme");
  const { browser } = owner;
  const other = new Browser(env);
  expect((await other.post("/login/password", { email: owner.email, password: "correct horse battery" })).status).toBe(303);
  const { fields } = await preview(browser, "me", 0, "reads");
  const post = (data: Record<string, string>) => browser.post(path, data);
  const good = new URLSearchParams(fields).toString();
  const request = (origin: string, body: string, type = "application/x-www-form-urlencoded") =>
    browser.fetch(path, { method: "POST", headers: { origin, "content-type": type }, body });
  expect((await request("https://wrong.example", good)).status).toBe(403);
  expect((await request(ISSUER, good, "text/plain")).status).toBe(415);
  expect((await request(ISSUER, good + "&safety=reads")).status).toBe(409);
  expect((await request(ISSUER, good + "&target=me")).status).toBe(400);
  expect((await request(ISSUER, good + "a".repeat(8192))).status).toBe(413);
  expect((await member.browser.post(path, fields)).status).toBe(409);
  expect((await other.post(path, fields)).status).toBe(409);
  const changes: Record<string, string>[] = [
    { safety: "basic" }, { safety: "paused" }, { safety: "read" }, { target: "workspace" }, { revision: "1" },
    { proof: "A".repeat(fields.proof!.length) }, { until: "0" }, { until: "0" + fields.until },
    { until: String(+fields.until! + 1) }, { resume: "yes" }, { preset: "off" }, { step: "review" },
  ];
  for (const patch of changes) expect((await post({ ...fields, ...patch })).status).toBe(409);
  const count = () => env.sqlite.prepare("select count(*) from mcpBoundary").pluck().get();
  expect(count()).toBe(0);
  const response = await post(fields);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-security-policy")).toMatch(/script-src 'none'.*form-action 'self'/);
  expect((await post(fields)).status).toBe(409);
  const unpause = await preview(browser, "me", 1, "normal");
  const release = { ...unpause.fields, resume: "yes" };
  expect((await post({ ...release, resume: "no" })).status).toBe(409);
  expect((await other.post(path, release)).status).toBe(409);
  env.sqlite.exec("update mcpBoundary set boundary=boundary||' ' where kind='person'");
  expect((await post(release)).status).toBe(409);
  expect(count()).toBe(1);
});

it("allows exactly one writer at each revision and requires the safety audit", async () => {
  const env = await setup({ passwordHasher: cheapPasswordHasher });
  const { owner: { browser } } = await org(env, "acme");
  const db = env.sqlite;
  const enable = () => db.exec(`create temp trigger missing before insert on auditLog
    when new.action='mcp_permissions.changed' begin select raise(ignore); end`);
  const disable = () => db.exec("drop trigger missing");
  const record = () => db.prepare(`select revision,json_extract(boundary,'$.safety') as level
    from mcpBoundary where kind='workspace'`).all();
  const count = () => db.prepare("select count(*) from auditLog where action='mcp_permissions.changed'").pluck().get();
  const a = await preview(browser, "workspace", 0, "reads");
  const b = await preview(browser, "workspace", 0, "paused");
  enable();
  expect((await browser.post(path, a.fields)).status).toBe(503);
  expect(record()).toEqual([]);
  expect(count()).toBe(0);
  disable();
  const writes = await Promise.all([a, b].map(p => browser.post(path, p.fields)));
  expect(writes.map(r => r.status).sort()).toEqual([200, 409]);
  const before = [{ revision: 1, level: writes[0]!.status === 200 ? "reads" : "paused" }];
  expect(record()).toEqual(before);
  expect(count()).toBe(1);
  const release = await preview(browser, "workspace", 1, "normal");
  enable();
  expect((await browser.post(path, { ...release.fields, resume: "yes" })).status).toBe(503);
  expect(record()).toEqual(before);
  expect(count()).toBe(1);
  disable();
  const standard = { org: "acme", target: "workspace", revision: "1", intent: "save", preset: "read" };
  expect((await browser.post("/mcp-permissions", { ...standard, safety: "normal" })).status).toBe(400);
  const edit = await browser.post("/mcp-permissions", standard);
  expect(edit.status).toBe(200);
  expect(await edit.text()).toContain("Only the separate safety review");
  expect(record()).toEqual([{ ...before[0], revision: 2 }]);
  expect((await browser.post(path, { ...release.fields, resume: "yes" })).status).toBe(409);
  expect(count()).toBe(2);
});

it("applies stricter levels to a live OAuth grant and keeps the original read approval on release", async () => {
  const w = await freshReads();
  const { browser } = w;
  const { preview: select, finish } = await w.begin();
  const first = await finish(await w.send((await select()).fields));
  const client = "client:" + w.env.sqlite.prepare("select id from oauthConsent where clientId=?").pluck().get(w.client_id);
  const listed = () => w.tools(first.access!);
  const report = async () => (await browser.fetch("/mcp-permissions/current?org=acme&target=" + client)).text();
  const apply = async (target: string, revision: number, level: string, resume = false) => {
    const { fields } = await preview(browser, target, revision, level);
    expect((await browser.post(path, { ...fields, ...(resume && { resume: "yes" }) })).status).toBe(200);
  };
  expect(await listed()).toEqual(["read_note"]);
  await apply(client, 1, "reads");
  await apply("me", 0, "paused");
  expect(await listed()).toEqual([]);
  expect(await report()).toContain("Active safety limit · Paused");
  await apply("workspace", 0, "basic");
  await apply("me", 1, "normal", true);
  expect(await report()).toContain("Active safety limit · Basic reads only");
  expect(await listed()).toEqual(["read_note"]);
  await apply(client, 2, "paused");
  await apply("workspace", 1, "normal", true);
  expect(await listed()).toEqual([]);
  expect((await browser.post("/mcp-permissions", {
    org: "acme", target: client, revision: "3", preset: "inherit", intent: "save",
  })).status).toBe(200);
  expect(await listed()).toEqual([]);
  await apply(client, 4, "normal", true);
  expect(await listed()).toEqual(["read_note"]);
  expect(await report()).toContain("Your first read limit also applies");
});

it("rechecks team and agent administration and individual key ownership on every operation", async () => {
  const env = await setup({ passwordHasher: cheapPasswordHasher });
  const { owner, member, id } = await org(env, "acme");
  const { db, audit } = env.auth.security;
  const { record } = await mintAccessKey(db, (await env.auth.$context).adapter, audit, {
    userId: owner.id, organizationId: id, name: "Tests", scopes: ["context:read"], days: 1, requiresSelection: true,
  });
  const team = "tem_" + "b".repeat(26);
  const agent = "agt_" + "c".repeat(26);
  const store = env.sqlite;
  store.prepare("insert into orgTeam values (?,?,?,?,?)").run(team, id, "Readers", 1, 1);
  store.prepare("insert into agentPrincipal(id,agentId,organizationId,name,status,appId,createdAt,updatedAt) values ('row',?,?,'Bot','active','govern',1,1)")
    .run(agent, id);
  for (const target of ["agent:" + agent, "team:" + team, "key:" + record.id]) {
    const initial = target.startsWith("key:") ? 1 : 0; // a key requiring selection starts off at revision one
    const { fields } = await preview(owner.browser, target, initial, "paused");
    expect((await member.browser.post(path, fields)).status).toBe(404);
    expect((await owner.browser.post(path, fields)).status).toBe(200);
    const release = await preview(owner.browser, target, initial + 1, "normal");
    if (target.startsWith("key:")) store.prepare("update mcpAccessKey set revokedAt=1 where id=?").run(record.id);
    if (target.startsWith("team:")) store.prepare("delete from orgTeam where id=?").run(team);
    if (target.startsWith("agent:")) store.prepare("update agentPrincipal set status='revoked' where agentId=?").run(agent);
    expect((await owner.browser.post(path, { ...release.fields, resume: "yes" })).status).toBe(404);
  }
});

it("checks the issuer's actual release statement after simultaneous changes to identity, selection and audit", async () => {
  const w = await freshReads();
  const { sqlite: db } = w.env;
  const { id: org, owner: { id: actor } } = w.acme;
  const { preview: select, finish } = await w.begin();
  const first = await finish(await w.send((await select()).fields));
  const client = w.client_id;
  const target = "client:" + db.prepare("select id from oauthConsent where clientId=?").pluck().get(client);
  const pause = await preview(w.browser, target, 1, "paused");
  expect((await w.browser.post(path, pause.fields)).status).toBe(200);
  expect(await w.tools(first.access!)).toEqual([]);
  const { fields } = await preview(w.browser, target, 2, "normal");
  const writes: { query: string; args: unknown[] }[] = [];
  const prepare = db.prepare.bind(db);
  const spy = vi.spyOn(db, "prepare").mockImplementation(query => {
    const statement = prepare(query);
    if (query.includes('insert into "mcpBoundary"')) vi.spyOn(statement, "all").mockImplementation((...args: unknown[]) => {
      writes.push({ query, args });
      return [];
    });
    return statement;
  });
  try {
    expect((await w.browser.post(path, { ...fields, resume: "yes" })).status).toBe(409);
    expect(writes).toHaveLength(1);
  } finally { spy.mockRestore(); }
  const { query, args: call } = writes[0]!;
  const args = call.flat();
  const expiry = args.indexOf(Number(fields.until));
  expect(expiry).toBeGreaterThan(0);
  const late = args.map((value, i) => i === expiry ? 1 : value);
  const execute = db.prepare(query);
  db.exec(`create temp table dropped(id integer);
    create temp trigger skipSafety before insert on auditLog
    when new.action='mcp_permissions.changed' and exists(select 1 from dropped)
    begin select raise(ignore); end;`);
  const run = (query: string, ...values: string[]) => {
    const stmt = db.prepare(query);
    return () => stmt.run(...values);
  };
  const changes = {
    role: run("update member set role='member' where userId=? and organizationId=?", actor, org),
    epoch: run(`insert into membershipVersion (organizationId,userId,version) values (?,?,1)
      on conflict(organizationId,userId) do update set version=version+1`, org, actor),
    ambiguous: run(`insert into member(id,userId,organizationId,role,createdAt) values ('duplicate',?,?,'owner',1)`, actor, org),
    verified: run("update user set emailVerified=0 where id=?", actor),
    session: run("update session set expiresAt='2020-01-01T00:00:00Z' where userId=?", actor),
    slug: run("update organization set slug='renamed' where id=?", org),
    registration: run("update oauthClient set mcpRevision=mcpRevision+1 where clientId=?", client),
    consent: run("update oauthConsent set mcpRevision=mcpRevision+1 where clientId=?", client),
    audience: run("delete from oauthClientResource where clientId=?", client),
    revision: run("update mcpBoundary set revision=revision+1 where kind='client'"),
    document: run("update mcpBoundary set boundary=boundary||' ' where kind='client'"),
    audit: run("insert into dropped values (1)"),
  };
  const state = db.prepare(`select revision + 2*(select count(*) from auditLog where action='mcp_permissions.changed')
    + 4*(json_type(boundary,'$.safety') is null) from mcpBoundary where kind='client'`).pluck();
  const axes = Object.keys(changes);
  const effects = Object.values(changes);
  const values: number[] = [];
  const simulate = (i: number, bits: number) => {
    if (i < effects.length) {
      simulate(i + 1, bits);
      db.exec("savepoint change");
      effects[i]!();
      simulate(i + 1, bits | (1 << i));
      db.exec("rollback to change; release change");
      return;
    }
    for (const [at, bindings] of [args, late].entries()) {
      db.exec("savepoint attempt");
      const before = Number(state.get());
      let rows = 0;
      try { rows = execute.all(...bindings).length; }
      catch (error) {
        if (!(error instanceof Error) || !error.message.includes("missing safety audit")) throw error;
      }
      values[bits | (at << effects.length)] = Number(state.get()) - before + 8 * rows;
      db.exec("rollback to attempt; release attempt");
    }
  };
  simulate(0, 0);
  expect(values).toHaveLength(8192);
  expect(values[0]).toBe(15);
  expect(values.slice(1).every(value => value === 0)).toBe(true);
  expect(await w.tools(first.access!)).toEqual([]);
  if (process.env.MCP_SAFETY_AUDIT === "1") console.log("MCP_SAFETY_WRITE " + JSON.stringify({
    axes: [...axes, "expiry"], values: values.map(value => value.toString(16)).join(""),
  }));
}, 60_000);

it.each(["workspace", "team"] as const)("can pause an exactly full %s rule with reserved space", async kind => {
  const env = await setup({ passwordHasher: cheapPasswordHasher });
  const { id, owner } = await org(env, "acme");
  const teamId = "tem_" + "x".repeat(26);
  if (kind === "team") env.sqlite.prepare("insert into orgTeam values (?,?,?,?,?)").run(teamId, id, "Full", 1, 1);
  const target = kind === "team" ? { kind, teamId } as const : { kind } as const;
  const choice = kind === "team" ? "team:" + teamId : kind;
  const build = (extra: number): McpBoundary => {
    const apps = Array.from({ length: kind === "team" ? 32 : 256 }, (_, i) => ({
      app: "notes" + i, binding: "sha256:" + "a".repeat(64), scopes: ["context:read"] as ["context:read"],
      tools: Array.from({ length: 16 }, (_, j) => "get_" + j),
    }));
    const boundary = { version: 1, mode: "custom", graph: true, apps } as const;
    const capacity = mcpBoundaryBytes(kind) + extra;
    let left = capacity - Buffer.byteLength(JSON.stringify({ ...boundary, safety: "paused", requireChangeReview: true, changeApproval: maximum }));
    for (const app of apps) app.tools = app.tools.map(name => {
      const used = Math.min(128 - name.length, left);
      left -= used;
      return name + "a".repeat(used);
    });
    expect(left).toBe(0);
    return boundary;
  };
  expect(fitsEditableBoundary(target, build(1))).toBe(false);
  const full = build(0);
  expect(fitsEditableBoundary(target, full)).toBe(true);
  const db = env.auth.security.db;
  expect(await saveBoundary(db, id, owner.id, target, 0, full)).toBe(true);
  expect((await owner.browser.post(path, await route(owner.browser, choice, 1))).status).toBe(200);
  const { fields } = await preview(owner.browser, choice, 2, "paused");
  expect((await owner.browser.post(path, fields)).status).toBe(200);
  expect((await owner.browser.post(path, await minimum(owner.browser, choice, 3, "5555"))).status).toBe(200);
  const saved = env.sqlite.prepare("select boundary from mcpBoundary where kind=?").pluck().get(kind) as string;
  expect(Buffer.byteLength(saved)).toBe(mcpBoundaryBytes(kind));
  expect(JSON.parse(saved)).toEqual({ ...full, safety: "paused", requireChangeReview: true, changeApproval: maximum });
  const release = await preview(owner.browser, choice, 4, "normal");
  expect((await owner.browser.post(path, { ...release.fields, resume: "yes" })).status).toBe(200);
  // An older selection that retained room for just the pause can still
  // be paused without silently dropping an app or another control.
  const reserved = Buffer.byteLength(',"changeApproval":' + JSON.stringify(maximum));
  const oldReserve = reserved + Buffer.byteLength(',"requireChangeReview":true');
  const seed = env.sqlite.prepare("update mcpBoundary set boundary=? where kind=?");
  seed.run(JSON.stringify(build(reserved)), kind);
  expect((await owner.browser.post(path, minimumForm(choice, 5, "0010"))).status).toBe(409);
  expect((await owner.browser.post(path, await route(owner.browser, choice, 5))).status).toBe(200);
  seed.run(JSON.stringify(build(oldReserve)), kind);
  expect((await owner.browser.post(path, { org: "acme", target: choice, revision: "6", step: "review", changeReview: "require" })).status).toBe(409);
  expect((await owner.browser.post(path, (await preview(owner.browser, choice, 6, "paused")).fields)).status).toBe(200);
  expect(Buffer.byteLength(env.sqlite.prepare("select boundary from mcpBoundary where kind=?").pluck().get(kind) as string)).toBe(mcpBoundaryBytes(kind));
  seed.run(JSON.stringify(build(oldReserve + 1)), kind);
  const screen = await owner.browser.fetch(path + "?org=acme&target=" + choice);
  expect(await screen.text()).toContain("This earlier selection uses all available space");
  expect((await owner.browser.post(path, form(choice, 7, "paused"))).status).toBe(409);
}, 30_000);

it("requires a separate session-bound change for the preview requirement and any later release", async () => {
  const env = await setup({ passwordHasher: cheapPasswordHasher });
  const { id, owner: { browser, id: user }, member } = await org(env, "acme");
  const target = { kind: "workspace" } as const;
  const standard = { org: "acme", target: "workspace", revision: "1", intent: "save", preset: "inherit" };
  const current = () => JSON.parse(env.sqlite.prepare("select boundary from mcpBoundary where kind='workspace'").pluck().get() as string);
  const audit = () => env.sqlite.prepare("select detail from auditLog where action='mcp_permissions.changed' order by seq")
    .pluck().all().map(row => JSON.parse(row as string));
  const block = () => env.sqlite.exec(`create temp trigger missing before insert on auditLog
    when new.action='mcp_permissions.changed' begin select raise(ignore); end`);
  const restore = () => env.sqlite.exec("drop trigger missing");
  const grant = { version: 1, mode: "inherit" } as const;
  const required = { ...grant, requireChangeReview: true } as const;
  expect(await saveBoundary(env.auth.security.db, id, user, target, 0, required)).toBe(false);
  const review = await route(browser, "workspace", 0);
  const pause = await preview(browser, "workspace", 0, "paused");
  expect((await member.browser.post(path, review)).status).toBe(404);
  for (const data of [
    { ...review, proof: pause.fields.proof! }, { ...review, safety: "paused" }, { ...review, changeReview: "inherit" },
    { ...review, resume: "yes" }, { ...review, revision: "1" }, { ...review, step: "review" },
    { ...pause.fields, proof: review.proof! }, { ...review, requireChangeReview: "false" },
  ]) expect((await browser.post(path, data)).status).toBe(409);
  block();
  expect((await browser.post(path, review)).status).toBe(503);
  expect(audit()).toEqual([]);
  restore();
  expect((await browser.post(path, review)).status).toBe(200);
  expect((await browser.post(path, pause.fields)).status).toBe(409);
  expect((await browser.post(path, review)).status).toBe(409);
  expect(current()).toEqual(required);
  expect(audit()).toMatchObject([{ revision: 1, changeReview: 1, receipt: expect.stringMatching(/^sha256:/) }]);
  expect(await saveBoundary(env.auth.security.db, id, user, target, 1, grant)).toBe(false);
  for (const key of ["requireChangeReview", "changeReview"]) {
    expect((await browser.post("/mcp-permissions", { ...standard, [key]: "inherit" })).status).toBe(400);
  }
  expect((await browser.post("/mcp-permissions", standard)).status).toBe(200);
  expect(current()).toEqual(required);
  const paused = await preview(browser, "workspace", 2, "paused");
  expect((await browser.post(path, paused.fields)).status).toBe(200);
  expect(current()).toEqual({ ...required, safety: "paused" });
  const remove = await route(browser, "workspace", 3, "inherit");
  expect((await browser.post(path, remove)).status).toBe(409);
  block();
  expect((await browser.post(path, { ...remove, resume: "yes" })).status).toBe(503);
  expect(audit()).toHaveLength(3);
  expect(current()).toEqual({ ...required, safety: "paused" });
  restore();
  expect((await browser.post(path, { ...remove, resume: "yes" })).status).toBe(200);
  expect(current()).toEqual({ ...grant, safety: "paused" });
  expect(audit()).toHaveLength(4);
  expect(audit().at(-1)).toMatchObject({ previousChangeReview: 1, revision: 4, safety: "paused", previousSafety: "paused" });
  expect(audit().at(-1)).not.toHaveProperty("changeReview");
});

it("commits one approval transition and receipts atomically, preserving choices while paused", async () => {
  const env = await setup({ passwordHasher: cheapPasswordHasher });
  const { id, owner: { browser, id: user }, member } = await org(env, "acme");
  const target = { kind: "workspace" } as const;
  const db = env.auth.security.db;
  const saved = () => JSON.parse(env.sqlite.prepare("select boundary from mcpBoundary where kind='workspace'").pluck().get() as string);
  const audit = () => env.sqlite.prepare("select detail from auditLog where action='mcp_permissions.changed' order by seq")
    .pluck().all().map(row => JSON.parse(row as string));
  const base = { version: 1, mode: "inherit" } as const;
  const changeApproval = { changes: { people: 2, admins: 1 }, irreversible: { people: 3, admins: 2 } };
  expect(await saveBoundary(db, id, user, target, 0, { ...base, changeApproval })).toBe(false);
  const max = await minimum(browser, "workspace", 0, "5555");
  const fields = await minimum(browser, "workspace", 0, "2132");
  const pause = await preview(browser, "workspace", 0, "paused");
  expect((await member.browser.post(path, fields)).status).toBe(404);
  for (const variant of [
    { ...fields, changeAdmins: "0" }, { ...fields, irreversiblePeople: "4" }, { ...fields, irreversibleAdmins: "1" },
    { ...fields, proof: max.proof! }, { ...fields, safety: "paused" }, { ...fields, changeReview: "require" },
    { ...fields, proof: pause.fields.proof! }, { ...fields, resume: "yes" },
  ]) expect((await browser.post(path, variant)).status).toBe(409);
  env.sqlite.exec(`create temp trigger missing before insert on auditLog
    when new.action='mcp_permissions.changed' begin select raise(ignore); end`);
  expect((await browser.post(path, fields)).status).toBe(503);
  expect(audit()).toEqual([]);
  env.sqlite.exec("drop trigger missing");
  expect((await browser.post(path, fields)).status).toBe(200);
  expect((await browser.post(path, max)).status).toBe(409);
  expect(saved()).toEqual({ ...base, changeApproval });
  expect(audit()).toMatchObject([{ revision: 1, changeApproval, receipt: expect.stringMatching(/^sha256:/) }]);
  expect(await saveBoundary(db, id, user, target, 1, base)).toBe(false);
  expect(await saveBoundary(db, id, user, target, 1, { ...base, changeApproval: maximum })).toBe(false);
  const standard = { org: "acme", target: "workspace", revision: "1", intent: "save", preset: "inherit" };
  for (const key of ["changeApproval", "changeAdmins", "changePeople", "irreversibleAdmins", "irreversiblePeople"]) {
    expect((await browser.post("/mcp-permissions", { ...standard, [key]: "0" })).status).toBe(400);
  }
  expect((await browser.post("/mcp-permissions", standard)).status).toBe(200);
  expect(saved()).toEqual({ ...base, changeApproval });
  const later = await preview(browser, "workspace", 2, "paused");
  expect((await browser.post(path, later.fields)).status).toBe(200);
  const mixed = await minimum(browser, "workspace", 3, "0042", true);
  expect((await browser.post(path, mixed)).status).toBe(409);
  expect((await browser.post(path, { ...mixed, resume: "yes" })).status).toBe(200);
  expect(saved()).toEqual({ ...base, safety: "paused", changeApproval: { irreversible: { people: 4, admins: 2 } } });
  const remove = await minimum(browser, "workspace", 4, "0000", true);
  expect((await browser.post(path, remove)).status).toBe(409);
  expect((await browser.post(path, { ...remove, resume: "yes" })).status).toBe(200);
  expect(saved()).toEqual({ ...base, safety: "paused" });
  expect(audit()).toHaveLength(5);
  expect(audit().at(-1)).toMatchObject({ revision: 5, previousChangeApproval: { irreversible: { people: 4, admins: 2 } }, safety: "paused" });
  expect(audit().at(-1)).not.toHaveProperty("changeApproval");
});

it("validates all four counts separately and declines incomplete or weaker irreversible requirements", async () => {
  const env = await setup({ passwordHasher: cheapPasswordHasher });
  const { owner: { browser } } = await org(env, "acme");
  const fields = minimumForm("workspace", 0, "2132");
  for (const bad of [
    ...["0000", "3311", "2231", "0100", "0001", "0023", "1100", "1.20", "a132", "1161"].map(s => minimumForm("workspace", 0, s)),
    { ...fields, changePeople: "02", changeAdmins: "" }, { ...fields, changeAdmins: "01" },
    { ...fields, irreversibleAdmins: "" }, { ...fields, irreversiblePeople: "3 " }, { ...fields, changeApproval: "2132" },
  ]) expect((await browser.post(path, bad)).status).toBe(409);
  expect(env.sqlite.prepare("select count(*) from mcpBoundary").pluck().get()).toBe(0);
});
