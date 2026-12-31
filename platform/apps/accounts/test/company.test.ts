import { ResidentSpec, residentUrn, type ResidentView } from "@admetos/contracts";
import { install } from "../src/installations.js";
import { describe, expect, it } from "vitest";
import {
  Browser,
  cheapPasswordHasher,
  ISSUER,
  org,
  person,
  setup,
} from "./helpers.js";
import {
  integrations,
  InvalidIntegration,
} from "../src/company-integrations.js";

const post = (origin = ISSUER) => ({
  method: "POST",
  headers: { origin, "content-type": "application/json" },
  body: JSON.stringify({ op: "list" }),
});
const options = { companyHome: true, passwordHasher: cheapPasswordHasher };

describe("Private cloud console", () => {
  it("requires a session and membership and leaves the directory available", async () => {
    const env = await setup(options);
    const team = await org(env, "pilot");
    const outsider = await person(env, "elsewhere@example.com");
    const path = "/company/state?org=pilot";
    expect((await new Browser(env).fetch(path)).status).toBe(401);
    expect((await outsider.browser.fetch(path)).status).toBe(403);
    const b = team.owner.browser;
    const home = await b.fetch("/dashboard");
    expect(home.headers.get("cache-control")).toContain("no-store");
    const markup = await home.text();
    expect(markup).toContain("/assets/company/company.js");
    expect(markup).not.toContain("example.js");
    expect(await (await b.fetch("/dashboard?view=directory")).text()).toContain(
      "data-overview",
    );
    const state = await b.fetch(path);
    expect(state.headers.get("cache-control")).toContain("no-store");
    expect(await state.json()).toMatchObject({
      manager: true,
      workspace: { slug: "pilot" },
      sources: { runtime: false, composio: false },
    });
    expect((await b.fetch("/company/pilot/note", post())).status).toBe(404);
    expect(
      (
        await b.fetch(
          "/company/pilot/integrations",
          post("https://elsewhere.example"),
        )
      ).status,
    ).toBe(403);
    expect(
      (await team.member.browser.fetch("/company/pilot/integrations", post()))
        .status,
    ).toBe(403);
    expect((await b.fetch("/company/pilot/integrations", post())).status).toBe(
      404,
    );
  });
  it("scopes evidence to the selected workspace and filters restricted actions and charges", async () => {
    const record = {
      id: "ref",
      principal: { kind: "agent", id: "agent1" },
      app: "operate",
      tool: "send_report",
      at: new Date().toISOString(),
      action: { declared: true, effect: "send", areas: [], irreversible: true },
      decision: "deny",
      reasons: [{ code: "restricted", message: "private reason" }],
      obligations: [],
      argumentsHash: "excluded",
      traceId: "batch",
    };
    const env = await setup({
      ...options,
      autonomy: {
        report: async () => null,
        decisions: async (orgId) => [
          { ...record, orgId },
          { ...record, id: "foreign", orgId: "foreign", tool: "private_work" },
        ],
      },
    });
    const team = await org(env, "pilot");
    const path = "/company/state?org=pilot";
    const body = await (await team.owner.browser.fetch(path)).text();
    expect(body).toContain("private reason");
    expect(body).not.toMatch(/excluded|foreign|private_work/);
    const member = await (await team.member.browser.fetch(path)).text();
    expect(member).not.toMatch(/private reason|batch|billing|usage/);
  });
});
describe("Composio adapter", () => {
  const scope = {
    person: "viewer",
    org: "pilot",
    callback: "https://admetos.si/dashboard?org=pilot#integrations",
  };
  const toolkit = { slug: "shopify" };
  const calls: string[] = [];
  const send = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname.split("v3/")[1]!;
    if (init?.method === "PATCH")
      expect(JSON.parse(String(init.body))).toEqual({ status: "disable" });
    calls.push((init?.method || "GET") + " " + path);
    if (path === "connected_accounts/link")
      return Response.json({
        redirect_url: "https://connect.composio.dev/link",
      });
    const inventory: Record<string, unknown[]> = {
      connected_accounts: [
        {
          id: "shop",
          toolkit,
          status: "ACTIVE",
          user_id: "admetos:pilot:viewer",
          credential: "hidden",
        },
        {
          id: "other",
          toolkit,
          status: "ACTIVE",
          user_id: "admetos:different:viewer",
        },
      ],
      auth_configs: [
        { id: "cfg", toolkit, secret: "hidden" },
        { id: "old", toolkit, status: "DISABLED" },
      ],
      triggers_types: [
        {
          slug: "paid",
          toolkit,
          config: {
            properties: { store: { type: "string" } },
            required: ["store"],
          },
        },
      ],
      "trigger_instances/active": [
        { id: "local", connected_account_id: "shop", trigger_name: "paid" },
        { id: "external", connected_account_id: "other", trigger_name: "paid" },
      ],
    };
    return Response.json({ items: inventory[path] ?? [] });
  }) as typeof fetch;
  const run = (op: unknown) => integrations("test-key", scope, op, send);
  it("projects safe fields and limits links to the configured provider", async () => {
    expect(JSON.stringify(await run({ op: "list" }))).not.toMatch(
      /other|hidden|old/,
    );
    await expect(run({ op: "link", config: "old" })).rejects.toThrow(
      InvalidIntegration,
    );
    expect(await run({ op: "link", config: "cfg" })).toEqual({
      url: "https://connect.composio.dev/link",
    });
  });
  it("checks both the person’s connection and the trigger before writing", async () => {
    await expect(run({ op: "triggers", account: "other" })).rejects.toThrow(
      InvalidIntegration,
    );
    await expect(
      run({ op: "disable", account: "shop", instance: "external" }),
    ).rejects.toThrow(InvalidIntegration);
    await expect(
      run({ op: "enable", account: "shop", slug: "paid", values: {} }),
    ).rejects.toThrow(InvalidIntegration);
    expect(await run({ op: "triggers", account: "shop" })).toMatchObject({
      active: [{ id: "local", slug: "paid" }],
    });
    await run({
      op: "enable",
      account: "shop",
      slug: "paid",
      values: { store: "test" },
    });
    await run({ op: "disable", account: "shop", instance: "local" });
    expect(calls).toContain("POST trigger_instances/paid/upsert");
    expect(calls).toContain("PATCH trigger_instances/manage/local");
  });
});

it("shows a Govern answer separately from execution and suppresses an unverified handoff", async () => {
  const handle = "apr_" + "1".repeat(26);
  const hash = "sha256:" + "a".repeat(64);
  let other = false,
    mismatch = false;
  const env = await setup({
    ...options,
    autonomy: {
      report: async () => null,
      decision: async (orgId) => {
        const expiresAt = new Date(Date.now() + 60000).toISOString();
        return {
          record: {
            id: "ref",
            orgId,
            handle,
            expiresAt,
            principal: { kind: "agent", id: "agent1" },
            app: "operate",
            tool: "send_report",
            at: new Date().toISOString(),
            action: {
              declared: true,
              effect: "send",
              areas: [],
              irreversible: true,
            },
            status: "held",
            decision: "require_approval",
            reasons: [],
            obligations: [],
            argumentsHash: hash,
            traceId: "batch",
          },
          approval: {
            handle,
            orgId: other ? "other" : orgId,
            status: "approved",
            expiresAt,
            votes: [],
            argumentsHash: mismatch ? "sha256:" + "b".repeat(64) : hash,
            obligations: [
              {
                type: "approval",
                reason: "floor.sensitive_human_approval",
                count: 1,
                approvers: ["person"],
                distinctRoles: false,
                excludeRequester: true,
                argumentsHash: hash,
              },
            ],
          },
        };
      },
    },
  });
  const pilot = await org(env, "pilot");
  const get = () =>
    pilot.owner.browser.fetch("/company/state?org=pilot&approval=" + handle);
  expect(await (await get()).json()).toEqual({
    status: "approved",
    available: false,
    expires: expect.any(String),
    votes: [],
  });
  mismatch = true;
  expect((await get()).status).toBe(409);
  other = true;
  expect((await get()).status).toBe(404);
});
import { agentCommands, RefusedCommand } from "../src/cloud-agents.js";
describe("Cloud agent service", () => {
  const id = "res_" + "a".repeat(26);
  const spec = {
    name: "Reader",
    instructions: "Read",
    owner: { kind: "person", sub: "me" },
    model: { via: "admetos", model: "openai/gpt-4.1-mini" },
    wakes: [],
  };
  it("uses the SDK with a fixed audience service, idempotent creation and versioned changes", async () => {
    const calls: Request[] = [];
    const run = agentCommands(
      async () => "fake",
      async (url, init) => {
        const req = new Request(url, init);
        calls.push(req);
        const path = new URL(req.url).pathname;
        if (path.endsWith("/turns")) return Response.json({ turns: [] });
        if (path.endsWith("/proposals")) return Response.json({ proposals: [] });
        if (path.endsWith("/summon")) return Response.json({ queued: true });
        if (req.method === "GET") return Response.json({ residents: [] });
        const resident: ResidentView = {
          ...ResidentSpec.parse(spec), id, urn: residentUrn(id),
          state: path.endsWith("/pause") ? "paused" : "draft",
          version: Number(req.headers.get("if-match") ?? 0) + 1,
          health: "unknown", running: false, pending: 0,
          usage: { day: "2026-12-28", turnsToday: 0, microsToday: 0, month: "2026-12", microsMonth: 0 },
        };
        return Response.json({ resident });
      },
    );
    const key = crypto.randomUUID();
    for (const c of [
      { op: "list" },
      { op: "create", key, spec },
      { op: "update", spec, id, version: 2 },
      { op: "move", move: "pause", version: 3, id },
      { op: "summon", id },
      { op: "turns", id },
      { op: "proposals", id },
    ])
      await run(c, "me", false);
    expect(calls.map((c) => c.method)).toEqual([
      "GET",
      "POST",
      "PUT",
      "POST",
      "POST",
      "GET",
      "GET",
    ]);
    for (const c of calls) {
      expect(c.headers.get("Authorization")).toBe("Bearer fake");
      expect(c.url).toMatch(/^https:\/\/agents\.admetos\.org\/v1\/residents/);
      expect(c.redirect).toBe("error");
      expect(c.credentials).toBe("omit");
      expect(c.cache).toBe("no-store");
      expect(c.referrerPolicy).toBe("no-referrer");
    }
    expect(calls[1]!.headers.get("Idempotency-Key")).toEqual(key);
    expect(calls[2]!.headers.get("If-Match")).toBe("2");
    expect(calls[3]!.headers.get("If-Match")).toBe("3");
    expect(calls[3]!.url).toContain(id + "/pause");
    expect(calls[5]!.url).toContain("/turns?limit=100");
  });
  it("refuses a malformed success from the agent service", async () => {
    const run = agentCommands(async () => "fake", async () => Response.json({}));
    await expect(run({ op: "list" }, "me", false)).rejects.toThrow("invalid_response");
  });
  it("rejects impersonation, unknown operations, unversioned mutations, and excess budgets before a call", async () => {
    const run = agentCommands(async () => {
      throw Error("no token should be made");
    });
    const create = { op: "create", key: crypto.randomUUID() };
    for (const command of [
      { ...create, spec: { ...spec, owner: { kind: "person", sub: "other" } } },
      { ...create, spec: { ...spec, owner: { kind: "org" } } },
      {
        ...create,
        spec: {
          ...spec,
          budget: {
            microsPerDay: 600000000,
            turnsPerDay: 2,
            stepsPerTurn: 4,
            toolCallsPerTurn: 1,
          },
        },
      },
      { op: "move", move: "pause", id },
      { op: "move", move: "delete", id, version: 3 },
      { op: "turns", id: "../internal" },
    ])
      await expect(run(command, "me", false)).rejects.toBeInstanceOf(
        RefusedCommand,
      );
  });
  it("gates access by session, membership, origin and installation", async () => {
    const env = await setup({ ...options, cloudAgents: true });
    const team = await org(env, "pilot");
    const other = await person(env, "unrelated@example.com");
    const path = "/company/pilot/agents";
    expect((await new Browser(env).fetch(path, post())).status).toBe(401);
    expect((await other.browser.fetch(path, post())).status).toBe(403);
    expect(
      (await team.owner.browser.fetch(path, post("https://elsewhere.example")))
        .status,
    ).toBe(403);
    expect((await team.owner.browser.fetch(path, post())).status).toBe(404);
  });
});
import { vi } from "vitest";
it("reads an installed runtime with the current member's permission and keeps the scoped credential server-side", async () => {
  const env = await setup({ ...options, cloudAgents: true });
  const team = await org(env, "lab");
  env.sqlite
    .prepare(
      "INSERT INTO appInstallation(id,organizationId,appId,scopes,status,installedBy,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?,?)",
    )
    .run(
      "install-runtime",
      team.id,
      "agents",
      "[]",
      "active",
      team.owner.id,
      Date.now(),
      Date.now(),
    );
  let sent: Request | undefined;
  vi.stubGlobal("fetch", async (url: string, opts: RequestInit) => {
    sent = new Request(url, opts);
    return Response.json({ residents: [] });
  });
  try {
    const state = (await (
      await team.member.browser.fetch("/company/state?org=lab")
    ).json()) as { sources: { runtime: boolean } };
    expect(state.sources.runtime).toBe(true);
    const r = await team.member.browser.fetch("/company/lab/agents", post());
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ residents: [] });
    expect(sent?.url).toBe("https://agents.admetos.org/v1/residents");
    const auth = sent!.headers.get("authorization")!;
    const payload = JSON.parse(
      Buffer.from(auth.split(".")[1]!, "base64url").toString(),
    );
    expect(payload).toMatchObject({
      aud: "urn:admetos:app:agents",
      sub: team.member.id,
      org: { id: team.id, role: "member" },
    });
    expect(payload.exp - payload.iat).toEqual(60);
  } finally {
    vi.unstubAllGlobals();
  }
});
describe("Cloud evidence", () => {
  it("projects only this workspace's grants to a manager and excludes installation internals", async () => {
    const env = await setup(options);
    const active = await org(env, "active");
    const other = await org(env, "separate");
    const db = (await env.auth.$context).adapter;
    await install(db, {
      orgId: active.id,
      appId: "pipes",
      declared: ["events:read"],
      subscribes: ["com.admetos.pipes.verification.failed"],
      by: active.owner.id,
    });
    await install(db, {
      orgId: other.id,
      appId: "ledger",
      declared: ["org:read"],
      by: other.owner.id,
    });
    const path = "/company/state?org=active";
    const value = (await (await active.owner.browser.fetch(path)).json()) as {
      installations: object[];
    };
    expect(value.installations).toEqual([
      {
        name: expect.any(String),
        appId: "pipes",
        scopes: ["events:read"],
        subscribes: ["com.admetos.pipes.verification.failed"],
      },
    ]);
    expect(
      await (await active.member.browser.fetch(path)).json(),
    ).not.toHaveProperty("installations");
  });

  it("uses one scoped bus token, separates checks from executions, and limits the ledger to managers", async () => {
    const time = "2026-12-22T01:00:00Z",
      id = "urn:admetos:govern:agent:agt_123";
    const score = { graded: 1, trials: 1, rate: 0, lower: 0, upper: 0.75 };
    const response = {
      agents: [
        {
          version: 1,
          id,
          title: "Release monitor",
          urns: [id],
          agentIds: ["agt_123"],
          window: { from: "2026-11-22T01:00:00Z", to: time },
          claims: {
            made: 0,
            open: 0,
            counts: { met: 0, missed: 0, refuted: 0, unevaluable: 0 },
          },
          calibration: score,
          verification: { passed: 0, failed: 1, rate: score },
          spend: {
            window: { currency: "USD", micros: 9999999 },
            month: { period: "2026-12", amounts: [] },
          },
          costPerHeld: null,
          fitness: { state: "insufficient", score: 0, evidence: score },
          niches: [],
          suites: [{ suite: "Migration links", passed: 0, failed: 1 }],
          truncated: true,
        },
      ],
      truncated: false,
    };
    const routes: string[] = [],
      tokens = new Set<string>();
    let malformed = false;
    const env = await setup({
      ...options,
      cloudEvents: {
        eventsUrl: "https://events.invalid",
        fetch: async (input, init) => {
          const url = new URL(String(input));
          routes.push(url.pathname + url.search);
          tokens.add(new Headers(init?.headers).get("authorization") ?? "");
          if (url.pathname === "/v1/agents") {
            expect(init?.redirect).toBe("error");
            return Response.json(
              malformed
                ? { agents: [{}], truncated: false }
                : {
                    truncated: true,
                    agents: [
                      {
                        id,
                        title: "Release monitor",
                        status: "paused",
                        health: "ok",
                        lastActiveAt: time,
                        governance: "governed",
                        period: "2026-12",
                        owner: null,
                        spend: [],
                        unresolved: [],
                        records: [
                          {
                            urn: id,
                            app: "govern",
                            title: "Release monitor",
                            platform: "admetos",
                            sourceStatus: "active",
                            status: "paused",
                            health: "ok",
                            lastActiveAt: time,
                            governance: "governed",
                            hold: null,
                            holdPending: true,
                            time,
                            privatePayload: "privatePayload",
                          },
                        ],
                      },
                    ],
                  },
            );
          }
          if (url.pathname === "/v1/fitness/agents")
            return Response.json(malformed ? { agents: [{}] } : response);
          return Response.json({
            activity: [
              {
                id: "123456789",
                type: "com.admetos.pipes.verification.failed",
                subject: id,
                source: "adm://pipes",
                time,
                actortype: "agent",
                traceId: "b".repeat(32),
                data: "privatePayload",
              },
            ],
          });
        },
      },
    });
    const team = await org(env, "pilot");
    const path = "/company/state?org=pilot";
    const state = await (await team.owner.browser.fetch(path)).json();
    expect(routes.sort()).toEqual([
      "/v1/activity?limit=50",
      "/v1/agents",
      "/v1/fitness/agents?days=30&limit=100",
    ]);
    expect(tokens.size).toBe(1);
    expect([...tokens][0]?.startsWith("Bearer ")).toBe(true);
    expect(state).toMatchObject({
      evaluations: {
        partial: true,
        entries: [
          {
            passed: 0,
            failed: 1,
            score: null,
            evidence: {
              graded: 1,
              state: "insufficient",
              upper: 0.75,
              cost: null,
            },
          },
        ],
      },
      registry: {
        partial: true,
        entries: [
          {
            id,
            records: [
              { urn: id, pending: true, status: "paused", source: "active" },
            ],
          },
        ],
      },
      installations: [],
      audit: { partial: false },
      items: [{ state: "Failed", group: "Checks" }],
    });
    expect(JSON.stringify(state)).not.toMatch(/privatePayload|Bearer |9999999/);
    routes.length = 0;
    const member = await (await team.member.browser.fetch(path)).json();
    expect(routes).toEqual(["/v1/activity?limit=50"]);
    for (const field of ["evaluations", "registry", "installations", "audit"])
      expect(member).not.toHaveProperty(field);
    expect(member).toMatchObject({ items: [] });
    malformed = true;
    const partial = await (await team.owner.browser.fetch(path)).json();
    expect(partial).not.toHaveProperty("evaluations");
    expect(partial).not.toHaveProperty("registry");
    expect(partial).toMatchObject({ items: [{ state: "Failed" }] });
  });
});
