import { describe, expect, it, vi } from "vitest";
import { keyComparisons, KEY_COMPARISON_CAPACITY, KEY_COMPARISON_MS } from "../src/mcp-key-recheck.js";
import * as identity from "../src/mcp-identity.js";
import { decodeJwt } from "jose";
import { ACCESS_TOKEN_TYPE, MCP_GRAPH_AUDIENCE, mcpGraphPermit, MCP_ACCESS_KEY_CLIENT, MCP_ACCESS_KEY_GRANT, MCP_AUDIENCE, TOKEN_EXCHANGE_GRANT, isMcpAccessKey } from "@admetos/contracts";
import { ACCESS_KEY_PRESETS, ACCESS_KEY_SPEND_SCOPES, AccessKeyRefused, mintAccessKey } from "../src/access-keys.js";
import { appendKeyUse, credentialState } from "../src/mcp-identity.js";
import { saveBoundary } from "../src/mcp-boundaries.js";
import { installFirstPartyApp } from "../src/clients.js";
import { listUserOrgs } from "../src/org.js";
import { bumpMembershipVersion } from "../src/security.js";
import { ISSUER, appAudience, manifest, org, person, register, setup, tokenRequest, type Env } from "./helpers.js";

/** MCP access keys (ADR 0059): minted by a person on the console, traded by the gateway, checked on every use. */

const APP_SCOPES = ["openid", "profile", "email", "org:read", "context:read", "context:write", "events:publish"];

async function world(mcpOrigin?: string, keyRecheck: "read" | "compare" = "compare") {
  const env = await setup({ mcpOrigin, keyRecheck });
  const gateway = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const govern = await register(env, manifest({ id: "govern", firstParty: true, scopes: ["openid", "org:read"] }));
  await register(env, { ...(manifest({ id: "operate", firstParty: true, scopes: APP_SCOPES }) as object), mcp: { url: "https://operate.example.com/api/mcp" } });
  const acme = await org(env, "acme");
  await installFirstPartyApp(env.auth, env.config, { org: "acme", appId: "operate" }, { headers: env.operator });
  return { env, gateway, govern, acme };
}

type World = Awaited<ReturnType<typeof world>>;

/** Mint through the console page, as a person would; the key is read off the page. */
async function mint(browser: World["acme"]["owner"]["browser"], fields: { name?: string; org?: string; days?: string; scopes?: string[]; preset?: string; selection?: "required" | "inherit" | "omit" } = {}) {
  const body = new URLSearchParams({ name: fields.name ?? "Grok", org: fields.org ?? "acme", days: fields.days ?? "30" });
  if (fields.selection !== "omit") body.set("selection", fields.selection ?? "inherit");
  if (fields.preset) body.set("preset", fields.preset);
  for (const s of fields.scopes ?? ["org:read", "context:read"]) body.append("scope", s);
  const res = await browser.fetch("/mcp-keys", { method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" }, body: body.toString() });
  const html = await res.text();
  const key = /value="(amk_[A-Za-z0-9]+)"/.exec(html)?.[1];
  return { status: res.status, html, key };
}

function trade(w: World, key: string, client = w.gateway) {
  return tokenRequest(w.env, client, new URLSearchParams({ grant_type: MCP_ACCESS_KEY_GRANT, access_key: key }));
}

async function catalog(env: Env, token: string) {
  const res = await env.app.request(`${ISSUER}/mcp/apps`, { headers: { authorization: `Bearer ${token}` } });
  return { status: res.status, json: (await res.json()) as { apps?: { id: string; scopes: string[] }[]; org?: { slug: string } } };
}

function auditRows(env: Env, action: string) {
  return env.sqlite.prepare(`select * from "auditLog" where "action" = ? order by "seq"`).all(action) as Record<string, unknown>[];
}

describe("MCP access keys", () => {
  it("are shown once, stored only as a hash, and listed without the key", async () => {
    const w = await world();
    const { status, html, key } = await mint(w.acme.owner.browser);
    expect(status).toBe(200);
    expect(key && isMcpAccessKey(key)).toBe(true);
    expect(html).toContain("https://mcp.admetos.org/acme");
    const stored = w.env.sqlite.prepare(`select * from "mcpAccessKey"`).all() as Record<string, unknown>[];
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain(key!);
    expect(stored[0]!.hint).toBe(key!.slice(-4));
    const list = await (await w.acme.owner.browser.fetch("/mcp-keys")).text();
    expect(list).toContain("Grok");
    expect(list).not.toContain(key!);
    expect(auditRows(w.env, "mcp_key.created")).toHaveLength(1);
  });

  it("trade for a short gateway token for the person in that workspace, with the key's scopes, and every use is audited", async () => {
    const w = await world();
    const { key } = await mint(w.acme.owner.browser);
    const out = await trade(w, key!);
    expect(out.status, JSON.stringify(out.json)).toBe(200);
    const claims = decodeJwt(out.json.access_token as string);
    expect(claims.aud).toBe(MCP_AUDIENCE);
    expect(claims.sub).toBe(w.acme.owner.id);
    expect(claims.client_id).toBe(MCP_ACCESS_KEY_CLIENT);
    expect((claims.org as { slug: string }).slug).toBe("acme");
    expect(claims.scope).toBe("org:read context:read");
    expect(claims.exp! - claims.iat!).toBeLessThanOrEqual(300);
    // The traded token is a gateway token like any other: the catalog and the per-app exchange accept it.
    const cat = await catalog(w.env, out.json.access_token as string);
    expect(cat.status).toBe(200);
    expect(cat.json.apps?.map((a) => a.id)).toEqual(["operate"]);
    const ex = await tokenRequest(
      w.env,
      w.gateway,
      new URLSearchParams({ grant_type: TOKEN_EXCHANGE_GRANT, subject_token: out.json.access_token as string, subject_token_type: ACCESS_TOKEN_TYPE, resource: appAudience("operate") }),
    );
    expect(ex.status, JSON.stringify(ex.json)).toBe(200);
    expect(decodeJwt(ex.json.access_token as string).scope).toBe("org:read context:read");
    await trade(w, key!);
    expect(auditRows(w.env, "mcp_key.used")).toHaveLength(2);
    const row = w.env.sqlite.prepare(`select "lastUsedAt" from "mcpAccessKey"`).get() as { lastUsedAt: number };
    expect(row.lastUsedAt).toBeGreaterThan(0);
  });

  it("are traded only by the gateway's own client", async () => {
    const w = await world();
    const { key } = await mint(w.acme.owner.browser);
    const out = await trade(w, key!, w.govern);
    expect(out.status).toBe(400);
    expect(out.json.error).toBe("unauthorized_client");
    expect((await trade(w, "amk_" + "x".repeat(40))).json.error).toBe("invalid_grant");
  });

  it("stop at once when revoked, also a token already traded", async () => {
    const w = await world();
    const { key } = await mint(w.acme.owner.browser);
    const token = (await trade(w, key!)).json.access_token as string;
    const id = (w.env.sqlite.prepare(`select "id" from "mcpAccessKey"`).get() as { id: string }).id;
    const res = await w.acme.owner.browser.post("/mcp-keys/revoke", { key: id });
    expect(res.status).toBe(303);
    expect((await trade(w, key!)).json.error_description).toBe("the key was revoked");
    expect((await catalog(w.env, token)).status).toBe(401);
    expect(auditRows(w.env, "mcp_key.revoked")).toHaveLength(1);
    const refused = auditRows(w.env, "mcp_key.refused");
    expect(refused).toHaveLength(1);
    expect(refused[0]!.organizationId).toBe(w.acme.id);
  });

  it("cannot be revoked by someone else", async () => {
    const w = await world();
    const { key } = await mint(w.acme.owner.browser);
    const id = (w.env.sqlite.prepare(`select "id" from "mcpAccessKey"`).get() as { id: string }).id;
    const res = await w.acme.member.browser.post("/mcp-keys/revoke", { key: id });
    expect(res.status).toBe(404);
    expect((await trade(w, key!)).status).toBe(200);
  });

  it("stop when the membership ends", async () => {
    const w = await world();
    const { key } = await mint(w.acme.member.browser);
    const token = (await trade(w, key!)).json.access_token as string;
    await w.env.auth.api.removeMember({ headers: w.acme.owner.headers, body: { memberIdOrEmail: w.acme.member.email, organizationId: w.acme.id } });
    expect((await trade(w, key!)).json.error_description).toBe("the person is no longer a member of the workspace");
    expect((await catalog(w.env, token)).status).toBe(401);
  });

  it("stop when the membership's version moves past the one they were minted at", async () => {
    const w = await world();
    const { key } = await mint(w.acme.member.browser);
    expect((await trade(w, key!)).status).toBe(200);
    await bumpMembershipVersion(w.env.auth.security.db, w.acme.id, w.acme.member.id);
    expect((await trade(w, key!)).json.error_description).toBe("the membership changed since the key was minted");
  });

  it("stop when they expire", async () => {
    const w = await world();
    const db = await w.env.auth.$context;
    const { key } = await mintAccessKey(
      w.env.auth.security.db,
      db.adapter,
      w.env.auth.security.audit,
      { userId: w.acme.owner.id, organizationId: w.acme.id, name: "Old", scopes: ["org:read"], days: 1, requiresSelection: false },
      Date.now() - 2 * 86_400_000,
    );
    expect((await trade(w, key)).json.error_description).toBe("the key has expired");
  });

  it("refuse what a key may not hold: no permission, a person scope, too long, another's workspace", async () => {
    const w = await world();
    for (const [fields, message] of [
      [{ scopes: [] }, "Choose at least one permission."],
      [{ scopes: ["org:admin"] }, "That permission cannot be given to a key."],
      [{ scopes: ["openid"] }, "That permission cannot be given to a key."],
      [{ days: "91" }, "Choose an expiry from 1 to 90 days."],
      [{ name: " " }, "Give the key a name."],
    ] as const) {
      const out = await mint(w.acme.owner.browser, fields as Parameters<typeof mint>[1]);
      expect(out.status, message).toBe(400);
      expect(out.html).toContain(message);
      expect(out.key).toBeUndefined();
    }
    const stranger = await person(w.env, "stranger@example.com");
    const out = await mint(stranger.browser, { org: "acme" });
    expect(out.status).toBe(400);
    expect(w.env.sqlite.prepare(`select count(*) as n from "mcpAccessKey"`).get()).toEqual({ n: 0 });
    await expect(
      mintAccessKey(w.env.auth.security.db, (await w.env.auth.$context).adapter, w.env.auth.security.audit, { userId: stranger.id, organizationId: w.acme.id, name: "x", scopes: ["org:read"], days: 1, requiresSelection: false }),
    ).rejects.toBeInstanceOf(AccessKeyRefused);
  });

  it("work for someone with only a personal space, with the form's defaults", async () => {
    const w = await world();
    const solo = await person(w.env, "solo@example.com");
    const page = await (await solo.browser.fetch("/mcp-keys")).text();
    const personal = (await listUserOrgs((await w.env.auth.$context).adapter, solo.id))[0]!;
    expect(page).toContain(`value="${personal.slug}" selected`);
    expect(page).toContain(`id="preset-read" name="preset" value="read" checked`);
    expect(page).toContain(`name="selection" value="required" checked`);
    // The form as it arrives: Read, with every Custom box as the browser would send it, which Read ignores.
    const { key } = await mint(solo.browser, { org: personal.slug, selection: "required", preset: "read", scopes: ["wallet:charge", "org:read"] });
    const out = await trade(w, key!);
    expect(out.status, JSON.stringify(out.json)).toBe(200);
    const claims = decodeJwt(out.json.access_token as string);
    expect((claims.org as { id: string }).id).toBe(personal.id);
    expect((claims.scope as string).split(" ").sort()).toEqual([...ACCESS_KEY_PRESETS.read].sort());
  });

  it("offer one choice: Read, Read and write, or Custom, and never preset a scope that spends money", async () => {
    const w = await world();
    for (const preset of Object.values(ACCESS_KEY_PRESETS)) {
      for (const s of ACCESS_KEY_SPEND_SCOPES) expect(preset).not.toContain(s);
      expect(preset.every((s) => !s.endsWith(":write") || ["context:write", "drive:write"].includes(s))).toBe(true);
    }
    expect(ACCESS_KEY_PRESETS.readwrite.filter((s) => !(ACCESS_KEY_PRESETS.read as readonly string[]).includes(s)).sort()).toEqual(
      ["context:write", "drive:write", "events:publish", "messaging:send"].sort(),
    );
    const page = await (await w.acme.owner.browser.fetch("/mcp-keys")).text();
    for (const s of ACCESS_KEY_SPEND_SCOPES) {
      const box = new RegExp(`<input type="checkbox" id="[^"]+" name="scope" value="${s}"(?<checked> checked)?>.*?</label>`).exec(page);
      expect(box, s).not.toBeNull();
      expect(box!.groups!.checked, s).toBeUndefined();
      expect(box![0], s).toContain("Spends money");
    }
    const { key } = await mint(w.acme.owner.browser, { preset: "readwrite", scopes: [] });
    const scope = decodeJwt((await trade(w, key!)).json.access_token as string).scope as string;
    expect(scope.split(" ").sort()).toEqual([...ACCESS_KEY_PRESETS.readwrite].sort());
    const custom = await mint(w.acme.owner.browser, { preset: "custom", scopes: ["wallet:charge"] });
    expect(decodeJwt((await trade(w, custom.key!)).json.access_token as string).scope).toBe("wallet:charge");
  });

  it("offer the key and the server URL behind Copy buttons the page's own script turns on", async () => {
    const w = await world(ISSUER + "/mcp/workspaces/");
    const { html } = await mint(w.acme.owner.browser);
    expect(html).toContain(`value="${ISSUER}/mcp/workspaces/acme"`);
    expect(html).toContain(`data-copy="minted-key"`);
    expect(html).toContain(`data-copy="minted-url"`);
    expect(html).toContain(`<script src="/assets/access-keys.js" referrerpolicy="no-referrer" defer></script>`);
    const script = await w.env.app.request(`${ISSUER}/assets/access-keys.js`);
    expect(script.headers.get("content-type")).toContain("javascript");
    expect(await script.text()).toContain("Copied");
  });

  it("refuse a cross-site form", async () => {
    const w = await world();
    const res = await w.acme.owner.browser.fetch("/mcp-keys", {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" },
      body: "name=x&org=acme&days=30&scope=org:read",
    });
    expect(res.status).toBe(403);
  });
});
it("scopes permission changes to a key id, independent of other keys with the same client id", async () => {
  const w = await world();
  const browser = w.acme.owner.browser;
  const first = await mint(browser, { name: "One" });
  const second = await mint(browser, { name: "Two" });
  const token = (await trade(w, first.key!)).json.access_token as string;
  const other = (await trade(w, second.key!)).json.access_token as string;
  const target = "key:" + decodeJwt(token).key;
  const html = await (await browser.fetch("/mcp-permissions?org=acme")).text();
  expect(html).toContain(target);
  expect(html).not.toContain(first.key!);
  const save = await browser.fetch("/mcp-permissions", { method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ target, org: "acme", preset: "off", revision: "0" }).toString() });
  expect(save.status).toBe(200);
  expect((await catalog(w.env, token)).json.apps).toEqual([]);
  expect((await catalog(w.env, other)).json.apps).toHaveLength(1);
  expect((await catalog(w.env, (await trade(w, first.key!)).json.access_token as string)).json.apps).toEqual([]);
  expect(auditRows(w.env, "mcp_permissions.changed")).toHaveLength(1);
  const gate = await browser.fetch("/mcp-permissions", { method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ target: "me", org: "acme", preset: "inherit", enrollment: "require", revision: "0" }).toString() });
  expect(gate.status).toBe(200);
  expect((await catalog(w.env, other)).json.apps).toEqual([]);
  const third = await mint(browser, { name: "Three" });
  const thirdToken = (await trade(w, third.key!)).json.access_token as string;
  expect((await catalog(w.env, thirdToken)).json.apps).toEqual([]);
});
it("requires a selection before new keys can reach products or the graph, even without a boundary row", async () => {
  const w = await world();
  const { owner } = w.acme;
  const { db } = w.env.auth.security;
  for (const selection of ["required", "omit"] as const) {
    const created = await mint(owner.browser, { selection, scopes: ["context:read", "events:read"] });
    expect(created.status).toBe(200);
    expect(created.html).toContain("Choose access for Grok");
    const token = (await trade(w, created.key!)).json.access_token as string;
    const keyId = String(decodeJwt(token).key);
    const target = { kind: "key" as const, userId: owner.id, keyId };
    const args = [db, w.acme.id, owner.id, target] as const;
    const binding = JSON.stringify(await mcpGraphPermit({ tool: "admetos_fitness", days: 7, limit: 3 }));
    const get = (resource: string) => tokenRequest(w.env, w.gateway, new URLSearchParams({
      grant_type: TOKEN_EXCHANGE_GRANT, subject_token: token, subject_token_type: ACCESS_TOKEN_TYPE, resource,
      ...(resource === MCP_GRAPH_AUDIENCE ? { admetos_mcp: binding } : {}),
    }));
    const denied = async () => {
      expect((await catalog(w.env, token)).json.apps).toEqual([]);
      expect((await get(appAudience("operate"))).status).toBe(400);
      expect((await get(MCP_GRAPH_AUDIENCE)).json.error).toBe("invalid_scope");
    };
    await denied();
    const path = "/mcp-permissions?org=acme&target=key:" + keyId;
    expect((await w.acme.member.browser.fetch(path)).status).toBe(404);
    const page = await (await owner.browser.fetch(path)).text();
    expect(page).toContain("This key always needs its own selection");
    expect(page).not.toContain('name="preset" value="inherit"');
    const inherit = { org: "acme", target: "key:" + keyId, preset: "inherit", revision: "1" };
    expect((await owner.browser.post("/mcp-permissions", inherit)).status).toBe(400);
    expect(await saveBoundary(...args, 1, { version: 1, mode: "inherit" })).toBe(false);
    const graph = { version: 1, mode: "custom", apps: [], graph: true } as const;
    expect(await saveBoundary(...args, 1, { ...graph, apps: [] })).toBe(true);
    expect((await get(MCP_GRAPH_AUDIENCE)).status).toBe(200);
    expect((await get(appAudience("operate"))).status).toBe(400);
    expect(await saveBoundary(...args, 1, { version: 1, mode: "off" })).toBe(false);
    expect(await saveBoundary(...args, 2, { version: 1, mode: "off" })).toBe(true);
    await denied();
    w.env.sqlite.prepare("delete from mcpBoundary where keyId=?").run(keyId);
    await denied();
    expect((await owner.browser.post("/mcp-keys/revoke", { key: keyId })).status).toBe(303);
    expect(await saveBoundary(...args, 0, { ...graph, apps: [] })).toBe(false);
    expect((await catalog(w.env, token)).status).toBe(401);
  }
  expect(auditRows(w.env, "mcp_permissions.changed")).toHaveLength(6);
});

it("refuses ambiguous selection modes before creating a credential", async () => {
  const w = await world();
  for (const pairs of ["selection=maybe", "selection=required&selection=inherit", "preset=read&preset=custom", "preset=other"]) {
    const body = new URLSearchParams(pairs);
    for (const [key, value] of Object.entries({ org: "acme", name: "Device", days: "1", scope: "context:read" })) body.append(key, value);
    const reply = await w.acme.owner.browser.fetch("/mcp-keys", { method: "POST",
      headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" }, body: body.toString() });
    expect(reply.status).toBe(400);
  }
  expect(auditRows(w.env, "mcp_key.created")).toHaveLength(0);
});
it("commits the use and monotone timestamp together only while the verified key and membership still match", async () => {
  const w = await world();
  const { sqlite, auth } = w.env;
  const { db } = auth.security;
  const { owner } = w.acme;
  const created = await mint(owner.browser, { selection: "required", name: "Reader" });
  expect(created.status).toBe(200);
  const { keyHash } = sqlite.prepare('select keyHash from mcpAccessKey').get() as { keyHash: string };
  const snapshot = (await credentialState(db, { hash: keyHash }))!;
  const at = Date.now();
  const record = (when = at) => appendKeyUse(db, snapshot, keyHash, null, when);
  const last = () => (sqlite.prepare("select lastUsedAt from mcpAccessKey").get() as { lastUsedAt: number | null }).lastUsedAt;
  expect(last()).toBeNull();
  expect(await record(at + 10)).toBe(true);
  // Out-of-order completions and repeated millisecond values each count.
  expect(await record()).toBe(true);
  expect(await record(at + 10)).toBe(true);
  expect(last()).toBe(at + 10);
  expect(auditRows(w.env, "mcp_key.used")).toHaveLength(3);
  for (const failed of [
    "insert on auditLog when new.action='mcp_key.used'",
    "update of lastUsedAt on mcpAccessKey",
  ]) {
    sqlite.exec(`create trigger unavailable before ${failed} begin select raise(abort,'fixture unavailable'); end;`);
    await expect(record(at + 50)).rejects.toThrow(/fixture unavailable/);
    expect(last()).toBe(at + 10);
    expect(auditRows(w.env, "mcp_key.used")).toHaveLength(3);
    sqlite.exec("drop trigger unavailable");
  }
  expect(await record(snapshot.expiresAt)).toBe(false);
  const alter = (column: string, value: string | number) => sqlite.prepare(`update mcpAccessKey set ${column}=? where id=?`).run(value, snapshot.id);
  alter("scopes", '["context:read"]');
  expect(await record(at + 20)).toBe(false);
  alter("scopes", snapshot.scopes);
  alter("expiresAt", at + 30);
  expect(await record(at + 20)).toBe(false);
  alter("expiresAt", snapshot.expiresAt);
  sqlite.prepare("update user set emailVerified=0 where id=?").run(owner.id);
  expect(await record(at + 20)).toBe(false);
  sqlite.prepare("update user set emailVerified=1 where id=?").run(owner.id);
  await bumpMembershipVersion(db, w.acme.id, owner.id);
  expect(await record(at + 20)).toBe(false);
  expect(last()).toBe(at + 10);
  const uses = auditRows(w.env, "mcp_key.used");
  expect(uses).toHaveLength(3);
  expect(uses[0]).toMatchObject({ target: snapshot.id, userId: owner.id, organizationId: w.acme.id, outcome: "success" });
  expect(JSON.stringify(uses).includes(keyHash)).toBe(false);
  expect(JSON.stringify(uses).includes(created.key!)).toBe(false);
});
describe("bounded live comparison on repeated key use", () => {
  it("keeps scalar comparisons only, with a hard size, age and entry limit", () => {
    const entries = keyComparisons();
    const now = 100_000;
    const record = {
      id: "k", userId: "u", organizationId: "o", membershipVersion: 1, requiresSelection: 1,
      readGrantLimit: null, grantAvailable: 1, perToolKey: 0, fixedKey: 0, inputReview: null,
      scopes: "[]", expiresAt: now * 10, revokedAt: null, role: "member", verified: 1, slug: "acme",
      orgName: "Acme", version: 1, teams: "[]", unrelated: "do not retain",
    };
    const key = "a".repeat(64);
    entries.remember(key, { ...record, fixedKey: 1, inputReview: "private" }, now);
    expect(entries.lookup(key, now)).toBeUndefined();
    entries.remember(key, record, now);
    const active = entries.lookup(key, now)!;
    expect(Object.isFrozen(active)).toBe(true);
    expect(active).not.toHaveProperty("unrelated");
    expect(entries.lookup(key, now + KEY_COMPARISON_MS - 1)).toBe(active);
    expect(entries.lookup(key, now + KEY_COMPARISON_MS)).toBeUndefined();
    entries.remember(key, record, now);
    expect(entries.lookup(key, now - 1)).toBeUndefined();
    entries.remember(key, { ...record, expiresAt: now + 1 }, now);
    expect(entries.lookup(key, now + 1)).toBeUndefined();
    for (const overrides of [
      { orgName: "x".repeat(2049) }, { grantAvailable: 0 }, { perToolKey: 1 }, { revokedAt: now }, { verified: 0 }, { version: 2 },
    ]) {
      entries.remember(key, { ...record, ...overrides }, now);
      expect(entries.lookup(key, now)).toBeUndefined();
    }
    for (let i = 0; i <= KEY_COMPARISON_CAPACITY; i++) {
      entries.remember(i.toString(16).padStart(12, "0"), record, now);
    }
    expect(entries.lookup("0".repeat(16), now)).toBeUndefined();
    expect(entries.lookup("1".padStart(12, "0"), now)).toBeTruthy();
    entries.remember(key, record, now);
    const other = key.slice(0, 12) + "b".repeat(52);
    const prior = entries.lookup(other, now)!;
    entries.remember(other, { ...record, id: "k2" }, now);
    entries.forget(key, prior);
    expect(entries.lookup(other, now)?.id).toBe("k2");
  });

  it("checks one current principal and every issued field even if the index proposes a different row", async () => {
    const w = await world();
    const { auth, sqlite } = w.env;
    const { owner, id: org } = w.acme;
    await mint(owner.browser, { selection: "required" });
    await mint(owner.browser, { name: "Second", scopes: ["context:read"] });
    const keys = sqlite.prepare("select keyHash from mcpAccessKey order by rowid").all() as { keyHash: string }[];
    const first = keys[0]!.keyHash;
    const second = keys[1]!.keyHash;
    const db = auth.security.db;
    const previous = (await credentialState(db, { hash: first }))!;
    const append = (snapshot = previous, digest = first) => appendKeyUse(db, snapshot, digest, null, Date.now());
    expect(await append(previous, second)).toBe(false);
    for (const change of [
      { userId: "other" }, { organizationId: "other" }, { id: "other" }, { slug: "other" }, { orgName: "Other" },
      { scopes: "[]" }, { role: "member" }, { teams: '["other"]' }, { requiresSelection: 0 },
      { fixedKey: 1 }, { inputReview: "unexpected" },
      { membershipVersion: (previous.membershipVersion ?? 0) + 1 }, { expiresAt: previous.expiresAt - 1 },
    ]) expect(await append({ ...previous, ...change })).toBe(false);
    sqlite.prepare("insert into member(id,userId,organizationId,role,createdAt) values (?,?,?,?,?)")
      .run("duplicate", owner.id, org, "owner", Date.now());
    expect(await append()).toBe(false);
    expect(auditRows(w.env, "mcp_key.used")).toEqual([]);
    sqlite.prepare("delete from member where id='duplicate'").run();
    expect(await append()).toBe(true);
    expect(auditRows(w.env, "mcp_key.used")).toHaveLength(1);
  });

  it.each(["read", "compare"] as const)("fresh scopes, organization, role and teams with %s", async mode => {
    const w = await world(undefined, mode);
    const { sqlite } = w.env;
    const { owner, id } = w.acme;
    const { key } = await mint(owner.browser);
    const issue = async () => {
      const reply = await trade(w, key!);
      expect(reply.status).toBe(200);
      return decodeJwt(reply.json.access_token as string);
    };
    const initial = await issue();
    const prepared = vi.spyOn(sqlite, "prepare");
    let next;
    try {
      next = await issue();
      expect(prepared.mock.calls.length).toBe(mode === "compare" ? 3 : 4);
      expect(prepared.mock.calls.filter(([sql]) => sql.includes("mcp_key.used"))).toHaveLength(1);
    } finally { prepared.mockRestore(); }
    expect(next.jti).not.toEqual(initial.jti);
    sqlite.prepare("update mcpAccessKey set scopes=?").run('["context:read"]');
    const changed = vi.spyOn(sqlite, "prepare");
    try {
      expect((await issue()).scope).toBe("context:read");
      expect(changed.mock.calls.length).toBe(mode === "compare" ? 5 : 4);
    } finally { changed.mockRestore(); }
    sqlite.prepare("update organization set name=? where id=?").run("New name", id);
    expect((await issue()).org).toMatchObject({ name: "New name" });
    sqlite.prepare("update member set role=? where organizationId=? and userId=?").run("member", id, owner.id);
    expect((await issue()).org).toMatchObject({ role: "member" });
    const team = "tem_" + "a".repeat(26);
    sqlite.prepare("insert into orgTeam(id,organizationId,name,createdAt,updatedAt) values(?,?,?,1,1)").run(team, id, "Team");
    sqlite.prepare("insert into orgTeamMember(teamId,organizationId,userId,createdAt) values(?,?,?,1)").run(team, id, owner.id);
    expect((await issue()).org).toMatchObject({ teams: [team] });
    const updated = await Promise.all(Array.from({ length: 8 }, issue));
    expect(new Set(updated.map(row => row.jti)).size).toBe(8);
    expect(auditRows(w.env, "mcp_key.used")).toHaveLength(14);
    sqlite.prepare("update user set emailVerified=0 where id=?").run(owner.id);
    expect((await trade(w, key!)).json.error).toBe("invalid_grant");
    expect(auditRows(w.env, "mcp_key.used")).toHaveLength(14);
    expect(auditRows(w.env, "mcp_key.refused")).toHaveLength(1);
  });

  it("never repeats an uncertain write on a warm redemption", async () => {
    const w = await world();
    const { key } = await mint(w.acme.owner.browser);
    expect((await trade(w, key!)).status).toBe(200);
    const actual = identity.appendKeyUse;
    const audit = vi.spyOn(identity, "appendKeyUse").mockImplementationOnce(async (...args) => {
      await actual(...args);
      throw new Error("Fixture lost the acknowledgement");
    });
    try {
      const outcome = await trade(w, key!).catch(() => undefined);
      expect(outcome?.json?.access_token).toBeUndefined();
      expect(audit).toHaveBeenCalledOnce();
    } finally { audit.mockRestore(); }
    expect(auditRows(w.env, "mcp_key.used")).toHaveLength(2);
  });
});
