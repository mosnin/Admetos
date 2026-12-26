import { beforeAll, expect, it } from "vitest";
import { AGENT_TOKEN_HEADER, IDEMPOTENCY_META } from "@admetos/contracts";
import { serveApp, ToolRefusal, type AgentEventOptions, type ToolContext } from "@admetos/sdk/app";
import { appAudience } from "@admetos/sdk/auth";
import { mockIssuer, TEST_AGENT, TEST_ORG, type MockIssuer } from "../src/issuer.js";
import { app, urn } from "./sdk-fixture.js";

const type = app.manifest.events.publishes[0]!.type;
const fact = { id: "event_demo_1", time: "2026-01-01T00:00:00Z", data: { version: 1 } };
let issuer: MockIssuer, agent: string, person: string;
beforeAll(async () => {
  issuer = await mockIssuer();
  const options = { audience: appAudience(app.manifest.id), scope: "context:write" };
  agent = await issuer.agentToken(options);
  person = await issuer.accessToken(options);
});

function make(mode?: "changed" | "lost" | "late" | "broken" | "refused", byTool?: AgentEventOptions["byTool"]) {
  const posts: Request[] = [];
  const metrics: object[] = [];
  let revision = 1, ctx: ToolContext | undefined;
  const service = serveApp(app, {
    jwks: issuer.jwks,
    authorize: () => ({ installationId: "test", revision }),
    agentEvents: {
      byTool: byTool ?? { write: type },
      machineToken: async (org) => {
        expect(org).toBe(TEST_ORG.id);
        if (mode === "changed") revision++;
        return "test-machine";
      },
      fetch: async (url, init) => {
        posts.push(new Request(url, init));
        if (mode === "lost") throw new Error("interrupted");
        return Response.json({ accepted: [mode === "broken" ? "other" : fact.id] });
      },
      onRequest: (metric) => metrics.push(metric),
    },
    handlers: {
      async write(request) {
        ctx = request;
        if (mode !== "late" && ctx.reportAsAgent) {
          const id = await ctx.reportAsAgent(fact);
          expect(id).toBe(fact.id);
          if (mode === "refused") throw new ToolRefusal("forbidden");
        }
        return { version: 1 };
      },
      change: () => ({ version: 1 }), remove: () => ({ version: 1 }),
      private: () => ({ title: "test" }), read: () => ({ title: "test" }),
    },
  });
  const call = (token: string) => service.fetch(new Request(app.manifest.mcp.url, {
    method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "write", arguments: { urn, title: "Hello", version: 0 }, _meta: { [IDEMPOTENCY_META]: "key" } } }),
  }));
  return { call, posts, metrics, context: () => ctx! };
}

it("binds the actor, tenant, target, event name and machine publisher to a single live agent call", async () => {
  const { call, posts, context, metrics } = make();
  expect((await call(agent)).status).toBe(200);
  expect(posts).toHaveLength(1);
  const req = posts[0]!;
  expect(req.headers.get(AGENT_TOKEN_HEADER)).toBe(agent);
  expect(req.headers.get("authorization")).toBe("Bearer test-machine");
  expect(req.redirect).toBe("manual");
  const body = await req.json();
  expect(body).toMatchObject({ events: [{
    ...fact, type, source: "adm://demo", subject: urn, orgid: TEST_ORG.id,
    actortype: "agent", actorid: TEST_AGENT.id, traceparent: context().traceparent,
    idempotencykey: "sdk.agent." + fact.id,
  }] });
  for (const secret of [agent, "test-machine"]) expect(JSON.stringify([body, metrics, context()])).not.toContain(secret);
  await expect(context().reportAsAgent!(fact)).rejects.toThrow();
  expect((await call(person)).status).toBe(200);
  expect(context().reportAsAgent).toBeUndefined();
  expect(posts).toHaveLength(1);
});

it("never retains the live capability, reissues an uncertain send or downgrades the actor", async () => {
  const late = make("late");
  expect((await late.call(agent)).status).toBe(200);
  await expect(late.context().reportAsAgent!(fact)).rejects.toThrow();
  expect(late.posts).toHaveLength(0);
  for (const mode of ["changed", "lost", "broken", "refused"] as const) {
    const { call, posts } = make(mode);
    expect((await call(agent)).status).toBe(500);
    expect(posts).toHaveLength(mode === "changed" ? 0 : 1);
  }
  expect(() => make(undefined, { read: type })).toThrow(/opted-in/);
  expect(() => make(undefined, { write: "com.admetos.demo.profile.unknown" })).toThrow(/declared/);
});
