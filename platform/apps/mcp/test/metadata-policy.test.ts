import { expect, it } from "vitest";
import { mcpServiceRoute, MCP_REVIEWED_ROUTES } from "@admetos/contracts";
import { metadataPolicy, metadataSetting, type MetadataCache } from "../src/metadata-policy.js";
import { productRoutes } from "../src/routes.js";
import { deploymentCache, enterprise } from "../src/deployment.js";

const entry = (app: string, transport = "service", extra = {}) => ({
  app, transport, url: "https://" + app + ".example.org/mcp",
  tools: [{ name: "read", digest: "sha256:" + "a".repeat(64), ...extra }],
});
const registry = {
  format: "admetos.mcp-definitions/v2",
  products: [
    entry("alpha"), entry("bravo"), entry("public", "public"), entry("suspended", "disabled"),
    entry("variable", "service", { providerInput: true }),
    entry("tickets", "service", { readTicket: "fixed-single-use" }),
  ],
};
const services = registry.products.filter(p => p.transport === "service").map(p => mcpServiceRoute(p.app, p.url));
const bindings = Object.fromEntries(services.map(p => [p.binding, { fetch: async () => Response.error() }]));
const routes = productRoutes(MCP_REVIEWED_ROUTES, bindings, registry);
const choose = (products: string[], partition = "credential") => JSON.stringify({ partition, products, v: 1 });
const good = choose(["alpha", "bravo"]);

it("retains explicit partitions, denies unselected products and snapshots the approved set", () => {
  for (const mode of ["off", "credential", "token"] as const) expect(metadataPolicy(metadataSetting(mode)).partition).toBe(mode);
  expect(metadataPolicy(metadataSetting()).partition).toBe("token");
  for (const partition of ["credential", "token"] as const) {
    const products = ["alpha"];
    const option: MetadataCache = { v: 1, partition, products };
    const policy = metadataPolicy(option, true, routes);
    products.push("bravo");
    products.length = 0;
    expect(policy.partition).toBe(partition);
    expect(policy.requiresFresh("alpha")).toBe(false);
    for (const app of ["new", "bravo", "public", "variable", "tickets"]) expect(policy.requiresFresh(app)).toBe(true);
    expect(metadataPolicy(metadataSetting(choose([], partition)), true, routes).partition).toBe("off");
  }
});

it("confines reuse to active private services with wholly static reviews", () => {
  const narrow = productRoutes(JSON.stringify([services[0]]), bindings, registry);
  expect(metadataPolicy(metadataSetting(choose(["alpha"])), true, narrow).requiresFresh("alpha")).toBe(false);
  expect(() => metadataPolicy(metadataSetting(good), true, narrow)).toThrow();
  for (const id of ["public", "suspended", "variable", "tickets", "unknown"]) {
    expect(() => metadataPolicy(metadataSetting(choose(["alpha", id].sort())), true, routes), id).toThrow();
  }
  expect(() => metadataPolicy(metadataSetting(good), true, { ...routes, cacheEligible: undefined })).toThrow();
  expect(() => metadataPolicy(metadataSetting(good), false, routes)).toThrow();
  expect(() => enterprise({ ISSUER: "", MCP_CLIENT_ID: "", MCP_CLIENT_SECRET: "", MCP_PROFILE: "development",
    MCP_METADATA_CACHE: good })).toThrow();
});

it("requires a bounded, canonical, closed setting and never returns a previous runtime on failure", () => {
  const ids = Array.from({ length: 129 }, (_, i) => "app" + String(i).padStart(3,"0"));
  expect(metadataSetting(choose(ids.slice(0,128)))).toMatchObject({ products: ids.slice(0,128) });
  const invalid = [
    "", "credential ", "null", "{}", "[]", "true", "{", good + "\n", good.replace('"v":1', '"v":1,"v":1'),
    good.replace('"v":1', '"v":2'), good.replace('"v":1','"v":true'), good.replace('"v":1','"v":1.0'),
    good.replace('"v":1','"unknown":false,"v":1'), good.replace('"alpha"', "null"),
    choose(["x"]), choose(["admetos"]), choose(["Alpha"]), choose(["alpha ", "bravo"]),
    choose(["alpha", "alpha"]), choose(["bravo", "alpha"]), choose(["alpha"], "off"),
    choose(ids), choose(ids.slice(0,128).map(s => s.padEnd(40,"a"))),
  ];
  for (const value of invalid) expect(() => metadataSetting(value)).toThrow("Invalid MCP_METADATA_CACHE");
  const runtime = deploymentCache((env: { ISSUER: string; MCP_CLIENT_ID: string; MCP_CLIENT_SECRET: string; MCP_METADATA_CACHE: string }) =>
    ({ bindingsCurrent: () => true, policy: metadataPolicy(metadataSetting(env.MCP_METADATA_CACHE), true, routes) }));
  const env = { ISSUER: "", MCP_CLIENT_ID: "", MCP_CLIENT_SECRET: "", MCP_METADATA_CACHE: good };
  const first = runtime(env);
  expect(runtime(env)).toBe(first);
  env.MCP_METADATA_CACHE = choose(["tickets"]);
  expect(() => runtime(env)).toThrow();
  env.MCP_METADATA_CACHE = choose(["alpha"]);
  expect(runtime(env)).not.toBe(first);
  expect(runtime(env).policy.requiresFresh("bravo")).toBe(true);
});

it("admits a selected product only under the complete current route and definition review", () => {
  const results = [];
  for (let mask = 0; mask < 32; mask++) {
    const service = !!(mask & 2);
    const live = !!(mask & 4);
    const row = entry("alpha", service ? "service" : "public", {
      ...(!(mask & 8) && { providerInput: true }),
      ...(!(mask & 16) && { readTicket: "single-use" }),
    });
    const reviewed = productRoutes(live ? MCP_REVIEWED_ROUTES : "[]", bindings, { ...registry, products: [row] });
    let outcome = "rejected";
    try {
      const option = metadataSetting(choose((mask & 1) ? ["alpha"] : []));
      outcome = metadataPolicy(option, true, reviewed).requiresFresh("alpha") ? "fresh" : "share";
    } catch (error) {
      expect((error as Error).message).toBe("Invalid MCP_METADATA_CACHE");
    }
    expect(outcome).toBe(!(mask & 1) ? "fresh" : mask === 31 ? "share" : "rejected");
    results.push(outcome);
  }
  if (process.env.MCP_EVIDENCE === "1") console.log("MCP_METADATA_APPROVAL " + JSON.stringify(results));
});
