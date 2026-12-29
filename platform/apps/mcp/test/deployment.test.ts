import { describe, expect, expectTypeOf, it } from "vitest";
import { deploymentCache, enterprise, type Deployment } from "../src/deployment.js";
import { httpAccounts } from "../src/accounts.js";
import { productRoutes } from "../src/routes.js";
import { mcpServiceRoute } from "@admetos/contracts";
import type { TracingEnv } from "@admetos/sdk/spans";
import type { Env } from "../src/index.js";

const valid: Deployment = {
  ISSUER: "https://accounts.admetos.org", PUBLIC_ORIGIN: "https://admetos.si/mcp/workspaces",
  MCP_CLIENT_ID: "test-id", MCP_CLIENT_SECRET: "test-fixture",
  EVENTS_URL: "https://events.admetos.org", POLICY_URL: "https://govern.sh",
  MCP_ROUTES: "[]", MCP_ACCOUNTS: {}, MCP_EVENTS: {}, MCP_PROOFS: {},
  OPERATIONS: {}, RATE_LIMITER: {}, HELD_CALLS: {}, JOURNAL: {}, TAINT: {}, METERS: {},
};

describe("enterprise deployment", () => {
  it("defaults to durable controls, HTTPS and service credentials", () => {
    expect(enterprise(valid)).toBe(true);
    for (const mode of ["json", "compact"]) expect(enterprise({ ...valid, MCP_DIRECTORY_ENCODING: mode })).toBe(true);
    expect(() => enterprise({ ...valid, MCP_PROFILE: "development", MCP_DIRECTORY_ENCODING: "compact" })).toThrow();
    for (const mode of ["standard", "guarded"]) expect(enterprise({ ...valid, MCP_TICKET_TOOLS: mode })).toBe(true);
    expect(() => enterprise({ ...valid, MCP_PROFILE: "development", MCP_TICKET_TOOLS: "guarded" })).toThrow();
    for (const mode of ["token", "credential", "off"]) expect(enterprise({ ...valid, MCP_METADATA_CACHE: mode })).toBe(true);
    for (const mode of ["off", "supported", "compatible", "chatgpt"]) expect(enterprise({ ...valid, MCP_SEARCH_VIEW: mode })).toBe(true);
    for (const mode of ["separate", "private-reads"]) expect(enterprise({ ...valid, MCP_GROUP_GRANTS: mode })).toBe(true);
    expect(() => enterprise({ ...valid, MCP_PROFILE: "development", MCP_GROUP_GRANTS: "private-reads" })).toThrow();
    for (const mode of ["on", "off", "private-reads"]) expect(enterprise({ ...valid, MCP_BATCH_DISCOVERY: mode })).toBe(true);
    for (const key of Object.keys(valid)) expect(() => enterprise({ ...valid, [key]: undefined })).toThrow();
    expect(enterprise({ ...valid, MCP_PROFILE: "development", METERS: undefined })).toBe(false);
    for (const patch of [
      { MCP_BROWSER_ORIGINS: '["*"]' }, { MCP_BROWSER_ORIGINS: '["http://example.org"]' },
      { MCP_BROWSER_ORIGINS: '["https://example.org/"]' }, { MCP_BROWSER_ORIGINS: "null" },
      { MCP_BROWSER_ORIGINS: '["https://example.org","https://example.org"]' },
      { MCP_DIRECTORY_ENCODING: "small" }, { MCP_TICKET_TOOLS: "four" }, { MCP_SEARCH_VIEW: "remote" }, { MCP_METADATA_CACHE: "public" }, { MCP_BATCH_DISCOVERY: "yes" }, { MCP_GROUP_GRANTS: "on" }, { MCP_PROFILE: "dev" }, { RATE_LIMITS: "invalid" }, { POLICY_SECRET: "fixture-not-allowed" },
      { POLICY_URL: "http://example.org" }, { ISSUER: "https://name:secret@example.org" },
      { EVENTS_URL: "https://events.example.org?key=fixture" }, { PUBLIC_ORIGIN: "https://example.org/../apps" },
    ]) expect(() => enterprise({ ...valid, ...patch })).toThrow();
  });

  it("never connects a strict gateway to a legacy or unsupported permissions catalog", async () => {
    const org = { id: "org_example01", slug: "demo" };
    for (const accessVersion of [undefined, 0, 1, 2]) {
      const api = httpAccounts({
        requireAccessVersion: true, issuer: valid.ISSUER, clientId: "client", clientSecret: "test",
        fetch: async () => Response.json({ accessVersion, apps: [], org }),
      });
      const reply = api.catalog("fixture", AbortSignal.timeout(1000), undefined, org);
      if (accessVersion === 1) await expect(reply).resolves.toEqual([]);
      else await expect(reply).rejects.toThrow("Unsupported catalog");
    }
  });
});
describe("isolate runtime selection", () => {
  it("covers every fixed input to the Worker and distinguishes values, absence and object identity", () => {
    type Fixed = Exclude<keyof Env, keyof TracingEnv | `MCP_PRODUCT_${string}`>;
    expectTypeOf<Fixed>().toEqualTypeOf<keyof Deployment>();
    const env = {
      ...valid, MCP_PROFILE: "enterprise", MCP_BATCH_DISCOVERY: "on", MCP_METADATA_CACHE: "token", MCP_SEARCH_VIEW: "supported",
      MCP_BROWSER_ORIGINS: "[]", RATE_LIMITS: "{}", POLICY_SECRET: undefined,
    } satisfies Deployment;
    let n = 0;
    const choose = deploymentCache((_env: Deployment) => ({ id: ++n, bindingsCurrent: () => true }));
    let previous = choose(env);
    expect(choose(env)).toBe(previous);
    // Include a change between absence and an empty value.
    for (const field of Object.keys(env) as (keyof Deployment)[]) {
      const before = env[field];
      const replacement = typeof before === "object" ? {} : before === undefined ? "" : before + "-next";
      Object.assign(env, { [field]: replacement });
      const rotated = choose(env);
      expect(rotated, field).not.toBe(previous);
      expect(choose(env)).toBe(rotated);
      Object.assign(env, { [field]: before });
      previous = choose(env);
      expect(previous).not.toBe(rotated);
    }
    expect(choose({ ...env })).not.toBe(previous);
    expect(n).toBe(2 + Object.keys(env).length * 2);
  });

  it("replaces a changed product port, never returns a prior runtime on a failed rebuild and ignores unused bindings", async () => {
    const route = mcpServiceRoute("notes", "https://notes.example.org/mcp");
    const port = (id: string) => ({ fetch: async () => new Response(id) });
    type Inputs = Deployment & Record<`MCP_PRODUCT_${string}`, unknown>;
    const env: Inputs = { ...valid, MCP_ROUTES: JSON.stringify([route]), MCP_PRODUCT_NOTES: port("one") };
    Object.defineProperty(env, "MCP_PRODUCT_UNUSED", { enumerable: true, get() { throw Error("unused"); } });
    const choose = deploymentCache((source: Inputs) => {
      enterprise(source);
      return productRoutes(source.MCP_ROUTES!, source);
    });
    const send = async (runtime: ReturnType<typeof choose>) => {
      const run = runtime.connect(route.app, route.url, async () => { throw Error("network"); });
      return (await run(route.url, { method: "POST" })).text();
    };
    const first = choose(env);
    expect(await send(first)).toBe("one");
    expect(choose(env)).toBe(first);
    env.MCP_PRODUCT_NOTES = port("two");
    const second = choose(env);
    expect(second).not.toBe(first);
    expect(await send(second)).toBe("two");
    expect(await send(first)).toBe("one"); // An in-flight request retains its original port.
    const active = env.MCP_PRODUCT_NOTES;
    delete env.MCP_PRODUCT_NOTES;
    expect(() => choose(env)).toThrow("Invalid MCP_ROUTES");
    env.MCP_PRODUCT_NOTES = active;
    const recovered = choose(env);
    expect(recovered).not.toBe(second);
    env.MCP_CLIENT_SECRET = "";
    expect(() => choose(env)).toThrow("Missing binding MCP_CLIENT_SECRET");
    env.MCP_CLIENT_SECRET = valid.MCP_CLIENT_SECRET;
    expect(choose(env)).not.toBe(recovered);
  });

  it("validates the last of 2,048 private ports without serializing unrelated settings", () => {
    const routes = Array.from({ length: 2048 }, (_, i) => mcpServiceRoute("app" + i, "https://app" + i + ".example.org/mcp"));
    const env = {
      ...valid, MCP_ROUTES: JSON.stringify(routes),
      ...Object.fromEntries(routes.map(r => [r.binding, { fetch: () => Response.json({}) }])),
    };
    let builds = 0;
    const choose = deploymentCache((source: Deployment) => {
      builds++;
      return productRoutes(source.MCP_ROUTES!, source);
    });
    const original = choose(env);
    expect(choose(env)).toBe(original);
    Object.assign(env, { [routes.at(-1)!.binding]: { fetch: () => Response.json([]) } });
    expect(choose(env)).not.toBe(original);
    expect(builds).toBe(2);
  });
});
it.skipIf(!process.env.MCP_DEPLOY_BENCH)("measures warm checks on 8, 128 and 2,048 private ports", async () => {
  const { tracingFromEnv } = await import("@admetos/sdk/spans");
  for (const size of [8, 128, 2048]) {
    const routes = Array.from({ length: size }, (_, i) => mcpServiceRoute("app" + i, "https://app" + i + ".example.org/mcp"));
    const env = {
      ...valid, MCP_ROUTES: JSON.stringify(routes), MCP_PROFILE: "enterprise", MCP_BROWSER_ORIGINS: "[]",
      OTEL_TRACES_SAMPLER_ARG: "0",
      ...Object.fromEntries(routes.map(r => [r.binding, { fetch: () => Response.json({}) }])),
    };
    let builds = 0;
    const choose = deploymentCache((source: Deployment) => {
      enterprise(source);
      builds++;
      return productRoutes(source.MCP_ROUTES!, source);
    });
    const first = choose(env);
    const batch = size === 8 ? 20_000 : size === 128 ? 4_000 : 400;
    const samples = [];
    for (let trial = 0; trial < 25; trial++) {
      let hits = 0;
      const start = performance.now();
      for (let i = 0; i < batch; i++) {
        tracingFromEnv(env);
        if (choose(env) === first) hits++;
      }
      const us = (performance.now() - start) * 1000 / batch;
      if (trial >= 5) samples.push(us);
      expect(hits).toBe(batch);
    }
    expect(builds).toBe(1);
    samples.sort((a, b) => a - b);
    console.log("MCP_DEPLOY", JSON.stringify({
      services: size, trials: samples.length, batch, builds, p50Us: samples[9], p95Us: samples[18],
    }));
  }
}, 30_000);
