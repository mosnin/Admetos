import { describe, expect, it } from "vitest";
import { decodeJwt } from "jose";
import { ACCESS_TOKEN_TYPE, MCP_ACCESS_KEY_CLIENT, MCP_ACCESS_KEY_GRANT, MCP_AUDIENCE, TOKEN_EXCHANGE_GRANT, isMcpAccessKey } from "@admetos/contracts";
import { ACCESS_KEY_PRESETS, ACCESS_KEY_SPEND_SCOPES, AccessKeyRefused, mintAccessKey } from "../src/access-keys.js";
import { installFirstPartyApp } from "../src/clients.js";
import { listUserOrgs } from "../src/org.js";
import { bumpMembershipVersion } from "../src/security.js";
import { ISSUER, appAudience, manifest, org, person, register, setup, tokenRequest, type Env } from "./helpers.js";

/** MCP access keys (ADR 0059): minted by a person on the console, traded by the gateway, checked on every use. */

const APP_SCOPES = ["openid", "profile", "email", "org:read", "context:read", "context:write", "events:publish"];

async function world() {
  const env = await setup();
  const gateway = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const govern = await register(env, manifest({ id: "govern", firstParty: true, scopes: ["openid", "org:read"] }));
  await register(env, { ...(manifest({ id: "operate", firstParty: true, scopes: APP_SCOPES }) as object), mcp: { url: "https://operate.example.com/api/mcp" } });
  const acme = await org(env, "acme");
  await installFirstPartyApp(env.auth, env.config, { org: "acme", appId: "operate" }, { headers: env.operator });
  return { env, gateway, govern, acme };
}

type World = Awaited<ReturnType<typeof world>>;

/** Mint through the console page, as a person would; the key is read off the page. */
async function mint(browser: World["acme"]["owner"]["browser"], fields: { name?: string; org?: string; days?: string; scopes?: string[]; preset?: string } = {}) {
  const body = new URLSearchParams({ name: fields.name ?? "Grok", org: fields.org ?? "acme", days: fields.days ?? "30" });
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
  return { status: res.status, json: (await res.json()) as { apps?: { id: string; scopes: string[]; catalogBinding: string; installationBinding: string }[]; org?: { slug: string } } };
}

function auditRows(env: Env, action: string) {
  return env.sqlite.prepare(`select * from "auditLog" where "action" = ? order by "seq"`).all(action) as Record<string, unknown>[];
}

describe("MCP access keys", () => {
  it("reuses one key's authority on renewal and separates grants of identical scope", async () => {
    const w = await world();
    const first = (await mint(w.acme.owner.browser)).key!;
    const second = (await mint(w.acme.owner.browser)).key!;
    const read = async (key: string) => {
      const issued = await trade(w, key);
      const response = await catalog(w.env, issued.json.access_token as string);
      expect(response.status).toBe(200);
      expect(JSON.stringify(response.json)).not.toContain(key);
      return response.json.apps![0]!;
    };
    const a = await read(first), b = await read(second);
    expect(a.catalogBinding).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect((await read(first)).catalogBinding).toBe(a.catalogBinding);
    expect(b.installationBinding).toBe(a.installationBinding);
    expect(b.catalogBinding).not.toBe(a.catalogBinding);
  });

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
      { userId: w.acme.owner.id, organizationId: w.acme.id, name: "Old", scopes: ["org:read"], days: 1 },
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
      mintAccessKey(w.env.auth.security.db, (await w.env.auth.$context).adapter, w.env.auth.security.audit, { userId: stranger.id, organizationId: w.acme.id, name: "x", scopes: ["org:read"], days: 1 }),
    ).rejects.toBeInstanceOf(AccessKeyRefused);
  });

  it("work for someone with only a personal space, with the form's defaults", async () => {
    const w = await world();
    const solo = await person(w.env, "solo@example.com");
    const page = await (await solo.browser.fetch("/mcp-keys")).text();
    const personal = (await listUserOrgs((await w.env.auth.$context).adapter, solo.id))[0]!;
    expect(page).toContain(`value="${personal.slug}" selected`);
    expect(page).toContain(`id="preset-read" name="preset" value="read" checked`);
    // The form as it arrives: Read, with every Custom box as the browser would send it, which Read ignores.
    const { key } = await mint(solo.browser, { org: personal.slug, preset: "read", scopes: ["wallet:charge", "org:read"] });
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
    const w = await world();
    const { html } = await mint(w.acme.owner.browser);
    expect(html).toContain(`data-copy="minted-key"`);
    expect(html).toContain(`data-copy="minted-url"`);
    expect(html).toContain(`<script src="/assets/access-keys.js" defer></script>`);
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
