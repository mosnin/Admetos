import { describe, expect, it } from "vitest";
import { pendingToolChanges, type ToolPolicyDeclaration as Policy } from "@admetos/contracts";
import measured from "../../../docs/sdk/v1/evidence/registration.json";
import { drainToolReleases, expireToolReviews, prepareToolReview } from "../src/tool-release.js";
import control from "../../../docs/sdk/v1/evidence/registration-control.json";
import { D1_QUERY_LIMIT, QUERY_LIMIT_MESSAGE, queryMeter, withQueryMeter } from "../src/queries.js";
import { manifest, operatorBrowser, registerThroughPage, setup, type Env } from "./helpers.js";

const previous: Policy[] = [{ name: "get", effect: "read" }, { name: "save", effect: "write" }];
const current: Policy[] = [{ name: "get", effect: "read" }, { name: "save", effect: "destructive" }, { name: "share", effect: "write" }];
const pins = [null, previous, current, [current[0]!], [current[0]!, current[1]!], [{ name: "removed", effect: "read" } as Policy]];
const product = (tools: Policy[]) => ({
  ...manifest({ id: "notebook" }) as object,
  mcp: { url: "https://notebook.example.com/mcp", tools },
});

function install(env: Env, size: number, diverse: boolean) {
  const add = env.sqlite.prepare(`insert into organization (id, name, slug, createdAt) values (?, 'Example', ?, 1)`);
  const grant = env.sqlite.prepare(`insert into "appInstallation"
    (id, organizationId, appId, scopes, status, installedBy, createdAt, updatedAt, tools)
    values (?, ?, ?, '[]', ?, 'owner', 1, 1, ?)`);
  const expected = new Map<string, { id: string; pending: number }>();
  const equal = new Map<string | null, number>();
  env.sqlite.transaction(() => {
    for (let i = 0; i <= size; ++i) {
      const pos = String(i).padStart(5, "0"), org = "org_" + pos, id = "ins_" + pos;
      const tools = diverse ? [...(pins[i % pins.length] ?? []), { name: "old" + pos, effect: "read" as const }] : pins[i % pins.length]!;
      const raw = tools === null ? null : JSON.stringify(tools);
      add.run(org, "workspace-" + pos);
      grant.run(id, org, "notebook", i === size ? "removed" : "active", raw);
      if (i === size) continue;
      if (!equal.has(raw)) equal.set(raw, pendingToolChanges(tools ?? [], current).length);
      expected.set(org, { id, pending: equal.get(raw)! });
    }
    grant.run("ins_other", "org_00000", "other", "active", null);
  })();
  return { expected, policies: equal.size };
}

async function trial(size: number, diverse = false) {
  const env = await setup();
  const browser = await operatorBrowser(env);
  await registerThroughPage(env, product(previous), { browser });
  const { expected, policies } = install(env, size, diverse);
  const bytes = () => env.sqlite.prepare(`select id, tools, status from "appInstallation" order by id`).all();
  const before = bytes();
  const change = () => withQueryMeter(async () => {
    await registerThroughPage(env, product(current), { browser });
    return queryMeter()!.used();
  }, { limit: D1_QUERY_LIMIT });
  const statements = await change();
  const notices = () => env.sqlite.prepare(`select organizationId, target, actorType, detail from "auditLog"
    where action = 'installation.tools_changed' order by seq`).all() as
    { organizationId: string; target: string; actorType: string; detail: string }[];
  const actual = notices(), seen = new Set<string>();
  let duplicate = 0, extra = 0, wrong = 0;
  for (const row of actual) {
    const match = expected.get(row.organizationId);
    if (!match) { extra++; continue; }
    if (seen.has(row.organizationId)) duplicate++;
    seen.add(row.organizationId);
    const detail = JSON.parse(row.detail);
    if (row.actorType !== "operator" || row.target !== "notebook" || detail.installationId !== match.id ||
        detail.pending !== match.pending || detail.added !== "share" || detail.tightened !== "save" ||
        detail.loosened || detail.removed) wrong++;
  }
  const unchanged = await change();
  expect(notices()).toEqual(actual);
  expect(bytes()).toEqual(before);
  env.sqlite.close();
  return { size, policies, statements, unchanged, notices: actual.length, missing: size - seen.size, duplicate, extra, wrong };
}

describe("audit of one product release across workspaces (ADR 0026)", () => {
  it("audits each active installation with work bounded by shared pins and address groups", async () => {
    const rows = [];
    for (const size of [1, 63, 64, 65, 99, 100, 101, 256, 4096]) rows.push(await trial(size));
    rows.push(await trial(256, true));
    expect(rows).toEqual(measured.observations);
    expect(control.observations.map(({ size, missing }) => size - missing)).toEqual(rows.map(({ size }) => Math.min(size, 100)));
    expect(rows.every((r) => r.missing === 0 && r.notices === r.size)).toBe(true);
    expect(rows.every((r) => !r.wrong && !r.duplicate && !r.extra)).toBe(true);
  }, 90_000);
});

function delivery(env: Env) {
  const db = env.auth.security.db;
  const { sqlite } = env;
  const count = (query: string) => sqlite.prepare("select count(*) from " + query).pluck().get();
  return {
    capture: async (next: Policy[] = current, prior: Policy[] = previous) => {
      const metadata = (mcpTools: Policy[], admetosReview?: string) =>
        JSON.stringify({ admetos: { appId: "notebook", firstParty: false, mcpTools }, admetosReview });
      sqlite.prepare(`insert or ignore into oauthClient (id,clientId,softwareId,applicationType,metadata,redirectUris)
        values ('web','cl_notebook','notebook','web',?,'[]')`).run(metadata(prior));
      const revision = sqlite.prepare(`select json_extract(metadata, '$.admetosReview') from oauthClient
        where clientId='cl_notebook'`).pluck().get() as string | null;
      const review = await prepareToolReview(db, {
        appId: "notebook", actorId: "usr_operator", ip: "192.0.2.9", clientId: "cl_notebook",
        previous: prior, revision, declarations: next,
      });
      sqlite.prepare(`update oauthClient set metadata = ? where clientId='cl_notebook'`).run(metadata(next, review.id));
    },
    drain: (app?: string) => drainToolReleases(db, app),
    jobs: () => count("toolRelease"),
    groups: () => count("toolReleaseGroup"),
    registrations: () => count("auditLog where action='operator.tools_published'"),
    notices: () => count("auditLog where action='installation.tools_changed'"),
  };
}

describe("durable workspace audit delivery", () => {
  it("keeps registration and capture together, then appends a whole SQL page or none", async () => {
    const env = await setup();
    const { capture, drain, registrations, notices, jobs, groups } = delivery(env);
    install(env, 513, false);
    env.sqlite.exec(`create trigger fail_group before insert on toolReleaseGroup
      begin select raise(abort, 'capture interrupted'); end;`);
    await expect(capture()).rejects.toThrow(/capture interrupted/);
    expect([registrations(), jobs(), groups(), notices()]).toEqual([0, 0, 0, 0]);
    env.sqlite.exec("drop trigger fail_group");
    await capture();
    expect([registrations(), jobs(), groups(), notices()]).toEqual([1, 1, 6, 0]);
    expect(env.sqlite.prepare("select ip from toolRelease").pluck().get()).toBeNull();

    env.sqlite.exec(`create trigger fail_audit before insert on auditLog
      when new.action='installation.tools_changed' and new.organizationId='org_00325'
      begin select raise(abort, 'delivery interrupted'); end;`);
    await expect(drain()).rejects.toThrow(/delivery interrupted/);
    expect([jobs(), groups(), notices()]).toEqual([1, 6, 0]);
    env.sqlite.exec("drop trigger fail_audit");
    expect(await drain("other")).toBe(0);
    expect(await drain()).toBe(6);
    expect([jobs(), groups(), notices()]).toEqual([0, 0, 513]);
    expect(await drain()).toBe(0);
  });

  it("survives interruption at both sides of a page, a later approval, removal and a second release", async () => {
    const env = await setup();
    const { capture, drain, registrations, notices, jobs, groups } = delivery(env);
    const { expected } = install(env, 257, true);
    await capture();
    for (const limit of [2, 3]) {
      await expect(withQueryMeter(() => drain(), { limit })).rejects.toThrow(QUERY_LIMIT_MESSAGE);
      const written = limit === 2 ? 0 : 32;
      expect([notices(), groups(), jobs()]).toEqual([written, 257 - written, 1]);
    }
    // Original grants can even disappear entirely before replay.
    env.sqlite.prepare("update appInstallation set tools = ? where appId = 'notebook'").run(JSON.stringify(current));
    env.sqlite.prepare("delete from organization where id = 'org_00123'").run();
    await capture(previous, current);
    expect(registrations()).toBe(2);
    await Promise.all([drain(), drain("notebook")]);
    await drain();
    expect([notices(), groups(), jobs()]).toEqual([513, 0, 0]);
    const rows = env.sqlite.prepare(`select organizationId, detail from auditLog where action = 'installation.tools_changed'
      order by seq`).all() as { organizationId: string; detail: string }[];
    const first = rows.slice(0, 257);
    expect(new Set(first.map((row) => row.organizationId))).toEqual(new Set(expected.keys()));
    for (const row of first) expect(JSON.parse(row.detail)).toMatchObject({ pending: expected.get(row.organizationId)!.pending, added: "share" });
    for (const row of rows.slice(257)) {
      expect(row.organizationId).not.toBe("org_00123");
      expect(JSON.parse(row.detail)).toMatchObject({ pending: 1, removed: "share" });
    }
  });

  it("stops at the per-invocation bound, resumes and uses the app and release indexes", async () => {
    const env = await setup();
    const { capture, drain, notices, jobs, groups } = delivery(env);
    install(env, 257, true);
    await capture();
    const cost = await withQueryMeter(async () => {
      expect(await drain()).toBe(256);
      return queryMeter()!.used();
    });
    expect(cost).toBe(24);
    expect([notices(), groups(), jobs()]).toEqual([256, 1, 1]);
    expect(await drain()).toBe(1);
    expect([notices(), groups(), jobs()]).toEqual([257, 0, 0]);
    const plan = (query: string) => (env.sqlite.prepare("EXPLAIN QUERY PLAN " + query).all() as { detail: string }[])
      .map((row) => row.detail).join(" ");
    expect(plan(`select id, organizationId, tools from appInstallation where appId='notebook' and status='active'`))
      .toContain("appInstallation_app_status_idx");
    expect(plan(`select id, declarations from toolRelease where appId='notebook' order by seq limit 1`))
      .toContain("toolRelease_app_seq_idx");
    expect(plan(`select seq, pin from toolReleaseGroup where releaseId='release' order by seq limit 32`))
      .toContain("toolReleaseGroup_release_seq_idx");
  });
});

describe("publication of the installed app policy", () => {
  it("keeps the policy and its notices together when a later secret rotation fails", async () => {
    const env = await setup();
    const browser = await operatorBrowser(env);
    const first = await registerThroughPage(env, product(previous), { browser });
    install(env, 2, false);
    const snapshot = delivery(env);
    const live = () => env.sqlite.prepare(`select json_extract(metadata, '$.admetos.mcpTools')
      from oauthClient where clientId = ?`).pluck().get(first.clientId);
    expect(live()).toBe(JSON.stringify(previous));
    env.sqlite.exec(`create trigger interrupt_rotation before update of clientSecret on oauthClient
      when new.clientSecret is not old.clientSecret
      begin select raise(abort, 'interrupted after policy update'); end;`);
    await expect(registerThroughPage(env, product(current), { browser, rotate: true })).rejects.toThrow(/Check the client and operator audit/);
    expect(live()).toBe(JSON.stringify(current));
    expect(env.sqlite.prepare("select count(*) from auditLog where action='operator.app_registered'").pluck().get()).toBe(1);
    expect([snapshot.registrations(), snapshot.jobs(), snapshot.notices()]).toEqual([1, 1, 0]);
    env.sqlite.exec("drop trigger interrupt_rotation");
    await registerThroughPage(env, product(current), { browser });
    expect(await snapshot.drain()).toBe(2);
    expect(snapshot.notices()).toBe(2);
  });
});

describe("publication preconditions", () => {
  it("rolls back the provider change on failed capture and publishes removal of the last tool", async () => {
    const env = await setup();
    const browser = await operatorBrowser(env);
    const first = await registerThroughPage(env, product(previous), { browser });
    install(env, 2, false);
    const { sqlite } = env;
    const { registrations, groups, notices } = delivery(env);
    const live = () => sqlite.prepare("select metadata from oauthClient where clientId=?").pluck().get(first.clientId) as string;
    const before = live();
    sqlite.exec(`create trigger reject_capture before insert on toolReleaseGroup
      begin select raise(abort, 'interrupted while capturing'); end;`);
    await expect(registerThroughPage(env, product(current), { browser })).rejects.toThrow(/Registration did not finish/);
    expect(live()).toBe(before);
    expect([registrations(), groups(), notices()]).toEqual([0, 0, 0]);
    sqlite.exec("drop trigger reject_capture");
    await registerThroughPage(env, product([]), { browser });
    expect(JSON.parse(live()).admetos.mcpTools).toBeUndefined();
    expect([registrations(), groups(), notices()]).toEqual([1, 0, 2]);
    const details = sqlite.prepare("select detail from auditLog where action='installation.tools_changed'").pluck().all();
    for (const detail of details) expect(JSON.parse(detail as string)).toMatchObject({ removed: "get save", pending: 0 });
    await registerThroughPage(env, product([]), { browser });
    expect([registrations(), notices()]).toEqual([1, 2]);
  });

  it("rejects stale, wrong-client, unreviewed and expired writes including a return to identical policy bytes", async () => {
    const env = await setup();
    const browser = await operatorBrowser(env);
    const first = await registerThroughPage(env, product(previous), { browser });
    install(env, 1, false);
    const { sqlite } = env;
    const { db, audit } = env.auth.security;
    const actorId = "usr_operator";
    const live = () => JSON.parse(sqlite.prepare("select metadata from oauthClient where clientId=?").pluck().get(first.clientId) as string);
    const prepare = (revision: string | null, declarations = current, clientId = first.clientId) =>
      prepareToolReview(db, { actorId, ip: "192.0.2.2", clientId, appId: "notebook", previous, revision, declarations });
    const publish = (tools: Policy[], id?: string) => {
      const stored = live();
      const next = JSON.stringify({ ...stored, admetosReview: id, admetos: { ...stored.admetos, mcpTools: tools } });
      sqlite.prepare("update oauthClient set metadata=? where clientId=?").run(next, first.clientId);
    };
    const stale = await prepare(null, previous);
    const wrong = await prepare(null, current, "another");
    const expired = await prepare(null);
    sqlite.prepare("update toolReview set expires=0 where id=?").run(expired.id);
    expect(() => publish(current, expired.id)).toThrow(/review no longer matches/);
    await expireToolReviews(db);
    expect(sqlite.prepare("select 1 from toolReview where id=?").get(expired.id)).toBeUndefined();
    expect(() => publish(current)).toThrow(/review no longer matches/);
    expect(() => publish(current, wrong.id)).toThrow(/review no longer matches/);
    const winner = await prepare(null);
    expect(() => publish([previous[0]!], winner.id)).toThrow(/review no longer matches/);
    expect(live().admetos.mcpTools).toEqual(previous);
    await audit.forget(actorId);
    publish(current, winner.id);
    expect(() => publish(previous, stale.id)).toThrow(/review no longer matches/);
    const back = await prepareToolReview(db, {
      actorId: "usr_second", ip: "192.0.2.3", appId: "notebook", clientId: first.clientId, previous: current,
      revision: winner.id, declarations: previous,
    });
    publish(previous, back.id);
    expect(live().admetos.mcpTools).toEqual(previous);
    expect(() => publish(previous, stale.id)).toThrow(/review no longer matches/);
    expect(() => publish(current, winner.id)).toThrow(/review no longer matches/);
    expect(JSON.stringify(live())).not.toMatch(/usr_operator|usr_second|192\.0\.2|toolRelease/);
    expect(await drainToolReleases(db)).toBe(2);
    expect(sqlite.prepare(`select actorId,ip from auditLog where action='installation.tools_changed' order by seq`).all())
      .toEqual([{ actorId, ip: null }, { actorId: "usr_second", ip: "192.0.2.3" }]);
    expect(sqlite.prepare("select count(*) from toolReview where ip is not null").pluck().get()).toBe(0);
  });
});

it("returns a stale review to the operator before applying an obsolete manifest", async () => {
  const env = await setup();
  const browser = await operatorBrowser(env);
  await registerThroughPage(env, product(previous), { browser });
  install(env, 2, false);
  const text = JSON.stringify(product([]));
  const review = await (await browser.post("/operator/apps/review", { manifest: text })).text();
  const reviewed = /name="reviewed" value="([^"]+)"/.exec(review)?.[1];
  expect(reviewed).toMatch(/^sha256:[a-f0-9]{64}$/);
  await registerThroughPage(env, product(current), { browser });
  const stale = await browser.post("/operator/apps", { manifest: text, reviewed: reviewed! });
  expect(stale.status).toBe(400);
  expect(await stale.text()).toContain("registration changed since review");
  expect(delivery(env).notices()).toBe(2);
  const policy = env.sqlite.prepare(`select json_extract(metadata, '$.admetos.mcpTools') from oauthClient
    where softwareId='notebook'`).pluck().get();
  expect(policy).toBe(JSON.stringify(current));
});
