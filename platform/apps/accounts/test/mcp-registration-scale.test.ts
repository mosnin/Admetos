import { expect, it } from "vitest";
import { sql } from "kysely";
import { MCP_AUDIENCE } from "@admetos/contracts";
import { canManage } from "../src/mcp-boundaries.js";
import { connectedQuery, proofImpactQuery } from "../src/mcp-clients.js";
import { clientFields, publicRegistration } from "../src/mcp-registration.js";
import { setup, org } from "./helpers.js";

const large = process.env.MCP_REGISTRATION_BENCH === "1";
const fixtures = [
  { profile: "shared", people: large ? 10_000 : 10, clients: 10, every: 1 },
  { profile: "mixed", people: large ? 500 : 5, clients: large ? 200 : 20, every: 10 },
  { profile: "many", people: 1, clients: large ? 4_000 : 40, every: 1 },
  { profile: "sparse", people: 1, clients: large ? 4_000 : 80, every: 10 },
];

it.each(fixtures)("pages distinct $profile registrations using a covering index", async ({ profile, people, clients, every }) => {
  const env = await setup();
  const { id, owner, member } = await org(env, "acme");
  const sqlite = env.sqlite;
  const db = env.auth.security.db;
  const actor = owner.id;
  // A consent is a real user × registration pair. Repeated rows must
  // not multiply a summary or make a cursor skip a host.
  sqlite.transaction(() => {
    const user = sqlite.prepare(`insert into "user" (id,name,email,emailVerified,createdAt,updatedAt)
      values (?, 'Member', ?, 1, 1, 1)`);
    const enroll = sqlite.prepare("insert into member (id,organizationId,userId,role,createdAt) values (?,?,?,'member',1)");
    const client = sqlite.prepare(`insert into oauthClient
      (id,clientId,redirectUris,tokenEndpointAuthMethod,dpopBoundAccessTokens) values (?,?,'["https://host.example/cb"]','none',?)`);
    const consent = sqlite.prepare(`insert into oauthConsent (id,clientId,userId,referenceId,scopes,createdAt,updatedAt)
      values (?,?,?,?,'["drive:read"]',1,1)`);
    const resource = sqlite.prepare(`insert into oauthClientResource (id,clientId,resourceId) values (?,?,?)`);
    for (let p = 0; p < people; p++) {
      user.run("p" + p, p + "@example.invalid");
      enroll.run("m" + p, id, "p" + p);
    }
    for (let i = 0; i < clients; i++) {
      const key = "r" + String(i).padStart(5, "0");
      client.run(key, key, Math.floor(i / every) % 2);
      if (i % every === 0) resource.run(key, key, MCP_AUDIENCE);
      for (let p = 0; p < people; p++) consent.run(key + "-" + p, key, "p" + p, id);
    }
  })();
  // Baselines use exactly the same projections and authorization.
  const page = sql`select ${clientFields}, c.name from (
    select distinct a."clientId" from "oauthConsent" a where a."referenceId" = ${id} and ${canManage(id, actor, true)}
      and exists (select 1 from "oauthClientResource" r where r."clientId" = a."clientId" and r."resourceId" = ${MCP_AUDIENCE})
    order by a."clientId" limit 13
  ) page join "oauthClient" c on c."clientId" = page."clientId" order by page."clientId"`;
  const impact = sql`select coalesce(c."dpopBoundAccessTokens", 0) as dpop from (
    select distinct a."clientId" from "oauthConsent" a
    where a."referenceId" = ${id} and ${canManage(id, actor, true)} order by a."clientId"
  ) page join "oauthClient" c on c."clientId" = page."clientId" where ${publicRegistration}
    and exists (select 1 from "oauthClientResource" r where r."clientId" = c."clientId" and r."resourceId" = ${MCP_AUDIENCE})
    order by page."clientId" limit 257`;
  for (const [name, before, after, limit] of [
    ["review", page, connectedQuery(id, actor), 13],
    ["impact", impact, proofImpactQuery(id, actor), 257],
  ] as const) {
    const functions = [before, after].map((query, i) => {
      const compiled = query.compile(db);
      const args = [...compiled.parameters];
      const statement = sqlite.prepare(compiled.sql);
      const explain = sqlite.prepare("explain query plan " + compiled.sql).all(...args) as { detail: string }[];
      if (i === 1) {
        const plan = explain.map(x => x.detail).join("\n");
        expect(plan).toMatch(/COVERING INDEX oauthConsent_mcp_registrations .+clientId>\?/);
        expect(plan).not.toMatch(/SCAN a\b|SCAN c\b/);
      }
      return () => statement.all(...args);
    });
    const [baseline, candidate] = functions as [() => unknown[], () => unknown[]];
    expect(candidate()).toEqual(baseline());
    expect(candidate()).toHaveLength(Math.min(clients / every, limit));
    if (!large) continue;
    const samples: [number[], number[]] = [[], []];
    for (let i = -4; i < 40; i++) for (const which of i % 2 ? [0, 1] : [1, 0]) {
      const start = performance.now();
      functions[which]!();
      const elapsed = performance.now() - start;
      if (i >= 0) samples[which]!.push(elapsed);
    }
    const [distinct, seek] = samples.map(times => {
      times.sort((a, b) => a - b);
      return { p50: times[19], p95: times[37] };
    });
    console.log("MCP_REGISTRATIONS " + JSON.stringify({ profile, name, people, clients, every,
      consents: clients * people, results: candidate().length, samples: 40, distinct, seek }));
  }
  expect((await connectedQuery(id, member.id).execute(db)).rows).toEqual([]);
  expect((await proofImpactQuery(id, member.id).execute(db)).rows).toEqual([]);
  expect((await connectedQuery(id, actor, "unknown").execute(db)).rows).toEqual([]);
}, 90_000);
