import { expect, it, vi } from "vitest";
import { canonicalJson, MCP_STATELESS_VERSION, mcpBinding } from "@admetos/contracts";
import { mintAccessKey } from "../src/access-keys.js";
import { saveBoundary } from "../src/mcp-boundaries.js";
import { connectionLimits } from "../src/mcp-effective.js";
import { limitsUrl } from "../src/mcp-effective-page.js";
import { productsFor } from "../src/mcp-directory.js";
import { org, setup } from "./helpers.js";

it("paginates only current grants and rechecks changed ceilings and deadlines on every page", async ({ onTestFinished }) => {
  const env = await setup();
  const { id, owner } = await org(env, "acme");
  const { db, audit } = env.auth.security;
  const adapter = (await env.auth.$context).adapter;
  const install = env.sqlite.prepare(`insert into "appInstallation"
    ("id","organizationId","appId","scopes","status","installedBy","createdAt","updatedAt","tools","mcpGrant")
    values (?,?,?,?,'active',?,?,?,?,?)`);
  const register = env.sqlite.prepare(`insert into "oauthClient"
    ("id","clientId","softwareId","applicationType","redirectUris","name","metadata","scopes")
    values (?,?,?,'web','[]',?,?,?)`);
  const scopes = JSON.stringify(["context:read"]);
  const now = Date.now();
  const offered: string[] = [];
  for (let i = 0; i < 30; i++) {
    const app = "notes-" + String(i).padStart(2, "0");
    const url = "https://" + app + ".example.org/mcp";
    const protocolVersion = i === 0 ? undefined : MCP_STATELESS_VERSION;
    const tools = [{ name: "get_item", effect: "read",
      ...(i === 8 ? {} : { access: { principals: [i === 14 ? "agent" : "person"], scopes: ["context:read"],
        ...(i === 2 ? { personRoles: ["admin"] } : i === 3 ? { personRoles: ["owner"] } : {}) } }) }];
    const meta = { admetos: { appId: app, firstParty: true, mcpUrl: url, mcpTools: tools, mcpProtocolVersion: protocolVersion } };
    register.run("row-" + app, "cl-" + app, app, i === 1 ? "Notes <one>" : app, JSON.stringify(meta), scopes);
    install.run("install-" + app, id, app, scopes, owner.id, now, now, JSON.stringify(tools), canonicalJson({ agents: [], url, protocolVersion, v: 1 }));
    if (i !== 0 && i !== 2 && i !== 8 && i !== 14) offered.push(app);
  }
  const { record } = await mintAccessKey(db, adapter, audit, {
    userId: owner.id, organizationId: id, name: "Review", scopes: ["context:read"], days: 1, requiresSelection: false,
  });
  const target = "key:" + record.id;
  const page = (after?: string) => connectionLimits(adapter, db, owner.id, "acme", target, after);
  const first = await page();
  expect(first?.apps.map(a => a.id)).toEqual(offered.slice(0, 12));
  expect(first?.next).toBe(offered[11]);
  const second = await page(first!.next);
  expect(second?.apps.map(a => a.id)).toEqual(offered.slice(12, 24));
  expect(second?.next).toBe(offered[23]);
  const last = await page(second!.next);
  expect(last?.apps.map(a => a.id)).toEqual(offered.slice(24));
  expect(last?.next).toBeUndefined();
  expect(await page("!")).toBeNull();
  const html = await (await owner.browser.fetch(limitsUrl("acme", target))).text();
  expect(html).toContain("Notes &lt;one&gt;");
  expect(html).not.toContain("Notes <one>");
  expect(html).toContain("Next apps");
  const products = await productsFor(db, id);
  const selected = products.find(p => p.id === offered[25])!;
  const end = Math.floor(now / 1000) + 600;
  const scope = "context:read" as const;
  const parent = { kind: "person", userId: owner.id } as const;
  const limit = { version: 1 as const, mode: "custom" as const, graph: false, expiresAt: end, apps: [
    { app: selected.id, tools: ["get_item"], scopes: [scope], binding: await mcpBinding(selected) },
  ] };
  expect(await saveBoundary(db, id, owner.id, parent, 0, limit)).toBe(true);
  const narrower = await page(first!.next);
  expect(narrower?.apps.map(a => a.id)).toEqual([selected.id]);
  expect(narrower?.next).toBeUndefined();
  expect(narrower?.end).toBe(end);
  const time = vi.spyOn(Date, "now").mockReturnValue(end * 1000);
  onTestFinished(() => { time.mockRestore(); });
  expect(await page(first!.next)).toMatchObject({ expired: true, graph: false, apps: [] });
  const expired = await (await owner.browser.fetch(limitsUrl("acme", target))).text();
  expect(expired).toContain("A saved limit has expired");
  expect(expired).not.toContain("get_item");
  expect(expired).not.toContain(selected.id);
});
