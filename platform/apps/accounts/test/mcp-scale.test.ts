import { expect, it, vi } from "vitest";
import { MCP_CATALOG_PAGE_SIZE, mcpAccess, mcpBinding } from "@admetos/contracts";
import { catalogWindow, mcpCatalog, mcpCatalogPage, permitted, productsFor } from "../src/mcp-directory.js";
import { registerDirectory } from "./mcp-page-fixture.js";
import type { Subject } from "../src/mcp.js";
import { installedAppNames, listInstallations } from "../src/installations.js";
import { ISSUER, org, setup } from "./helpers.js";

it("pairs each installation with one live registration in a single directory query per block", async ({ onTestFinished }) => {
  const env = await setup();
  const acme = await org(env, "acme");
  const count = 1000;
  const install = env.sqlite.prepare(`insert into "appInstallation"
    ("id","organizationId","appId","scopes","status","installedBy","createdAt","updatedAt","tools","mcpGrant")
    values (?,?,?,?,'active',?,?,?,?,?)`);
  const register = env.sqlite.prepare(`insert into "oauthClient"
    ("id","clientId","softwareId","applicationType","redirectUris","name","metadata","scopes","disabled")
    values (?,?,?,'web','[]',?,?,?,?)`);
  const scopes = JSON.stringify(["context:read"]);
  const at = Date.now();
  const declarations = [{ name: "search", effect: "read" }];
  env.sqlite.transaction(() => {
    for (let i = 0; i < count; i++) {
      const id = "notes-" + String(i).padStart(4, "0");
      const meta = { admetos: { appId: id, firstParty: true, mcpUrl: "https://" + id + ".example.org/mcp", mcpTools: declarations } };
      register.run("row-" + id, "cl-" + id, id, "Notes " + i, JSON.stringify(meta), scopes, i === 900 ? 1 : 0);
      install.run("install-" + id, acme.id, id, scopes, acme.owner.id, at, at, JSON.stringify(declarations), JSON.stringify({ agents: [], url: meta.admetos.mcpUrl, v: 1 }));
    }
  })();
  const adapter = (await env.auth.$context).adapter;
  const db = env.auth.security.db;
  const queries = vi.spyOn(env.sqlite, "prepare");
  onTestFinished(() => { queries.mockRestore(); });
  function checkPlan(statement: string, ...params: (string | number)[]) {
    const plan = env.sqlite.prepare("explain query plan " + statement).all(...params) as { detail: string }[];
    const lines = plan.map(row => row.detail).join("\n");
    expect(lines).toContain("oauthClient_softwareId_applicationType_idx");
    expect(lines).toMatch(/SEARCH i USING INDEX appInstallation_/);
    expect(lines).not.toMatch(/SCAN [wic]\b|TEMP B-TREE/);
  }
  const entries = await productsFor(db, acme.id);
  expect(entries).toHaveLength(count - 1);
  expect(new Set(entries.map((a) => a.id)).size).toBe(entries.length);
  expect(entries.at(-1)).toMatchObject({ id: "notes-0999", tools: [{ name: "search", effect: "read" }] });
  expect(queries).toHaveBeenCalledTimes(Math.floor(count / 80) + 1);
  for (const [statement] of queries.mock.calls) {
    expect(statement).toMatch(/from "appInstallation" i\s+left join "oauthClient" c/);
    expect(statement).not.toMatch(/select \*|clientSecret|redirectUris|jwks|installedBy|removedBy/i);
  }
  queries.mockClear();
  expect(await productsFor(db, acme.id, "notes-0999")).toEqual([entries.at(-1)]);
  expect(queries).toHaveBeenCalledTimes(1);
  checkPlan(queries.mock.calls[0]![0], acme.id, "active", "notes-0999", 1);
  expect(await productsFor(db, acme.id, "notes-0900")).toEqual([]);
  expect(await productsFor(db, "other", "notes-0999")).toEqual([]);
  const subject: Subject = {
    kind: "person", org: { id: acme.id, name: "Acme", slug: "acme", role: "owner" }, userId: acme.owner.id,
    scopes: ["context:read"], clientId: "fixture", exp: 2_000_000_000,
  };
  queries.mockClear();
  const access = mcpAccess([]);
  const first = await mcpCatalogPage(db, subject, access);
  expect(first.apps).toHaveLength(MCP_CATALOG_PAGE_SIZE);
  expect(queries).toHaveBeenCalledTimes(1);
  checkPlan(queries.mock.calls[0]![0], acme.id, "active", "context:read", MCP_CATALOG_PAGE_SIZE + 1);
  const actual = first.apps.map(a => a.id);
  let after = first.next;
  for (let n = 0; after && n < 100; n++) {
    const page = await mcpCatalogPage(db, subject, access, after);
    expect(page.apps.length).toBeLessThanOrEqual(MCP_CATALOG_PAGE_SIZE);
    expect(page.apps.every(a => a.id > after!)).toBe(true);
    actual.push(...page.apps.map(a => a.id));
    after = page.next;
  }
  expect(actual).toEqual(entries.map(a => a.id));
  // Narrow the same actor after page 1. Only the last app is now in view.
  const last = entries.at(-1)!;
  const narrow = mcpAccess([{ version: 1, mode: "custom", graph: false, apps: [
    { app: last.id, binding: await mcpBinding(last), scopes: ["context:read"], tools: ["search"] },
  ] }]);
  queries.mockClear();
  const lastPage = await mcpCatalogPage(db, subject, narrow, first.next);
  expect(lastPage.apps.map(a => a.id)).toEqual([last.id]);
  expect(lastPage.next).toBeUndefined();
  expect(queries).toHaveBeenCalledTimes(1);
  queries.mockClear();
  const denied = await mcpCatalogPage(db, subject, mcpAccess([{ mode: "off", version: 1 }]), first.next);
  expect(denied.apps).toEqual([]);
  expect(queries).not.toHaveBeenCalled();
  // An unpaged compatibility request must also honor exact candidates.
  queries.mockClear();
  expect((await mcpCatalog(db, subject, narrow)).map(app => app.id)).toEqual([last.id]);
  expect(queries).toHaveBeenCalledTimes(1);
  queries.mockClear();
  expect(await mcpCatalog(db, subject, narrow, "notes-0000")).toEqual([]);
  expect(queries).not.toHaveBeenCalled();
  // The permission form must stay bounded too. Saving one page must
  // neither forget another page nor let the browser add hidden grants.
  const browser = acme.owner.browser;
  const view = async (extra = "") => (await browser.fetch("/mcp-permissions?org=acme" + extra)).text();
  const save = (values: Record<string, string>) => browser.fetch("/mcp-permissions", {
    method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ org: "acme", target: "me", preset: "custom", ...values }).toString(),
  });
  const form = await view();
  expect(form.match(/name="binding\./g)).toHaveLength(12);
  expect(form).toContain("after=notes-0011");
  expect(form).not.toContain("notes-0999");
  const select = async (i: number) => {
    const entry = entries[i]!;
    return { ["binding." + entry.id]: await mcpBinding(entry), tool: entry.id + "_search", scope: entry.id + "/context:read" };
  };
  expect((await save({ revision: "0", ...await select(0) })).status).toBe(200);
  const second = await view("&after=notes-0011");
  expect(second).toContain("Saved elsewhere");
  expect(second).toContain('name="binding.notes-0012"');
  expect((await save({ revision: "1", after: "notes-0011", ...await select(count - 2) })).status).toBe(400);
  expect((await save({ revision: "1", after: "notes-0011", ...await select(12) })).status).toBe(200);
  const filtered = await view("&app=notes-0999");
  expect(filtered.match(/name="binding\./g)).toHaveLength(1);
  expect(filtered).toContain("notes-0999");
  expect(filtered).toContain("notes-0000");
  expect(filtered).toContain("notes-0012");
  const preview = await save({ revision: "2", app: "notes-0999", intent: "preview", remove: "notes-0012", ...await select(count - 2) });
  const review = await preview.text();
  expect(review).toContain("Forget saved selections on other pages · notes-0012");
  expect(review).toContain('name="remove" value="notes-0012" checked');
  expect(review).not.toContain('name="remove" value="notes-0000" checked');
  expect((await save({ revision: "2", app: "notes-0999", remove: "notes-0012", ...await select(count - 2) })).status).toBe(200);
  const saved = env.sqlite.prepare('select boundary from "mcpBoundary" where kind = ?').get("person") as { boundary: string };
  expect(JSON.parse(saved.boundary).apps.map((a: { app: string }) => a.app)).toEqual(["notes-0000", "notes-0999"]);
  expect((await browser.fetch("/mcp-permissions?org=acme&app=notes-0000&after=notes-0011")).status).toBe(404);
  if (process.env.MCP_BENCH) {
    for (const id of [undefined, "page", "notes-0999"]) {
      const samples: number[] = [];
      for (let i = 0; i < 45; i++) {
        queries.mockClear();
        const start = performance.now();
        const rows = id === "page" ? (await mcpCatalogPage(db, subject, access)).apps : await productsFor(db, acme.id, id);
        if (i >= 5) samples.push(performance.now() - start);
        expect(rows.length).toBe(id === "page" ? MCP_CATALOG_PAGE_SIZE : id ? 1 : count - 1);
      }
      samples.sort((a, b) => a - b);
      console.log(JSON.stringify({ installations: count, strategy: id === "page" ? "page" : id ? "targeted" : "all", queries: queries.mock.calls.length,
        samples: samples.length, p50Ms: samples[19], p95Ms: samples[37] }));
    }
  }

  // A second web client, even a disabled one with identical metadata,
  // makes a software id ambiguous. A native client never competes here.
  env.sqlite.exec(`insert into oauthClient (id,clientId,softwareId,applicationType,redirectUris,name,metadata,scopes,disabled)
    select 'extra','extra',softwareId,'native','[]',name,metadata,scopes,0 from oauthClient where softwareId='notes-0999'`);
  expect(await productsFor(db, acme.id, last.id)).toEqual([last]);
  env.sqlite.exec("update oauthClient set applicationType = 'web' where id = 'extra'");
  expect(await productsFor(db, acme.id, last.id)).toEqual([]);
  expect((await mcpCatalogPage(db, subject, narrow)).apps).toEqual([]);
  env.sqlite.exec("update oauthClient set disabled = 1 where id = 'extra'");
  expect(await mcpCatalog(db, subject, access, last.id)).toEqual([]);
  env.sqlite.exec("delete from oauthClient where id = 'extra'");
  expect(await productsFor(db, acme.id, last.id)).toEqual([last]);
  // Even an entire block of invisible rows advances the internal keyset.
  env.sqlite.exec("update oauthClient set disabled=1 where softwareId < 'notes-0973'");
  const sparse = await mcpCatalogPage(db, subject, access);
  expect(sparse.apps.map(a => a.id)).toEqual(entries.slice(-27, -3).map(a => a.id));
  expect((await mcpCatalogPage(db, subject, access, sparse.next)).apps.map(a => a.id)).toEqual(entries.slice(-3).map(a => a.id));
  env.sqlite.exec("update oauthClient set disabled=0 where softwareId < 'notes-0973' and softwareId <> 'notes-0900'");
  // The ordinary install screen still lists legacy applications. The MCP
  // directory can skip an arbitrary run of unreviewed rows in the index.
  env.sqlite.exec(`update appInstallation set mcpGrant = null where appId < 'notes-0998';
    update appInstallation set mcpGrant = '{}' where appId = 'notes-0998'`);
  expect(await listInstallations(adapter, acme.id)).toHaveLength(count);
  queries.mockClear();
  const names = await installedAppNames(adapter, acme.id);
  expect(names.size).toBe(count);
  expect(names.get("notes-0900")).toBe("notes-0900");
  expect(names.get("notes-0999")).toBe("Notes 999");
  expect(queries).toHaveBeenCalledTimes(2 * Math.ceil(count / 80));
  queries.mockClear();
  expect(await mcpCatalogPage(db, subject, access)).toMatchObject({ apps: [{ id: "notes-0999" }] });
  expect(queries).toHaveBeenCalledTimes(1);
  queries.mockClear();
  expect(await productsFor(db, acme.id)).toEqual([entries.at(-1)]);
  expect(queries).toHaveBeenCalledTimes(1);
}, process.env.MCP_BENCH ? 120_000 : 30_000);
it("prefilters impossible scope matches and returns exactly the same admitted apps and visible cursors", async ({ onTestFinished }) => {
  const env = await setup();
  const acme = await org(env, "acme");
  const db = env.auth.security.db;
  const count = 1000;
  const install = env.sqlite.prepare(`insert into "appInstallation"
    ("id","organizationId","appId","scopes","status","installedBy","createdAt","updatedAt","tools","mcpGrant")
    values (?,?,?,?,'active',?,?,?,?,?)`);
  const register = env.sqlite.prepare(`insert into "oauthClient"
    ("id","clientId","softwareId","applicationType","redirectUris","name","metadata","scopes","disabled")
    values (?,?,?,'web','[]',?,?,?,?)`);
  const at = Date.now();
  const tools = [{ name: "get_result", effect: "read" }];
  const first = "context:read", second = "drive:read";
  const both = [first, second];
  env.sqlite.transaction(() => {
    for (let i = 0; i < count; i++) {
      const id = "notes-" + String(i).padStart(4, "0");
      const tail = i >= 966;
      const url = "https://" + id + ".example.org/mcp";
      const meta = { admetos: {
        appId: id, firstParty: true, mcpUrl: url, mcpTools: tools, agentScopes: i === 969 ? [] : both,
      } };
      const saved = JSON.stringify({ agents: tail ? both : [], url, v: 1 });
      register.run("row-" + id, "cl-" + id, id, "Notes " + i, JSON.stringify(meta), JSON.stringify(i === 968 ? [first] : both), i === 967 ? 1 : 0);
      install.run("ins-" + id, acme.id, id, JSON.stringify(tail ? both : [first]), acme.owner.id, at, at, JSON.stringify(tools), saved);
    }
  })();
  const queries = vi.spyOn(env.sqlite, "prepare");
  onTestFinished(() => { queries.mockRestore(); });
  const orgClaim = { id: acme.id, name: "Acme", slug: "acme", role: "owner" as const };
  const user = (scopes: string[]): Subject => ({
    kind: "person", org: orgClaim, userId: acme.owner.id, scopes, clientId: "fixture", exp: 2_000_000_000,
  });
  const agent = (scopes: string[]): Subject => ({
    kind: "agent", org: orgClaim, agentId: "agt_12345678", app: "govern", name: "Fixture", scopes, clientId: "fixture", exp: 2_000_000_000,
  });
  const access = mcpAccess([]);
  // Unfiltered control uses the same SQL join, decoding and evaluator.
  const page = (hint: boolean, who: Subject, after?: string) => hint
    ? mcpCatalogPage(db, who, access, after)
    : catalogWindow(db, acme.id, undefined, after, MCP_CATALOG_PAGE_SIZE, rows => permitted(rows, who, access));
  for (const [kind, who] of [
    ["dense", user([first])], ["person", user([second])], ["agent", agent(both)], ["no-overlap", agent(["cards:pay"])],
  ] as const) {
    const expected = await page(false, who);
    queries.mockClear();
    const actual = await page(true, who);
    expect(actual).toEqual(expected);
    // An extra SQL block is necessary when the registration has
    // narrowed a scope or agent approval since the installed review.
    expect(queries.mock.calls.length).toBeLessThanOrEqual(2);
    if (kind === "person" || kind === "agent") {
      expect(actual.apps[0]?.id).toEqual("notes-0966");
      expect(actual.apps).toHaveLength(MCP_CATALOG_PAGE_SIZE);
      expect(actual.next).toBe(actual.apps.at(-1)?.id);
      expect(actual.apps.some(a => a.id === "notes-0967")).toBe(false);
      expect(actual.apps.some(a => a.id === (kind === "person" ? "notes-0968" : "notes-0969"))).toBe(false);
      expect(await page(true, who, actual.next)).toEqual(await page(false, who, actual.next));
    } else if (kind === "no-overlap") expect(actual.apps).toHaveLength(0);
    if (!process.env.MCP_BENCH) continue;
    const samples: number[][] = [[], []];
    const statements = [0, 0];
    for (let i = 0; i < 45; i++) {
      for (const variant of i % 2 ? [0, 1] : [1, 0]) {
        queries.mockClear();
        const start = performance.now();
        const result = await page(variant === 1, who);
        if (i >= 5) samples[variant]!.push(performance.now() - start);
        statements[variant] = queries.mock.calls.length;
        expect(result).toEqual(expected);
      }
    }
    const [prior, current] = samples.map((series, i) => {
      series.sort((a, b) => a - b);
      return { queries: statements[i], samples: series.length, p50Ms: series[19], p95Ms: series[37] };
    });
    console.log("MCP_SPARSE", JSON.stringify({ kind, installations: count, returned: actual.apps.length, prior, current }));
  }

  // Declared but stale scope data must never admit a tool. Noncanonical
  // and malformed stored rows still go through the normal validation path.
  env.sqlite.exec(`update appInstallation set scopes = 'not JSON' where appId = 'notes-0966';
    update appInstallation set mcpGrant = 'incorrect' where appId = 'notes-0970';
    update appInstallation set scopes = '["drive\\u003aread"]' where appId = 'notes-0971';
    update appInstallation set scopes = '["drive:read", 0, false]' where appId = 'notes-0972';`);
  for (const member of [user, agent]) {
    for (const scopes of [[], ["openid", "org:admin"], [second], [second, second, "cards:pay"], both]) {
      const who = member(scopes);
      const current = await page(true, who, "notes-0965");
      expect(current).toEqual(await page(false, who, "notes-0965"));
      if (scopes.includes(second)) {
        expect(current.apps.map(a => a.id)).toContain("notes-0971");
        expect(current.apps.map(a => a.id)).not.toContain("notes-0970");
      }
    }
  }
  queries.mockClear();
  expect((await page(true, user(["openid"]))).apps).toHaveLength(0);
  expect(queries).not.toHaveBeenCalled();
}, process.env.MCP_BENCH ? 120_000 : 30_000);
it("matches the exact two-scope intersection across installations, registrations and agent pins", async () => {
  const env = await setup();
  const { id: orgId, owner } = await org(env, "acme");
  const db = env.auth.security.db;
  const install = env.sqlite.prepare(`insert into "appInstallation"
    (id,organizationId,appId,scopes,status,installedBy,createdAt,updatedAt,tools,mcpGrant)
    values (?,?,?,?,'active',?,1,1,?,?)`);
  const register = env.sqlite.prepare(`insert into "oauthClient"
    (id,clientId,softwareId,applicationType,redirectUris,metadata,scopes)
    values (?,?,?,'web','[]',?,?)`);
  const mask = (value: number) => ["context:read", "drive:read"].filter((_, i) => value & (1 << i));
  const tools = [{ name: "find", effect: "read" }];
  const entries = Array.from({ length: 256 }, (_, i) => ({
    app: "grid-" + String(i).padStart(3, "0"), installed: i & 3, registered: (i >> 2) & 3,
    pinned: (i >> 4) & 3, live: (i >> 6) & 3,
  }));
  env.sqlite.transaction(() => {
    for (const { app, installed, registered, pinned, live } of entries) {
      const url = "https://" + app + ".example.org/mcp";
      install.run(app, orgId, app, JSON.stringify(mask(installed)), owner.id, JSON.stringify(tools),
        JSON.stringify({ agents: mask(pinned), url, v: 1 }));
      register.run(app, app, app, JSON.stringify({
        admetos: { appId: app, firstParty: true, mcpUrl: url, mcpTools: tools, agentScopes: mask(live) },
      }), JSON.stringify(mask(registered)));
    }
  })();
  let checked = 0;
  const principal = { org: { id: orgId, name: "Acme", slug: "acme", role: "owner" as const }, clientId: "fixture", exp: 2_000_000_000 };
  for (const agent of [false, true]) for (let held = 0; held < 4; held++) {
    const claims = { ...principal, scopes: [...mask(held), "openid"] };
    const who: Subject = agent
      ? { kind: "agent", agentId: "agt_12345678", app: "govern", name: "Fixture", ...claims }
      : { kind: "person", userId: owner.id, ...claims };
    const expected = entries.flatMap(({ app, installed, registered, pinned, live }) => {
      const scopes = mask(held & installed & registered & (agent ? pinned & live : 3));
      return scopes.length ? [{ id: app, scopes }] : [];
    });
    let offset = 0;
    let after: string | undefined;
    do {
      const result = await mcpCatalogPage(db, who, mcpAccess([]), after);
      const end = offset + MCP_CATALOG_PAGE_SIZE;
      expect(result.apps.map(({ id, scopes }) => ({ id, scopes }))).toEqual(expected.slice(offset, end));
      expect(result.next).toBe(end < expected.length ? expected[end - 1]!.id : undefined);
      after = result.next;
      offset = end;
    } while (after);
    checked += entries.length;
  }
  expect(checked).toBe(2048);
});

it("bounds private discovery by whole authorized grants before effect projection", async () => {
  const env = await setup();
  try {
    const acme = await org(env, "acme");
    const db = env.auth.security.db;
    const subject: Subject = {
      kind: "person", org: { id: acme.id, name: "Acme", slug: "acme", role: "owner" }, userId: acme.owner.id,
      scopes: ["context:read"], clientId: "fixture", exp: 2_000_000_000,
    };
    const counts = [500, 500, 500, 500, 48, 1, 500];
    registerDirectory(env, acme, counts);
    const full = mcpAccess([]);
    const sizes = (page: Awaited<ReturnType<typeof mcpCatalogPage>>) => page.apps.map(app => app.tools.length);
    const first = await mcpCatalogPage(db, subject, full, undefined, "private");
    expect(sizes(first)).toEqual(counts.slice(0, 5));
    expect(first.next).toBe("notes-4");
    const last = await mcpCatalogPage(db, subject, full, first.next, "private");
    expect(sizes(last)).toEqual([1, 500]);
    expect(last.next).toBeUndefined();
    for (const mode of ["browse", "public"] as const) {
      const page = await mcpCatalogPage(db, subject, full, undefined, mode);
      expect(sizes(page)).toEqual(counts);
      expect(page.next).toBeUndefined();
    }
    // The visible position is a lower bound, even if the anchor and
    // the next grant disappear before continuing.
    env.sqlite.exec("update oauthClient set disabled=1 where softwareId in ('notes-4','notes-5')");
    expect(sizes(await mcpCatalogPage(db, subject, full, first.next, "private"))).toEqual([500]);
    const reduced = await mcpCatalogPage(db, subject, full, undefined, "private");
    expect(reduced.next).toBe("notes-3");
    const denied = mcpAccess([{ mode: "off", version: 1 }]);
    expect(sizes(await mcpCatalogPage(db, subject, denied, first.next, "private"))).toEqual([]);
  } finally { env.sqlite.close(); }
}, 30_000);

it("preserves sparse ordering across SQL, projection and cursor boundaries", async () => {
  const env = await setup();
  try {
    const acme = await org(env, "acme");
    const counts = [9, 11, 4, 8, 12, 6, 10];
    registerDirectory(env, acme, counts);
    const all = counts.map((n, i) => ({ id: "notes-" + i, count: i % 2 ? n : 2 }));
    const db = env.auth.security.db;
    const who: Subject = {
      kind: "person", org: { id: acme.id, name: "Acme", slug: "acme", role: "owner" }, userId: acme.owner.id,
      scopes: ["context:read"], clientId: "fixture", exp: 2_000_000_000,
    };
    const access = mcpAccess([]);
    let walks = 0;
    for (let mask = 0; mask < 1 << all.length; mask++) {
      const visible = all.filter((_, i) => mask & (1 << i));
      const grant = new Map(visible.map(({ id, count }) => [id, count]));
      for (const filter of [undefined, all.map(app => app.id)]) {
        for (const prefetchTools of [0, undefined, Infinity]) {
          let pos = 0;
          let after: string | undefined;
          do {
            const page = await catalogWindow(db, acme.id, filter, after, 3, async products => {
              const entries = await permitted(products, who, access);
              return entries.filter(a => grant.has(a.id)).map(a => ({ id: a.id, tools: a.tools.slice(0, grant.get(a.id)) }));
            }, { maxTools: 13, prefetchTools });
            const start = pos;
            let used = 0;
            while (pos < visible.length && pos - start < 3 && used + visible[pos]!.count <= 13) {
              used += visible[pos++]!.count;
            }
            expect(page.apps.map(a => [a.id, a.tools.length])).toEqual(visible.slice(start, pos).map(a => [a.id, a.count]));
            expect(page.next).toBe(pos === visible.length ? undefined : visible[pos - 1]!.id);
            after = page.next;
          } while (after);
          expect(pos).toBe(visible.length);
          walks++;
        }
      }
    }
    expect(walks).toBe(768);
  } finally { env.sqlite.close(); }
}, 60_000);
