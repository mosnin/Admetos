import { DatabaseSync } from "node:sqlite";
import { createLocalJWKSet, type JSONWebKeySet } from "jose";
import { createMcpPolicyHandler } from "@admetos/sdk/mcp-policy";
import { ISSUER, manifest, register, setup } from "@admetos/accounts/test/helpers.js";
import {
  MandateUse, type PolicyRequest,
  mandateCost, mandateProblems, type PolicyDecision,
} from "@admetos/contracts";
import type { McpPolicyProfile, McpPolicySandbox, McpPolicyServices } from "@admetos/conformance";
import { httpPolicy, memoryPolicy } from "@admetos/mcp/src/policy.js";
import { accountsServiceToken, httpApprovals, memoryApprovals } from "@admetos/mcp/src/govern.js";

// An in-process service for acceptance tests. No listener, production
// identity, real grant, product dispatch or outgoing network request.
export async function policyIssuer() {
  const env = await setup();
  const client = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const keys = createLocalJWKSet(await (await env.app.request(ISSUER + "/.well-known/jwks.json")).json() as JSONWebKeySet);
  let issued = 0;
  const credential = accountsServiceToken({
    issuer: ISSUER, clientId: client.clientId, clientSecret: client.clientSecret!,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      if (request.url !== ISSUER + "/oauth2/token" || request.method !== "POST") throw Error("Wrong mint");
      issued++;
      return env.app.request(request);
    },
  });
  return {
    credential,
    issued: () => issued,
    connection: { issuer: ISSUER, clientId: client.clientId, jwks: keys },
    close: () => env.sqlite.close(),
  };
}
type Issuer = Awaited<ReturnType<typeof policyIssuer>>;
type Intercept = (services: McpPolicyServices, profile: McpPolicyProfile) => void;

export function policySandbox(issuer: Issuer, intercept?: Intercept) {
  let db: DatabaseSync | undefined;
  const checks = { http: 0, contenders: 0, committed: 0, disposed: 0, decisions: 0 };
  const adapter: McpPolicySandbox = {
    mode: "disposable",
    async provision(p, signal) {
      let clock = Date.parse(p.at);
      const events = memoryApprovals({ now: () => clock });
      const data = db = new DatabaseSync(":memory:");
      data.exec(`CREATE TABLE usage (id TEXT PRIMARY KEY, calls INTEGER DEFAULT 0, records INTEGER DEFAULT 0,
        recipients INTEGER DEFAULT 0, credits INTEGER DEFAULT 0, revoked INTEGER NOT NULL) STRICT`);
      const grants = Object.values(p.grants);
      for (const grant of grants) data.prepare("INSERT INTO usage(id,revoked) VALUES(?,?)").run(grant.id, Number(grant.status === "revoked"));
      const read = (id: string) => MandateUse.parse(data.prepare("SELECT * FROM usage WHERE id=?").get(id));
      const spend = data.prepare(`UPDATE usage SET calls=calls+1,records=records+?,recipients=recipients+?
        WHERE id=? AND revoked=0 AND calls+1<=? AND records+?<=? AND recipients+?<=?`);
      let release!: () => void;
      const barrier = new Promise<void>(resolve => { release = resolve; });
      signal.addEventListener("abort", () => release(), { once: true });
      let arrived = 0;
      let releaseMixed!: () => void;
      const mixed = new Promise<void>(resolve => { releaseMixed = resolve; });
      signal.addEventListener("abort", () => releaseMixed(), { once: true });

      // Force the contenders to observe the same pre-debit snapshot.
      // The conditional UPDATE is the final authority in this fixture.
      const eligible = new WeakSet<PolicyRequest>();
      async function preflight(request: PolicyRequest) {
        const m = grants.find(g => g.id === request.context.mandate);
        if (!m || mandateProblems(m, request, { used: read(m.id), agentVersion: p.version }).length) return;
        eligible.add(request);
        if (m === p.grants.mixed && arrived < 8) {
          if (++arrived === 8) releaseMixed();
          await mixed;
          signal.throwIfAborted();
        }
        if (m === p.grants.single && request.context.taint) {
          if (++checks.contenders === 12) release();
          await barrier;
          signal.throwIfAborted();
        }
      }
      function debit(request: PolicyRequest) {
        if (!eligible.has(request)) return false;
        const m = grants.find(g => g.id === request.context.mandate)!;
        const { records, recipients } = mandateCost(request);
        const b = m.budget;
        const ok = spend.run(records, recipients, m.id, b.calls ?? 1e12, records, b.records ?? 1e12, recipients, b.recipients ?? 1e12);
        if (ok.changes !== 1) return false;
        checks.committed++;
        return true;
      }
      const team = (request: PolicyRequest) => request.action.tool === p.rule.tool && request.principal.org.id === p.rule.org;
      const point = memoryPolicy({
        now: () => clock, mandate: debit,
        owns: r => r.context.compensates?.principal.id === p.owns.agent && r.principal.id === p.owns.person,
        rule: r => team(r) ? { decision: "require_approval", reasons: [{ code: "policy.requires_approval" }] } : undefined,
      });
      async function decide(request: PolicyRequest): Promise<PolicyDecision> {
        await preflight(request);
        const reply = await point.decide(request, signal);
        if (team(request)) {
          const row = reply.obligations.at(-1)!;
          delete row.role;
          row.team = p.rule.team;
          row.count = p.rule.count;
        }
        if (request.context.mandate && reply.decision === "require_approval") reply.reasons.push({ code: "mandate.unusable" });
        return reply;
      }

      const url = "https://govern.invalid";
      const serve = createMcpPolicyHandler({
        ...issuer.connection, base: url, approvals: events,
        policy: { async decide(input) { checks.decisions++; return decide(input); } },
      });
      const fetch: typeof globalThis.fetch = async (input, init) => {
        signal.throwIfAborted();
        const request = new Request(input, init);
        if (new URL(request.url).origin !== url || request.redirect !== "manual") throw Error("Unexpected route");
        checks.http++;
        return serve(request);
      };
      const options = { url, fetch, credential: issuer.credential };
      const clients: McpPolicyServices = {
        policy: httpPolicy(options), approvals: httpApprovals(options),
        async vote(handle, actor, decision) {
          events.vote(handle, { principal: p.actors[actor], decision, at: new Date(clock).toISOString() });
        },
        async usage(name) { return read(p.grants[name].id); },
        async revoke() { data.prepare("UPDATE usage SET revoked=1 WHERE id=?").run(p.grants.live.id); },
        async advance(at) { clock = Date.parse(at); },
      };
      intercept?.(clients, p);
      return clients;
    },
    async dispose() {
      checks.disposed++;
      db?.close();
    },
  };
  return { adapter, checks };
}
