import { expect, it, vi } from "vitest";
import { MCP_STATELESS_VERSION, mcpDigest, type McpBoundary } from "@admetos/contracts";
import { saveBoundary } from "../src/mcp-boundaries.js";
import { installFirstPartyApp } from "../src/clients.js";
import { mintAccessKey } from "../src/access-keys.js";
import { Browser, ISSUER, cheapPasswordHasher, manifest, org, register, setup } from "./helpers.js";

const path = "/mcp-inputs";
const product = "reports";
const basic = { org: "acme", target: "workspace" };
const methods = ["publish", "share"];
const access = { principals: ["person", "agent"], scopes: ["context:write"] };
const facts = [
  { name: "cost", type: "amount", argument: "micros" },
  { name: "recipients", type: "count", argument: "count" },
  { name: "recipient", type: "domain", argument: "domain" },
  { name: "tier", type: "enum", argument: "visibility", values: ["internal", "secret", "public"] },
  { name: "document", type: "id", argument: "documentId" },
];
const hidden = (html: string) => new URLSearchParams([...html.matchAll(/type="hidden" name="([^"]+)" value="([^"]*)"/g)]
  .map(m => [m[1]!, m[2]!]));
const post = (browser: Browser, form: URLSearchParams) => browser.fetch(path, {
  method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" }, body: form.toString(),
});
const amend = (form: URLSearchParams, data: Record<string, string>) => {
  const f = new URLSearchParams(form);
  for (const [k, v] of Object.entries(data)) f.set(k, v);
  return f;
};
async function fixture(extra = 0) {
  const env = await setup({ passwordHasher: cheapPasswordHasher });
  const { owner, member, id } = await org(env, "acme");
  const browser = owner.browser, db = env.sqlite;
  await register(env, {
    ...manifest({ id: product, firstParty: true, scopes: ["openid", "profile", "email", "org:read", "context:write", "context:read"],
      agentScopes: ["context:write", "context:read"] }) as object,
    mcp: { url: "https://reports.example.com/mcp", protocolVersion: MCP_STATELESS_VERSION, tools: [
      ...methods.map(name => ({ name, effect: "write", access, facts })),
      ...Array.from({ length: extra }, (_, i) => ({ name: "action" + i, effect: "write", access,
        facts: [{ name: "amount" + i, type: "amount", argument: "value" + i }] })),
      { name: "filter", effect: "read", access: { ...access, scopes: ["context:read"] } },
    ] },
  });
  await installFirstPartyApp(env.auth, env.config, { org: "acme", appId: product }, { headers: env.operator });
  const url = (target: string, params = {}) => path + "?" + new URLSearchParams({ org: "acme", target, ...params });
  const load = async (target = "workspace", page?: string) => {
    const response = await browser.fetch(url(target, { app: product, ...(page && { page }) }));
    const html = await response.text();
    expect(response.status, html.slice(0, 110)).toBe(200);
    const binding = /name="binding" value="([^"]+)"/.exec(html)?.[1];
    if (!binding) throw Error("No installation on page " + html.slice(-440));
    return { binding, html };
  };
  const save = (data: URLSearchParams) => post(browser, data);
  const review = async (data: URLSearchParams, relax = false) => {
    const reply = await save(data);
    const html = await reply.text();
    expect(reply.status, html.slice(-520)).toBe(200);
    expect(reply.headers.get("cache-control")).toContain("no-store");
    expect(reply.headers.get("content-security-policy")).toMatch(/script-src 'none'.*form-action 'self'/);
    expect(html).not.toContain("<script");
    expect(html.includes('name="resume"')).toBe(relax);
    const next = hidden(html);
    expect(next.get("step")).toBe("apply");
    expect(next.has("proof")).toBe(true);
    return next;
  };
  const count = () => db.prepare("select count(*) from mcpBoundary").pluck().get();
  const row = () => {
    const current = db.prepare("select revision,inputRevision,boundary from mcpBoundary where kind='workspace'").get() as
      { revision: number; inputRevision: number; boundary: string };
    return { ...current, boundary: JSON.parse(current.boundary) as McpBoundary };
  };
  const audits = () => db.prepare("select detail from auditLog where action='mcp_permissions.changed' order by seq")
    .pluck().all().map(r => JSON.parse(r as string));
  return { env, db, owner, member, id, browser, load, save, review, count, row, audits, url };
}
const proposal = (binding: string, revision = 0, more: Record<string, string> = {}) => new URLSearchParams({
  ...basic, action: "set", step: "review", app: product, revision: String(revision), page: "1", tool: "publish",
  fact: "cost", max: "3000", binding, ...more,
});
const release = (binding: string, revision: number, more: Record<string, string> = {}) => new URLSearchParams({
  ...basic, action: "clear", step: "review", app: product, revision: String(revision), binding, ...more,
});

it("edits only selected fields, protects values from URLs and auditing, and preserves them in ordinary editors", async () => {
  const w = await fixture();
  const { html, binding } = await w.load();
  expect(html).toContain("micros");
  expect(html).toContain("visibility");
  expect(html).not.toMatch(/documentId|value="filter"/);
  expect(await (await w.browser.fetch(w.url("workspace"))).text()).toContain("Notes · reports");
  const draft = proposal(binding);
  draft.append("tool", "share");
  const approval = await w.review(draft);
  expect(w.count()).toBe(0);
  expect(approval.getAll("tool")).toEqual(methods);
  expect((await w.save(approval)).status).toBe(200);
  const set = (fact: string, field: string, values: string[]) => {
    const input = proposal(binding, w.row().revision, { fact });
    input.delete("max");
    for (const v of values) input.append(field, v);
    return input;
  };
  for (const next of [() => set("recipient", "domains", ["b.example, a.example"]), () => set("tier", "allow", ["secret", "internal"]),
    () => set("recipients", "max", ["0"])]) {
    expect((await w.save(await w.review(next()))).status).toBe(200);
  }
  const limits = [{ app: product, binding, rules: [
    { tool: "publish", name: "cost", type: "amount", max: 3000 },
    { tool: "publish", name: "recipient", type: "domain", allow: ["a.example", "b.example"] },
    { tool: "publish", name: "recipients", type: "count", max: 0 },
    { tool: "publish", name: "tier", type: "enum", allow: ["internal", "secret"] },
    { tool: "share", name: "cost", type: "amount", max: 3000 },
  ] }];
  expect(w.row()).toEqual({ revision: 4, inputRevision: 4, boundary: { version: 1, mode: "inherit", inputLimits: limits } });
  expect(w.audits().map(d => d.inputRules)).toEqual([2, 3, 4, 5]);
  expect(w.audits().at(-1)).toMatchObject({ revision: 4, previousInputRules: 4, receipt: expect.stringMatching(/^sha256:/) });
  expect(JSON.stringify(w.audits())).not.toMatch(/secret|example|recipient|reports|publish|:3000\b/);
  expect((await w.load()).html).toContain("a.example, b.example");
  expect((await w.browser.fetch(w.url("workspace", { saved: "1" }))).status).toBe(200);
  const standard = { ...basic, intent: "save", preset: "read", revision: "4" };
  expect((await w.browser.post("/mcp-permissions", { ...standard, inputLimits: "" })).status).toBe(400);
  const saved = await w.browser.post("/mcp-permissions", standard);
  expect(saved.status).toBe(200);
  const page = await saved.text();
  expect(page).toContain("5 saved here");
  expect(page).toContain("Limit change inputs");
  expect(page).not.toContain("a.example");
  expect(w.row()).toMatchObject({ revision: 5, inputRevision: 4, boundary: { inputLimits: limits } });
  expect(await saveBoundary(w.env.auth.security.db, w.id, w.owner.id, { kind: "workspace" }, 5,
    { mode: "inherit", version: 1 })).toBe(false);
  const pause = hidden(await (await w.browser.post("/mcp-safety", { ...basic, revision: "5", step: "review", safety: "paused" })).text());
  expect((await w.browser.post("/mcp-safety", Object.fromEntries(pause))).status).toBe(200);
  expect(w.row()).toMatchObject({ revision: 6, inputRevision: 4, boundary: { inputLimits: limits, safety: "paused" } });
  const drop = await w.review(release(binding, 6, { action: "remove", fact: "recipient", tool: "publish" }), true);
  expect((await w.save(drop)).status).toBe(409);
  expect((await w.save(amend(drop, { resume: "yes" }))).status).toBe(200);
  expect(w.row().boundary.inputLimits?.[0]?.rules).toHaveLength(4);
  const clear = await w.review(release(binding, 7), true);
  expect((await w.save(amend(clear, { resume: "yes" }))).status).toBe(200);
  expect(w.row().boundary.inputLimits).toBeUndefined();
  expect(w.row().boundary.safety).toBe("paused");
  expect(w.audits().at(-1)).toMatchObject({ previousInputRules: 4, revision: 8 });
  expect(JSON.stringify(w.browser.urls)).not.toMatch(/a\.example|secret|inputLimits|proof=|max=3000/);
});

it("validates the exact field group on the current page and rejects duplicate or unreviewed choices", async () => {
  const w = await fixture(15);
  const { binding, html } = await w.load();
  expect(html).toContain("More fields");
  expect(html).not.toContain("value14");
  expect((await w.load("workspace", "2")).html).toContain("value14");
  const last = proposal(binding, 0, { tool: "action14", fact: "amount14", max: "9" });
  expect((await w.save(last)).status).toBe(409);
  const draft = proposal(binding);
  const malformed: URLSearchParams[] = [
    ...["", "-1", "01", "1.0", "1e4", "9007199254740992"].map(max => amend(draft, { max })),
    amend(draft, { fact: "document" }), amend(draft, { binding: "unknown" }),
    amend(draft, { tool: "filter" }), amend(draft, { action: "replace" }), amend(draft, { safety: "normal" }),
  ];
  for (const [field, extra] of [["fact", "other"], ["tool", "publish"], ["tool", "action14"], ["max", "1"]] as const) {
    const f = new URLSearchParams(draft);
    f.append(field, extra);
    malformed.push(f);
  }
  for (const domains of ["*.example", "A.example", "a.example,a.example", "person@a.example", "a.example,", "<x>.example"]) {
    const f = amend(draft, { fact: "recipient", domains });
    f.delete("max");
    malformed.push(f);
  }
  for (const allow of [["unavailable"], ["secret", "secret"], []]) {
    const f = amend(draft, { fact: "tier" });
    f.delete("max");
    for (const v of allow) f.append("allow", v);
    malformed.push(f);
  }
  for (const f of malformed) expect((await w.save(f)).status).toBe(409);
  expect(w.count()).toBe(0);
  const valid = await w.review(amend(last, { page: "2" }));
  expect((await w.save(valid)).status).toBe(200);
  expect(w.row().boundary.inputLimits?.[0]?.rules).toEqual([{ tool: "action14", name: "amount14", type: "amount", max: 9 }]);
});

it("ties the one-use confirmation to a session, user, level, app, exact values, deadline and revision", async () => {
  const w = await fixture();
  const { binding } = await w.load("me");
  const draft = proposal(binding, 0, { target: "me" });
  const good = await w.review(draft);
  const other = new Browser(w.env);
  expect((await other.post("/login/password", { email: w.owner.email, password: "correct horse battery" })).status).toBe(303);
  expect((await post(w.member.browser, good)).status).toBe(409);
  expect((await post(other, good)).status).toBe(409);
  const request = (origin: string, body: string, type = "application/x-www-form-urlencoded") =>
    w.browser.fetch(path, { method: "POST", headers: { origin, "content-type": type }, body });
  expect((await request("https://wrong.example", good.toString())).status).toBe(403);
  expect((await request(ISSUER, good.toString(), "text/plain")).status).toBe(415);
  expect((await request(ISSUER, good + "&app=reports")).status).toBe(400);
  expect((await request(ISSUER, good + "&proof=no")).status).toBe(409);
  expect((await request(ISSUER, "a".repeat(16 * 1024 + 1))).status).toBe(413);
  for (const suffix of ["&page=2", "&target=workspace", "&after=z&app=reports&saved=1", "&unused=1"]) {
    expect((await w.browser.fetch(w.url("me") + suffix)).ok).toBe(false);
  }
  const changes: Record<string, string>[] = [
    { target: "workspace" }, { revision: "1" }, { proof: "A".repeat(good.get("proof")!.length) }, { until: "0" },
    { until: "0" + good.get("until") }, { until: String(Number(good.get("until")) - 1) },
    { resume: "yes" }, { tool: "share" }, { fact: "recipients" }, { max: "3001" }, { step: "review" },
  ];
  for (const patch of changes) expect((await w.save(amend(good, patch))).status).toBe(409);
  const until = Number(good.get("until"));
  const now = vi.spyOn(Date, "now").mockImplementation(() => until * 1000);
  try { expect((await w.save(good)).status).toBe(409); } finally { now.mockRestore(); }
  expect(w.count()).toBe(0);
  const same = await Promise.all([w.save(good), w.save(good)]);
  expect(same.map(r => r.status).sort()).toEqual([200, 409]);
  expect((await w.save(good)).status).toBe(409);
  expect(w.count()).toBe(1);
});

it("rejects an earlier writer that tries to erase restrictions and requires the audit to commit atomically", async () => {
  const w = await fixture();
  const { db } = w;
  const { binding } = await w.load();
  const form = await w.review(proposal(binding));
  const suppress = () => db.exec(`create temp trigger suppress before insert on auditLog
    when new.action='mcp_permissions.changed' begin select raise(ignore); end`);
  suppress();
  expect((await w.save(form)).status).toBe(503);
  expect(w.count()).toBe(0);
  db.exec("drop trigger suppress");
  expect((await w.save(form)).status).toBe(200);
  const saved = w.row();
  for (const patch of ["json_remove(boundary,'$.inputLimits')", "json_set(boundary,'$.inputLimits[0].rules[0].max',9000)"]) {
    expect(() => db.exec(`update mcpBoundary set revision=revision+1, boundary=${patch}
        where kind='workspace'`)).toThrow("input edit required");
    expect(w.row()).toEqual(saved);
    expect(w.audits()).toHaveLength(1);
  }
  const clear = amend(await w.review(release(binding, 1), true), { resume: "yes" });
  suppress();
  expect((await w.save(clear)).status).toBe(503);
  expect(w.row()).toEqual(saved);
  expect(w.audits()).toHaveLength(1);
  db.exec("drop trigger suppress");
  expect((await w.save(clear)).status).toBe(200);
  expect(w.row().boundary.inputLimits).toBeUndefined();
});

it("does not report success for a revision already superseded before confirmation", async () => {
  const w = await fixture();
  const { binding } = await w.load();
  const reviewed = await w.review(proposal(binding));
  // A second editor pauses access after our statement commits but before
  // the confirmation read. Reproduce the ordering with a local trigger.
  w.db.exec(`create trigger successor after insert on mcpBoundary begin
    update mcpBoundary set revision=new.revision+1, boundary=json_set(new.boundary,'$.safety','paused')
      where organizationId=new.organizationId and selector=new.selector;
    end;`);
  const response = await w.save(reviewed);
  expect(response.status).toBe(409);
  expect(await response.text()).toContain("The setting changed");
  expect(w.row()).toMatchObject({ revision: 2, inputRevision: 1, boundary: { safety: "paused" } });
});

it("requires an explicit renewal after a version change and permits removal after uninstall", async () => {
  const w = await fixture();
  const { binding } = await w.load();
  expect((await w.save(await w.review(proposal(binding)))).status).toBe(200);
  const pending = await w.review(proposal(binding, 1, { max: "2000" }));
  w.db.exec(`update appInstallation set scopes=json_remove(scopes, '$[#-1]') where appId='reports'`);
  expect((await w.save(pending)).status).toBe(409);
  const page = await w.load();
  expect(page.html).toContain("The saved version no longer matches");
  expect(page.html).not.toContain('value="set"');
  const renewal = /<form [^>]*>[^<]*(?:<input [^>]*>)*<input type="hidden" name="action" value="renew"[^]*?<\/form>/.exec(page.html)?.[0];
  if (!renewal) throw Error("Missing renewal");
  const fields = hidden(renewal);
  const current = fields.get("binding")!;
  expect(current).not.toBe(binding);
  const confirmation = await (await w.save(fields)).text();
  expect(confirmation).toContain("Saved <code>" + binding);
  expect(confirmation).toContain("Current <code>" + current);
  expect(confirmation).toContain("Keep · At most 3000");
  expect(confirmation).toContain("micros · cost");
  const apply = await w.review(fields, true);
  expect((await w.save(apply)).status).toBe(409);
  expect((await w.save(amend(apply, { resume: "yes" }))).status).toBe(200);
  expect(w.row().boundary.inputLimits?.[0]).toMatchObject({ binding: current, rules: [{ name: "cost", max: 3000 }] });
  w.db.exec("update appInstallation set status='removed' where appId='reports'");
  expect(await (await w.browser.fetch(w.url("workspace", { app: product }))).text()).toContain("No eligible fields");
  const clear = await w.review(release(current, 2), true);
  expect((await w.save(amend(clear, { resume: "yes" }))).status).toBe(200);
});

it("rechecks live authority at team, agent and key edits and never discloses another level's values", async () => {
  const w = await fixture();
  const { id, owner, member, db, env } = w;
  const { record } = await mintAccessKey(env.auth.security.db, (await env.auth.$context).adapter, env.auth.security.audit, {
    userId: owner.id, organizationId: id, name: "Tests", scopes: ["context:write"], days: 1, requiresSelection: true,
  });
  const team = "tem_" + "b".repeat(26);
  const agent = "agt_" + "c".repeat(26);
  db.prepare("insert into orgTeam values (?,?,?,?,?)").run(team, id, "Reporters", 1, 1);
  db.prepare("insert into agentPrincipal(id,agentId,organizationId,name,status,appId,createdAt,updatedAt) values ('row',?,?,'Bot','active','govern',1,1)")
    .run(agent, id);
  const { binding } = await w.load();
  const adminLimit = proposal(binding, 0, { fact: "recipient", domains: "hidden.example" });
  adminLimit.delete("max");
  expect((await w.save(await w.review(adminLimit))).status).toBe(200);
  expect((await member.browser.fetch(w.url("workspace"))).status).toBe(404);
  const memberPage = await (await member.browser.fetch(w.url("me", { app: product }))).text();
  expect(memberPage).toContain("Other levels have input limits");
  expect(memberPage).not.toContain("hidden.example");
  for (const target of ["agent:" + agent, "team:" + team, "key:" + record.id]) {
    const start = target.startsWith("key:") ? 1 : 0;
    const fields = await w.review(proposal(binding, start, { target }));
    expect((await post(member.browser, fields)).status).toBe(404);
    expect((await w.save(fields)).status).toBe(200);
    const remove = await w.review(release(binding, start + 1, { target }), true);
    if (target.startsWith("key:")) db.prepare("update mcpAccessKey set revokedAt=1 where id=?").run(record.id);
    if (target.startsWith("team:")) db.prepare("delete from orgTeam where id=?").run(team);
    if (target.startsWith("agent:")) db.prepare("update agentPrincipal set status='revoked' where agentId=?").run(agent);
    expect((await w.save(amend(remove, { resume: "yes" }))).status).toBe(404);
  }
});

it.runIf(process.env.MCP_INPUT_WRITE === "1")("replays the real registration and membership compare-and-swap under simultaneous changes", async () => {
  const w = await fixture();
  const { db, owner, id } = w;
  const { binding } = await w.load();
  expect((await w.save(await w.review(proposal(binding)))).status).toBe(200);
  const form = amend(await w.review(proposal(binding, 1, { max: "4000" }), true), { resume: "yes" });
  const statements: { query: string; args: unknown[] }[] = [];
  const prepare = db.prepare.bind(db);
  const spy = vi.spyOn(db, "prepare").mockImplementation(query => {
    const stmt = prepare(query);
    if (query.includes('insert into "mcpBoundary"')) vi.spyOn(stmt, "all").mockImplementation((...args: unknown[]) => {
      statements.push({ query, args: args.flat() });
      return [];
    });
    return stmt;
  });
  try { expect((await w.save(form)).status).toBe(409); } finally { spy.mockRestore(); }
  expect(statements).toHaveLength(1);
  const { query, args } = statements[0]!;
  const execute = db.prepare(query);
  const expiry = args.indexOf(Number(form.get("until")));
  expect(expiry).toBeGreaterThan(0);
  const late = args.map((v, i) => i === expiry ? 1 : v);
  db.exec(`create temp table dropped(id integer);
    create temp trigger skipInputAudit before insert on auditLog
    when new.action='mcp_permissions.changed' and exists(select 1 from dropped)
    begin select raise(ignore); end;`);
  const edit = (sql: string, ...values: string[]) => {
    const statement = db.prepare(sql);
    return () => statement.run(...values);
  };
  const install = (field: string) => edit("update appInstallation set " + field + " where organizationId=? and appId=?", id, product);
  const client = (field: string) => edit("update oauthClient set " + field + " where softwareId=?", product);
  const axes = {
    role: edit("update member set role='member' where userId=? and organizationId=?", owner.id, id),
    verified: edit("update user set emailVerified=0 where id=?", owner.id),
    session: edit("update session set expiresAt='2020-01-01T00:00:00Z' where userId=?", owner.id),
    epoch: edit(`insert into membershipVersion (organizationId,userId,version) values (?,?,1)
      on conflict(organizationId,userId) do update set version=version+1`, id, owner.id),
    revision: edit("update mcpBoundary set revision=revision+1 where kind='workspace'"),
    source: edit("update mcpBoundary set boundary=boundary||' ' where kind='workspace'"),
    disabled: install("status='removed'"), scopes: install("scopes='[]'"), tools: install("tools='[]'"), grant: install("mcpGrant=null"),
    revoked: client("disabled=1"), name: client("name='Different'"), registered: client("scopes='[]'"), metadata: client("metadata='{}'"),
    audit: edit("insert into dropped values (1)"),
  };
  const effects = Object.values(axes);
  const state = db.prepare(`select inputRevision + 2*(select count(*) from auditLog where action='mcp_permissions.changed')
    + 4*(json_extract(boundary,'$.inputLimits[0].rules[0].max')=4000)
    from mcpBoundary where kind='workspace'`).pluck();
  const history: number[] = [];
  function visit(i: number, index: number) {
    if (i < effects.length) {
      visit(i + 1, index);
      db.exec("savepoint changed");
      effects[i]!();
      visit(i + 1, index | (1 << i));
      db.exec("rollback to changed; release changed");
      return;
    }
    for (const [bit, params] of [args, late].entries()) {
      db.exec("savepoint save");
      const before = Number(state.get());
      let rows = 0;
      try { rows = execute.all(...params).length; }
      catch (error) {
        if (!(error instanceof Error) || !error.message.includes("missing safety audit")) throw error;
      }
      history[index | (bit << i)] = Number(state.get()) - before + 8 * rows;
      db.exec("rollback to save; release save");
    }
  }
  visit(0, 0);
  expect(history).toHaveLength(65536);
  expect(history[0]).toBe(15);
  expect(history.slice(1).every(v => v === 0)).toBe(true);
  const digest = await mcpDigest(history.map(v => v.toString(16)).join(""));
  console.log("MCP_INPUT_WRITE " + JSON.stringify({ axes: [...Object.keys(axes), "expiry"], cases: history.length, digest }));
}, 120_000);
