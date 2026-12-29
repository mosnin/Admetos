import { generateKeyPair, SignJWT, base64url } from "jose";
import { expect, it } from "vitest";
import {
  ACCESS_TOKEN_TYPE, MCP_AUDIENCE, MCP_DISCOVERY_RESOURCE, MCP_DISCOVERY_TYPE, MCP_STATELESS_VERSION,
  McpExchangePermit, mcpIssuedPermit, mcpListCatalog, mcpListRequest,
} from "@admetos/contracts";
import { appAudience } from "@admetos/sdk/auth";
import { httpAccounts } from "../src/accounts.js";
import { ONLY_READS } from "../src/catalog.js";
import { compileDefinitions } from "../src/definitions.js";
import type { CatalogApp } from "../src/gateway.js";

const issuer = "https://accounts.example.org";
const app = (id: string): CatalogApp => ({
  id, name: id, mcp: "https://" + id + ".example.org/mcp", protocolVersion: MCP_STATELESS_VERSION,
  scopes: ["context:read", "drive:read"], [ONLY_READS]: ["public"],
  tools: [
    { name: "public", effect: "read", access: { scopes: ["context:read"], principals: ["person"] } },
    { name: "private", effect: "read", access: { scopes: ["context:read"], principals: ["person"] } },
    { name: "drive", effect: "read", access: { scopes: ["drive:read"], principals: ["person"] } },
  ],
});
const signal = () => AbortSignal.timeout(3000);

it("checks issuer correlation, cardinality and narrow scope on single and grouped responses", async () => {
  const { privateKey } = await generateKeyPair("ES256");
  const now = Math.floor(Date.now() / 1000);
  const identity = { iss: issuer, sub: "usr_alice0001", org: { id: "org_main0001", slug: "demo", role: "owner" },
    client_id: "fixture", iat: now };
  const sign = (fields: object) => new SignJWT({ ...identity, ...fields }).setProtectedHeader({ alg: "ES256" }).sign(privateKey);
  const source = await sign({ scope: "context:read drive:read", exp: now + 300, aud: MCP_AUDIENCE });
  const cut = app("cut"), other = app("other");
  const single = await mcpListRequest(cut, ["public"]);
  const changes = ["none", "wide", "swapped", "catalog", "broad", "missing", "invalid", "repeated", "altered", "wrong_actor", "wrong_scope"];
  const { checkListing } = compileDefinitions({
    format: "admetos.mcp-definitions/v2",
    products: [cut, other].map(app => ({
      app: app.id, url: app.mcp, transport: "service",
      tools: app.tools!.map(({ name }) => ({ name, digest: "sha256:" + "0".repeat(64) })),
    })),
  });
  let mode = "none", sent = 0;
  const accounts = httpAccounts({
    issuer, clientId: "test", clientSecret: "local", requireAccessVersion: true, checkListing,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      expect(request.url).toBe(issuer + "/oauth2/token");
      const form = new URLSearchParams(await request.text());
      const value = JSON.parse(form.get("admetos_mcp")!);
      const grouped = form.get("resource") === MCP_DISCOVERY_RESOURCE;
      const items = grouped ? value : [{ app: cut.id, permit: value }];
      sent++;
      const entries = await Promise.all(items.map(async ({ app: id, permit }: { app: string; permit: unknown }) => {
        const selected = McpExchangePermit.parse(permit);
        expect(selected).toMatchObject({ purpose: "list", onlyReads: ["public"] });
        const issue = id === cut.id ? mode : "none";
        const catalog = mcpListCatalog(issue === "catalog" ? other.id : id, ["private", "public", "drive"]);
        const view = await catalog.issue(issue === "wide" ? ["private", "public"] : issue === "swapped" ? ["private"] : ["public"]);
        const scope = issue === "wrong_scope" ? "context:read drive:read" : "context:read";
        const access_token = await sign({
          aud: appAudience(id), exp: now + 60, scope,
          ...(issue === "wrong_actor" ? { sub: "usr_other0001" } : {}),
          admetos_mcp: issue === "broad" ? await mcpListRequest(cut)
            : issue === "repeated" ? permit : issue === "altered" ? mcpIssuedPermit(await mcpListRequest(cut, ["private"]))
            : mcpIssuedPermit(selected),
          admetos_mcp_selection: issue === "missing" ? undefined : issue === "invalid" ? { ...view, bits: "AA" } : view,
        });
        return { app: id, access_token, scope };
      }));
      return Response.json(grouped ? {
        access_token: base64url.encode(JSON.stringify({ v: 1, entries })), token_type: "N_A",
        issued_token_type: MCP_DISCOVERY_TYPE, expires_in: 60,
      } : { access_token: entries[0].access_token, scope: entries[0].scope, token_type: "Bearer",
        issued_token_type: ACCESS_TOKEN_TYPE, expires_in: 60 });
    },
  });
  const group = () => accounts.exchangeDiscovery!(source, [cut, other], signal());
  const one = () => accounts.exchange(source, cut.id, signal(), single, cut);
  for (mode of changes) {
    if (mode === "none") {
      expect([...(await group()).keys()]).toEqual([cut.id, other.id]);
      expect((await one()).scope).toBe("context:read");
    } else {
      await expect(group()).rejects.toMatchObject({ code: "invalid_response" });
      await expect(one()).rejects.toMatchObject({ code: "invalid_response" });
    }
  }
  expect(sent).toBe(2 * changes.length);
});

it("matches all six-bit declaration and returned selection pairs by exact name, including dots", async () => {
  const id = "example", url = "https://example.org/tools";
  const sorted = ["a", "a.b", "a_c", "open", "other", "z"];
  const { checkListing } = compileDefinitions({
    format: "admetos.mcp-definitions/v2",
    products: [{ app: id, url, transport: "service",
      tools: [...sorted].reverse().map(name => ({ name, digest: "sha256:" + "f".repeat(64) })),
    }],
  });
  const view = await mcpListCatalog(id, sorted).issue(sorted);
  const rows: string[] = [];
  for (let expected = 0; expected < 64; expected++) {
    const names = sorted.filter((_, i) => expected & (1 << i)).reverse();
    let row = "";
    for (let claimed = 0; claimed < 64; claimed++) {
      const bits = base64url.encode(Uint8Array.of(claimed));
      const accepted = await checkListing(id, url, names, { ...view, bits }).then(() => true, () => false);
      row += accepted ? "1" : "0";
    }
    expect(row).toBe("0".repeat(expected) + (expected ? "1" : "0") + "0".repeat(63 - expected));
    rows.push(row);
  }
  for (const names of [["missing"], ["a", "a"], [...sorted, "a"]]) {
    await expect(checkListing(id, url, names, view)).rejects.toThrow();
  }
  await expect(checkListing(id, url + "/other", sorted, view)).rejects.toThrow();
  await expect(checkListing(id, url, sorted, { ...view, count: 7 })).rejects.toThrow();
  await expect(checkListing(id, url, sorted, { ...view, extension: true })).rejects.toThrow();
  if (process.env.MCP_EVIDENCE === "1") console.log("MCP_SELECTED_DISCOVERY " + JSON.stringify({ width: sorted.length, rows }));
});

it("binds product ticket requirements even on excluded tools in a partial listing", async () => {
  const app = "notes", url = "https://notes.example.org/tools";
  const registered = (level: number) => [
    { name: "summary", digest: "sha256:" + "a".repeat(64) },
    { name: "detail", digest: "sha256:" + "b".repeat(64),
      ...(level && { readTicket: level === 1 ? "single-use" as const : "fixed-single-use" as const }) },
  ];
  const names = ["summary"];
  for (const operator of [0, 1, 2]) {
    const { checkListing } = compileDefinitions({
      format: "admetos.mcp-definitions/v2", products: [{ app, url, transport: "service", tools: registered(operator) }],
    });
    for (const issuer of [0, 1, 2]) {
      const view = await mcpListCatalog(app, registered(issuer).reverse()).issue(names);
      expect(await checkListing(app, url, names, view).then(() => true, () => false)).toBe(operator === issuer);
    }
  }
});
