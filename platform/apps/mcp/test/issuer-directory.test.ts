import { expect, it } from "vitest";
import {
  MCP_ACCESS_VERSION, MCP_CATALOG_PAGE_SIZE, MCP_STATELESS_VERSION, McpCatalogView, POLICY_EFFECTS,
  projectMcpDirectory, type PolicyEffect, type ToolPolicyDeclaration,
} from "@admetos/contracts";
import { decodeDirectory } from "../src/issuer-directory.js";
import { createGateway, type CatalogApp } from "../src/gateway.js";
import { productRoutes } from "../src/routes.js";
import { httpAccounts } from "../src/accounts.js";

const org = { id: "org_example01", slug: "demo" };
const root = { org, accessVersion: MCP_ACCESS_VERSION, page: 1 };
const tool = (effect: PolicyEffect): ToolPolicyDeclaration => ({
  name: "tool_" + effect, effect, access: { principals: ["person"], scopes: ["context:read"] },
});
function app(id: string, effects: PolicyEffect[] = ["read"]): CatalogApp {
  return { id, name: id, mcp: "https://" + id + ".example.org/mcp", protocolVersion: MCP_STATELESS_VERSION,
    restricted: true, scopes: ["context:read"], tools: effects.map(tool) };
}
const full = app("app01", ["read", "write"]);
const legacy = { ...app("app02"), protocolVersion: undefined };
const incomplete: CatalogApp = { ...app("app03"), tools: [tool("read"), { name: "old", effect: "read" }] };
const last = app("app04");
const unprojected = { ...root, apps: [full, legacy, incomplete, last], next: last.id };
const pickName = (a: CatalogApp) => ({ id: a.id, name: a.name, mcp: a.mcp, protocolVersion: a.protocolVersion });
const wire = (data: unknown) => JSON.parse(JSON.stringify(data));

it("pins the exact ordered selection and never treats a legacy response or a projection as complete", async () => {
  const targets = [full.id, "app02", last.id];
  const reply = { org, selection: 1, accessVersion: 1, targets, apps: [full, last] };
  let calls = 0;
  const api = httpAccounts({
    issuer: "https://accounts.example.org", clientId: "fixture", clientSecret: "fixture", privateSubjects: true,
    requireAccessVersion: true, fetch: async (input, init) => {
      calls++;
      const req = new Request(input, init);
      expect(req.url).toBe("https://accounts.example.org/mcp/apps?access=1&selection=1&app=app01&app=app02&app=app04");
      expect(req.headers.get("authorization")).toBe("Admetos-Subject test");
      expect(req.redirect).toBe("manual");
      return Response.json(reply);
    },
  });
  const get = (ids: string[], workspace = org) => api.catalogSet!("test", AbortSignal.timeout(1000), ids, workspace);
  expect(await get(targets)).toEqual(reply.apps);
  await expect(get(targets, { ...org, slug: "different" })).rejects.toThrow();
  await expect(get(targets.slice().reverse())).rejects.toThrow();
  expect(calls).toBe(2);
  const decode = (delta: object) => () => decodeDirectory(wire({ ...reply, ...delta }), true, undefined, targets);
  expect(decode({ apps: [] })().apps).toEqual([]);
  for (const altered of [
    { targets: undefined }, { targets: [full.id, last.id] }, { targets: targets.slice().reverse() },
    { selection: undefined }, { selection: 2 }, { next: "app05" }, { page: 1 }, { view: "read" }, { entries: [] },
    { apps: [full, full] }, { apps: [last, full] }, { apps: [app("other")] }, { apps: [legacy] },
    { apps: [{ ...incomplete, id: "app02" }] }, { apps: [{ ...full, tools: [tool("read"), tool("read")] }] },
    { apps: [{ ...full, tools: [tool("read"), { name: "x", effect: "unrecognized" }] }] },
  ]) expect(decode(altered)).toThrow();
  expect(() => decodeDirectory(reply, true)).toThrow();
  expect(() => decodeDirectory(reply, true, { view: "read" }, targets)).toThrow();
});

it("retains every complete matching product, its full grant and the exact cursor across 1,280 pages", () => {
  for (let mask = 0; mask < 256; mask++) {
    const apps = Array.from({ length: 8 }, (_, i) => app("app0" + i,
      mask & (1 << i) ? ["read", "write"] : ["external", "destructive"]));
    for (const view of McpCatalogView.options) {
      const projected = projectMcpDirectory(apps, view);
      const old = wire({ ...root, apps, next: apps.at(-1)!.id });
      const data = wire({ ...root, ...projected, next: old.next });
      const page = decodeDirectory(data, true, { view });
      expect(page.next).toBe(old.next);
      expect(JSON.stringify(data).length).toBeLessThanOrEqual(JSON.stringify(old).length);
      if (view === "browse") {
        expect(page.apps).toEqual([]);
        expect(page.names).toEqual(apps.map(pickName));
      } else {
        expect(page.names).toEqual([]);
        expect(page.apps).toEqual(apps.filter(a => a.tools!.some(t => t.effect === view)));
      }
    }
  }
});

it("tolerates an older issuer, excludes incompatible entries from browse and keeps empty anchors", () => {
  const view = "browse";
  const data = { ...root, ...projectMcpDirectory(unprojected.apps, view), next: last.id };
  expect(decodeDirectory(wire(unprojected), true, { view })).toEqual(decodeDirectory(wire(data), true, { view }));
  expect(decodeDirectory(wire(data), true, { view }).names).toEqual([pickName(full), pickName(last)]);
  const empty = { ...root, ...projectMcpDirectory(unprojected.apps, "external"), next: last.id };
  expect(decodeDirectory(wire(empty), true, { view: "external" })).toEqual({ apps: [], names: [], next: last.id });
});

it("never accepts a name or a mixed response in place of a product grant", () => {
  const visible = pickName(full);
  const data = { ...root, projection: 1, view: "browse", entries: [visible, { id: last.id }] };
  const decode = (extra: object, view: McpCatalogView = "browse") =>
    decodeDirectory({ ...data, ...extra }, true, { view });
  for (const entry of [
    { page: 2 }, { projection: 2 }, { view: "external" }, { accessVersion: 2 }, { apps: [] },
    { entries: [full] }, { entries: [legacy] }, { entries: [{ id: "admetos" }] },
    { entries: [{ id: last.id, name: last.name }] }, { entries: [{ ...visible, mcp: "http://app.example.org/" }] },
    { entries: [visible, visible] }, { entries: [{ id: last.id }, visible] }, { next: full.id },
    { entries: [], next: full.id }, { entries: Array.from({ length: MCP_CATALOG_PAGE_SIZE + 1 }, (_, i) =>
      ({ id: "app" + String(i).padStart(3, "0") })) },
  ]) expect(() => decode(entry)).toThrow();
  for (const effect of POLICY_EFFECTS) expect(() => decode({}, effect)).toThrow();
  for (const entry of [visible, legacy, incomplete, app("app01", ["write"])]) {
    expect(() => decode({ view: "read", entries: [entry] }, "read")).toThrow();
  }
  expect(() => decodeDirectory(data, true)).toThrow();
  expect(() => decodeDirectory(data, true, { view: "browse", after: full.id })).toThrow();
});

it("asks only for names on browse, enforces deployments and uses full pages for native discovery", async () => {
  const requests: URL[] = [];
  const origin = "https://mcp.example.org";
  const issuer = "https://accounts.example.org";
  const accounts = httpAccounts({
    issuer, clientId: "fixture", clientSecret: "fixture", requireAccessVersion: true,
    fetch: async (input, init) => {
      const url = new URL(String(input));
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fixture");
      expect(url.pathname).toBe("/mcp/apps");
      requests.push(url);
      const view = url.searchParams.get("view");
      const apps = [full, legacy, incomplete, last];
      return Response.json({ ...root, ...(view ? projectMcpDirectory(apps, McpCatalogView.parse(view)) : { apps }) });
    },
  });
  const routes = productRoutes("reviewed", {}, { format: "admetos.mcp-definitions/v2", products: [
    { app: last.id, url: last.mcp, transport: "public", tools: [{ name: "tool_read", digest: "sha256:" + "a".repeat(64) }] },
  ] });
  const unexpected = async (): Promise<never> => { throw Error("No product fanout for names"); };
  const gateway = createGateway({
    origin, issuer, accounts, routes, fetch: unexpected, resolve: unexpected, enterprise: true, log: () => undefined,
    verify: async () => ({ kind: "person", sub: "usr_person001", scope: "context:read",
      org: { ...org, name: "Demo", role: "member" } }),
  });
  const result = await gateway.fetch(new Request(origin + "/demo", {
    method: "POST", headers: { authorization: "Bearer fixture", "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "admetos_search", arguments: {} } }),
  }));
  expect(await result.json()).toMatchObject({ result: { structuredContent: { apps: [{ id: last.id, name: last.name }] } } });
  expect(requests.map(u => u.searchParams.get("view"))).toEqual(["browse"]);
  const live = await accounts.catalogPage!("fixture", AbortSignal.timeout(2000), undefined, undefined, org);
  expect(live.apps).toHaveLength(4);
  expect(requests.at(-1)?.searchParams.has("view")).toBe(false);
});
it("binds strict empty, full, projected and fallback pages to both verified workspace coordinates", async () => {
  const signal = AbortSignal.timeout(5000);
  const issuer = "https://accounts.example.org";
  for (const actual of [{ ...org, name: "New display name" }, { id: "org_other0001", slug: org.slug },
    { ...org, slug: "elsewhere" }, { id: org.id }, { slug: org.slug }, {}, null, undefined]) {
    for (const compact of [true, false]) {
      const accounts = httpAccounts({ issuer, clientId: "fixture", clientSecret: "fixture", requireAccessVersion: true,
        fetch: async (input, init) => {
          const url = new URL(String(input));
          expect(url.href).not.toMatch(/org_example01|demo/);
          expect(new Headers(init?.headers).get("cache-control")).toBe("no-store");
          const view = url.searchParams.get("view");
          const apps = url.searchParams.has("app") ? [full] : unprojected.apps;
          const contents = view && compact ? projectMcpDirectory(apps, McpCatalogView.parse(view)) : { apps };
          return Response.json({ ...root, org: actual, ...contents });
        },
      });
      for (const call of [
        () => accounts.catalog("fixture", signal, undefined, org),
        () => accounts.catalog("fixture", signal, full.id, org),
        () => accounts.catalogPage!("fixture", signal, undefined, undefined, org),
        () => accounts.catalogPage!("fixture", signal, undefined, "read", org),
        () => accounts.catalogPage!("fixture", signal, undefined, "external", org),
        () => accounts.browsePage!("fixture", signal, undefined, org),
      ]) {
        if (actual?.id === org.id && actual.slug === org.slug) await expect(call()).resolves.toBeDefined();
        else await expect(call()).rejects.toThrow("Invalid directory workspace");
      }
    }
  }
});
