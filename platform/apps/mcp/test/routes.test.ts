import { describe, expect, it } from "vitest";
import { MCP_STATELESS_VERSION } from "@admetos/contracts";
import { createGateway, CORE_TOOLS, type CatalogApp } from "../src/gateway.js";
import { productRoutes, serviceFetch } from "../src/routes.js";

const bound = { app: "notes", url: "https://notes.example.org/mcp", binding: "MCP_PRODUCT_NOTES" };
const external = { app: "tracker", url: "https://tracker.example.org/mcp", public: true };
const unexpected = async (): Promise<Response> => { throw new Error("Unexpected public egress"); };
const capture = { async fetch(request: Request) {
  return Response.json({ url: request.url, redirect: request.redirect, method: request.method });
} };

describe("exact deployment destinations", () => {
  it("has separate ports for private service bindings and allowed public products", async () => {
    const routes = productRoutes(JSON.stringify([bound, external]), { MCP_PRODUCT_NOTES: capture });
    expect(routes.accepts(bound.app, bound.url)).toBe(true);
    const request = routes.connect(bound.app, bound.url, unexpected);
    const res = await request(bound.url, { method: "POST" });
    expect(await res.json()).toEqual({ url: bound.url, redirect: "manual", method: "POST" });
    expect(() => request(external.url, { method: "POST" })).toThrow();
    expect(() => request(bound.url, { method: "GET" })).toThrow();
    for (const [app, url] of [[bound.app, external.url], [external.app, bound.url], ["other", bound.url], [bound.app, bound.url + "/"]] as const) {
      expect(routes.accepts(app, url)).toBe(false);
      expect(() => routes.connect(app, url, unexpected)).toThrow();
    }
    const target = routes.connect(external.app, external.url, async (url, init) => {
      expect(init.redirect).toBe("manual");
      return new Response(url);
    });
    expect(await (await target(external.url, { method: "POST" })).text()).toBe(external.url);
  });

  it("only permits the reviewed network path, including with a runtime subset", () => {
    const env = { MCP_PRODUCT_NOTES: capture, MCP_PRODUCT_TRACKER: capture };
    const tools = [{ name: "read", digest: "sha256:" + "0".repeat(64) }];
    const policy = { format: "admetos.mcp-definitions/v2", products: [
      { app: "notes", url: bound.url, transport: "service", tools },
      { app: "tracker", url: external.url, transport: "public", tools },
      { app: "later", url: "https://later.example.org/mcp", transport: "disabled", tools },
    ] };
    const full = productRoutes("reviewed", env, policy);
    expect(full.accepts("notes", bound.url)).toBe(true);
    expect(full.accepts("tracker", external.url)).toBe(true);
    expect(full.accepts("later", "https://later.example.org/mcp")).toBe(false);
    const subset = productRoutes(JSON.stringify([external]), env, policy);
    expect(subset.accepts("tracker", external.url)).toBe(true);
    expect(subset.accepts("notes", bound.url)).toBe(false);
    for (const modified of [
      { app: "notes", url: bound.url, public: true },
      { app: "tracker", url: external.url, binding: "MCP_PRODUCT_TRACKER" },
      { ...bound, binding: "MCP_PRODUCT_TRACKER" },
      { app: "later", url: "https://later.example.org/mcp", public: true },
      { ...bound, url: "https://notes.example.org/other" },
    ]) expect(() => productRoutes(JSON.stringify([modified]), env, policy)).toThrow();
    expect(() => productRoutes("reviewed", {})).toThrow();
    expect(() => productRoutes("reviewed", {}, policy)).toThrow();
    expect(() => productRoutes(JSON.stringify([{ ...bound, binding: "MCP_PRODUCT_TRACKER" }]), env)).toThrow();
    expect(() => productRoutes("reviewed", env, { ...policy, format: "admetos.mcp-definitions/v1" })).toThrow();
  });

  it("does not serialize a large reviewed set into one deployment variable", () => {
    const products = Array.from({ length: 2048 }, (_, i) => ({
      app: "workspace-" + i, url: "https://product.example.org/" + "v".repeat(90) + "/" + i,
      transport: "public", tools: [{ name: "read", digest: "sha256:" + "a".repeat(64) }],
    }));
    const policy = { format: "admetos.mcp-definitions/v2", products };
    const raw = JSON.stringify(products.map(p => ({ app: p.app, url: p.url, public: true })));
    expect(raw.length).toBeGreaterThan(256 * 1024);
    expect(() => productRoutes(raw, {}, policy)).toThrow();
    const routes = productRoutes("reviewed", {}, policy);
    expect(routes.accepts("workspace-2047", products[2047]!.url)).toBe(true);
    expect(routes.accepts("workspace-2047", products[0]!.url)).toBe(false);
    expect(() => productRoutes("reviewed", {}, { ...policy, products: [...products,
      { ...products[0], app: "last", url: "https://last.example.org/mcp" }] })).toThrow();
  });

  it("fails closed on malformed, duplicate, missing and ambiguous destinations", () => {
    for (const rows of [
      {}, [bound, bound], [bound, { ...external, url: bound.url }], [null], [{ ...bound, public: true }],
      [{ ...bound, binding: "MCP_ACCOUNTS" }], [{ ...bound, binding: "MCP_PRODUCT_MISSING" }],
      [{ ...external, public: false }], [{ ...external, app: "admetos" }], [{ ...external, app: "with_space" }],
      ...["http://example.org/mcp", "https://example.org/../mcp", "https://127.0.0.1/mcp", "https://example.org/mcp?x=y",
        "https://user@example.org/mcp"].map(url => [{ ...external, url }]),
    ]) expect(() => productRoutes(JSON.stringify(rows), { MCP_PRODUCT_NOTES: capture })).toThrow();
    expect(() => productRoutes("[", {})).toThrow();
    expect(() => productRoutes(JSON.stringify([bound]), { MCP_PRODUCT_NOTES: {} })).toThrow();
    expect(productRoutes("[]", {}).accepts(bound.app, bound.url)).toBe(false);
  });

  it("pins service clients to their configured origin and turns off redirects", async () => {
    const send = serviceFetch("https://accounts.example.org", capture);
    const ok = await send("https://accounts.example.org/oauth2/token", { method: "POST", redirect: "follow" });
    expect(await ok.json()).toMatchObject({ method: "POST", redirect: "manual" });
    expect(() => send("https://other.example.org/oauth2/token")).toThrow();
  });
});
it("requires explicit access and stateless registration on a deployed enterprise route before even a list grant", async () => {
  let grants = 0;
  const origin = "https://mcp.example.org";
  const app: CatalogApp = { id: bound.app, mcp: bound.url, name: "Notes", scopes: ["context:read"],
    tools: [{ name: "get", effect: "read" }] };
  const gateway = createGateway({
    origin, issuer: "https://issuer.example.org", enterprise: true,
    fetch: unexpected, resolve: async () => { throw Error("Unexpected DNS"); },
    routes: productRoutes(JSON.stringify([bound]), { MCP_PRODUCT_NOTES: { fetch: unexpected } }, {
      format: "admetos.mcp-definitions/v2",
      products: [{ app: bound.app, url: bound.url, transport: "service", tools: [{ name: "get", digest: "sha256:" + "0".repeat(64) }] }],
    }),
    verify: async () => ({ kind: "person", sub: "usr_paige0001", scope: "context:read",
      org: { id: "org_test0001", slug: "team", name: "Test", role: "member" } }),
    accounts: {
      catalog: async () => [app],
      exchange: async () => { grants++; throw Error("No grants expected"); },
      graphToken: async () => { throw Error("Unexpected graph request"); },
    }, log: () => undefined,
  });
  const rpc = async (method: string, params: object) => {
    const res = await gateway.fetch(new Request(origin + "/team/all", {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer synthetic-client" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }));
    return await res.json();
  };
  const blocked = async () => {
    expect(await rpc("tools/list", {})).toMatchObject({ result: { tools: CORE_TOOLS.map(({ name }) => ({ name })) } });
    expect(await rpc("tools/call", { name: "notes_get" })).toMatchObject({ error: { code: -32602 } });
    expect(await rpc("tools/call", { name: "admetos_search" })).toMatchObject({ result: { structuredContent: { apps: [] } } });
    expect(grants).toBe(0);
  };
  await blocked();
  app.protocolVersion = MCP_STATELESS_VERSION;
  await blocked();
  app.tools![0]!.access = { principals: ["person"], scopes: ["context:read"] };
  delete app.protocolVersion;
  await blocked();
  app.protocolVersion = MCP_STATELESS_VERSION;
  app.tools!.push({ name: "set", effect: "write" });
  await blocked();
  app.tools!.pop();
  expect(await rpc("tools/call", { name: "admetos_search" })).toMatchObject({
    result: { structuredContent: { apps: [{ id: "notes" }] } },
  });
});
