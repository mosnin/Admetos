import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { decodeJwt } from "jose";
import { MCP_ACCESS_KEY_GRANT, MCP_STATELESS_VERSION } from "@admetos/contracts";
import { ACCESS_KEYS_PER_PERSON, mintAccessKey } from "../src/access-keys.js";
import { saveBoundary } from "../src/mcp-boundaries.js";
import { installFirstPartyApp } from "../src/clients.js";
import { bumpMembershipVersion } from "../src/security.js";
import { exportAccount } from "../src/rights.js";
import { ISSUER, cheapPasswordHasher, manifest, org, register, setup, tokenRequest, Browser } from "./helpers.js";

const route = "/mcp-keys/reads";
const list = "admetos.read-list/v1 person\nagenda_list_items context:read\nnotes_get_item drive:app\n";
const input = { name: "File review", org: "acme", minutes: "60", readList: list, intent: "preview" };
type Form = Record<string, string>;

async function world() {
  const env = await setup({ passwordHasher: cheapPasswordHasher, keyRecheck: "compare" });
  const gateway = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const acme = await org(env, "acme");
  const install = async (id: string, scope: string, name: string) => {
    await register(env, {
      ...(manifest({ id, firstParty: true, scopes: ["openid", "org:read", scope, "context:write"] }) as object),
      mcp: { url: "https://" + id + ".example.com/mcp", protocolVersion: MCP_STATELESS_VERSION, tools: [
        { name, effect: "read", access: { scopes: [scope], principals: ["person"] } },
        { name: "other", effect: "read", access: { scopes: [scope], principals: ["person"] } },
        { name: "write", effect: "write", access: { scopes: [scope], principals: ["person"] } },
        { name: "admin", effect: "read", access: { scopes: [scope], principals: ["person"], personRoles: ["owner"] } },
      ] },
    });
    await installFirstPartyApp(env.auth, env.config, { org: "acme", appId: id }, { headers: env.operator });
  };
  await install("agenda", "context:read", "list_items");
  await install("notes", "drive:app", "get_item");
  const browser = acme.member.browser;
  const trade = (key: string) => tokenRequest(env, gateway, new URLSearchParams({ grant_type: MCP_ACCESS_KEY_GRANT, access_key: key }));
  const directory = async (token: string) => {
    const res = await env.app.request(ISSUER + "/mcp/apps?access=1", { headers: { authorization: "Bearer " + token } });
    return { status: res.status, body: await res.json() };
  };
  const logs = () => env.sqlite.prepare(`select action, target, detail from auditLog
      where action in ('mcp_permissions.changed','mcp_key.created') order by seq`).all();
  return { env, acme, browser, trade, directory, logs };
}

function fields(html: string) {
  return Object.fromEntries([...html.matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)]
    .map(m => [m[1]!, m[2]!.replaceAll("&amp;", "&")]));
}
async function preview(browser: Browser, form = input): Promise<Form> {
  const result = await browser.post(route, form);
  expect(result.status).toBe(200);
  expect(result.headers.get("cache-control")).toContain("no-store");
  const html = await result.text();
  expect(html).toContain("Review fixed read key");
  expect(html).not.toContain("amk_");
  const saved = fields(html);
  expect(Object.keys(saved).sort()).toEqual(["id", "minutes", "name", "org", "readList", "stamp", "start"]);
  return { ...saved, confirm: "yes", intent: "issue" };
}
async function created(res: Response) {
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toContain("no-store");
  expect(res.headers.has("location")).toBe(false);
  const html = await res.text();
  expect(html).toContain("Only your reviewed reads are eligible.");
  expect(html).not.toContain("Product tools and workspace graph reads start off");
  const keys = [...html.matchAll(/value="(amk_[A-Za-z0-9]+)"/g)];
  expect(keys).toHaveLength(1);
  return keys[0]![1]!;
}

it("issues one receipt-bound key, blocks changes and applies current parent rules even to an earlier token", async () => {
  const { env, acme, browser, logs, trade, directory } = await world();
  const view = await browser.fetch(route + "?org=acme");
  expect(view.status).toBe(200);
  const choices = await view.text();
  expect(choices).toContain('value="agenda_list_items context:read"');
  expect(choices).not.toContain("agenda_write");
  expect(choices).not.toContain("agenda_admin");
  const reviewed = await preview(browser);
  expect(reviewed.readList).toBe(list);
  expect(logs()).toHaveLength(0);
  const responses = await Promise.all([browser.post(route, reviewed), browser.post(route, reviewed)]);
  expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
  const key = await created(responses.find(r => r.status === 200)!);
  expect(await responses.find(r => r.status === 409)!.text()).not.toContain("amk_");
  const stored = env.sqlite.prepare(`select id,scopes,fixedReadDigest,expiresAt,requiresSelection from mcpAccessKey`).get() as Form;
  expect(stored).toMatchObject({ id: reviewed.id, requiresSelection: 1, expiresAt: Number(reviewed.start) + 3600000 });
  expect(JSON.parse(stored.scopes!)).toEqual(["context:read", "drive:app"]);
  const target = "key:" + stored.id;
  expect(logs()).toMatchObject([{ action: "mcp_permissions.changed" }, { action: "mcp_key.created" }]);
  expect(JSON.stringify(logs())).not.toMatch(/agenda|list_items|notes_get|context:read|drive:app|File review|amk_/);
  const permissions = await (await browser.fetch("/mcp-permissions?org=acme&target=" + target)).text();
  expect(permissions).toContain("This key’s read list is fixed");
  expect(permissions).toContain("Copy the fixed read list");
  expect(permissions).toContain(list);
  expect(permissions).not.toContain("Preview read list");
  expect(permissions).not.toContain("Save permissions");
  const receipt = await browser.post("/mcp-permissions/receipt", fields(permissions));
  expect(receipt.status).toBe(200);
  const body = await receipt.text();
  expect("sha256:" + createHash("sha256").update(body).digest("hex")).toEqual(stored.fixedReadDigest);
  expect(JSON.parse(body)).toMatchObject({ revision: 1, boundary: { mode: "custom", graph: false, apps: [
    { app: "agenda", tools: ["list_items"] }, { app: "notes", tools: ["get_item"] },
  ] } });
  expect(body).not.toContain(key);
  const mine = await exportAccount((await env.auth.$context).adapter, env.auth.security, acme.member.id);
  expect(mine?.mcpKeys).toMatchObject([{ id: reviewed.id, requiresSelection: true, fixedRead: true }]);
  expect(JSON.stringify(mine?.mcpKeys)).not.toMatch(/amk_|"keyHash"|"hint"|sha256:/);
  expect(await (await browser.fetch("/mcp-keys")).text()).not.toContain(key);
  expect(browser.urls.join("\n")).not.toContain(key);
  expect((await browser.post("/mcp-permissions", { org: "acme", target, revision: "1", preset: "off" })).status).toBe(409);
  expect(await saveBoundary(env.auth.security.db, acme.id, acme.member.id, {
    kind: "key", userId: acme.member.id, keyId: stored.id!,
  }, 1, { version: 1, mode: "off" })).toBe(false);
  expect(() => env.sqlite.exec("update mcpBoundary set revision=2 where kind='key'")).toThrow(/fixed read/);
  expect(() => env.sqlite.exec("update mcpAccessKey set fixedReadDigest=null")).toThrow(/fixed read/);
  expect(() => env.sqlite.exec("update mcpAccessKey set expiresAt=expiresAt+1000")).toThrow(/fixed read/);
  const traded = await trade(key);
  expect(traded.status).toBe(200);
  const token = String(traded.json.access_token);
  expect(decodeJwt(token).scope).toBe("context:read drive:app");
  expect((await directory(token)).body).toMatchObject({ apps: [
    { id: "agenda", scopes: ["context:read"], tools: [{ name: "list_items" }] },
    { id: "notes", scopes: ["drive:app"], tools: [{ name: "get_item" }] },
  ] });
  expect(await saveBoundary(env.auth.security.db, acme.id, acme.member.id, {
    kind: "person", userId: acme.member.id,
  }, 0, { version: 1, mode: "off" })).toBe(true);
  expect((await directory(token)).body).toMatchObject({ apps: [] });
  expect((await browser.post("/mcp-keys/revoke", { key: stored.id! })).status).toBe(303);
  expect((await trade(key)).json.error).toBe("invalid_grant");
  expect((await directory(token)).status).not.toBe(200);
});

it("accepts explicit choices, warns on mixed scopes, and refuses a second issue after deleting the first key", async () => {
  const { env, browser, logs, trade } = await world();
  const body = new URLSearchParams({ ...input, readList: "", choice: "notes_get_item drive:app" });
  body.append("choice", "agenda_list_items context:read");
  const result = await browser.fetch(route, { method: "POST", headers: { origin: ISSUER }, body });
  expect(result.status).toBe(200);
  const html = await result.text();
  expect(html).toContain("Some scopes can also cover actions.");
  expect(html).toContain("2 reads · 2 apps");
  const reviewed = { ...fields(html), intent: "issue", confirm: "yes" } as Form;
  expect(reviewed.readList).toBe(list);
  // A browser submitting hidden form values uses CRLF.
  reviewed.readList = list.replaceAll("\n", "\r\n");
  const key = await created(await browser.post(route, reviewed));
  expect(() => env.sqlite.exec("delete from mcpBoundary where kind='key'")).toThrow(/fixed read/);
  expect(() => env.sqlite.exec(`insert or replace into mcpBoundary
    (organizationId,selector,kind,userId,revision,boundary,updatedAt,updatedBy)
    select organizationId,selector,'person',userId,2,'{"version":1,"mode":"inherit"}',updatedAt,updatedBy
      from mcpBoundary where kind='key'`)).toThrow(/fixed read/);
  expect((await browser.post("/mcp-keys/delete", { key: reviewed.id! })).status).toBe(303);
  expect((await browser.post(route, reviewed)).status).toBe(409);
  expect((await trade(key)).json.error).toBe("invalid_grant");
  expect(env.sqlite.prepare("select id from mcpAccessKey").all()).toHaveLength(0);
  expect(env.sqlite.prepare("select keyId from mcpBoundary where kind='key'").all()).toHaveLength(0);
  expect(logs()).toHaveLength(2);
});

it("binds the complete review to one user, session and five-minute window", async () => {
  const { env, acme, browser, logs } = await world();
  const reviewed = await preview(browser);
  const sibling = new Browser(env);
  expect((await sibling.post("/login/password", { email: acme.member.email, password: "correct horse battery" })).status).toBe(303);
  expect((await sibling.post(route, reviewed)).status).toBe(409);
  expect((await acme.owner.browser.post(route, reviewed)).status).toBe(409);
  const invalid: Form[] = [
    { name: "Other name" }, { org: "another" }, { confirm: "true" }, { minutes: "480" },
    { start: String(Number(reviewed.start) - 1) }, { start: "0" + reviewed.start }, { id: "mak_" + "a".repeat(24) },
    { stamp: "a".repeat(44) }, { stamp: "a".repeat(129) }, { stamp: "" }, { extra: "read" },
    { readList: list.replace("list_items", "other") }, { choice: "agenda_list_items context:read" },
  ];
  for (const changes of invalid) {
    const response = await browser.post(route, { ...reviewed, ...changes });
    expect(response.status, JSON.stringify(changes)).toBe(409);
    expect(await response.text()).not.toContain("amk_");
  }
  const clock = vi.spyOn(Date, "now").mockReturnValue(Number(reviewed.start) + 300_000);
  try {
    expect((await browser.post(route, reviewed)).status).toBe(409);
  } finally { clock.mockRestore(); }
  expect(env.sqlite.prepare("select id from mcpAccessKey").all()).toHaveLength(0);
  expect(logs()).toHaveLength(0);
});

it("requires a verified same-origin form and a single valid input format with exact approved person reads", async () => {
  const { browser, env, logs } = await world();
  const guest = new Browser(env);
  expect((await guest.fetch(route)).status).toBe(303);
  expect((await guest.post(route, input)).status).toBe(303);
  expect((await browser.fetch(route + "?org=other")).status).toBe(404);
  expect((await browser.fetch(route + "?org=acme&org=acme")).status).toBe(400);
  expect((await browser.fetch(route + "?unrecognized=1")).status).toBe(400);
  expect((await browser.post(route + "?org=acme", input)).status).toBe(400);
  const post = (body: BodyInit, origin = ISSUER) => browser.fetch(route, { method: "POST", headers: { origin }, body });
  expect((await post(new URLSearchParams(input), "https://other.example")).status).toBe(403);
  expect((await post(JSON.stringify(input))).status).toBe(400);
  expect((await post(new URLSearchParams({ ...input, readList: "x".repeat(96 * 1024) }))).status).toBe(413);
  const repeated = new URLSearchParams(input);
  repeated.append("minutes", "60");
  expect((await post(repeated)).status).toBe(400);
  const invalid: Form[] = [
    { name: "" }, { name: "x".repeat(61) }, { name: "\u202eevil" }, { name: "amk_" + "A".repeat(52) }, { org: "other" },
    { minutes: "5" }, { minutes: "43201" }, { minutes: "1e3" }, { readList: "" },
    { readList: list.replace("person", "agent") }, { readList: list.replace("list_items", "write") },
    { readList: list.replace("list_items", "admin") }, { readList: list.replace("agenda", "unknown") },
    { readList: list.replace("agenda_list_items", "admetos_graph") }, { readList: list.replace("drive:app", "wallet:charge") },
    { readList: list.replace("drive:app", "drive:read") }, { readList: list + "agenda_list_items context:read\n" },
    { readList: list + "a".repeat(24576) }, { choice: "agenda_list_items context:read" },
    { readList: "", choice: "agenda_list_items context:read\nnotes_get_item drive:app" },
    { intent: "other" }, { userId: "other" },
  ];
  for (const changes of invalid) {
    const response = await browser.post(route, { ...input, ...changes });
    expect(response.status, Object.keys(changes).join(",")).toBe(400);
    expect(await response.text()).not.toMatch(/amk_|agenda_list_items|notes_get_item/);
  }
  expect(logs()).toHaveLength(0);
});

it("rechecks unchanged-looking parent edits, membership versions, app availability and key client policy", async () => {
  const { env, acme, browser } = await world();
  const save = (revision: number, keys: boolean) => saveBoundary(env.auth.security.db, acme.id, acme.owner.id,
    { kind: "workspace" }, revision, { version: 1, mode: "inherit", requireSelection: true, clients: {
      keys, oauth: "all", agents: true, specialists: true, approved: [],
    } });
  expect(await save(0, true)).toBe(true);
  const reviewed = await preview(browser);
  expect(await save(1, true)).toBe(true);
  expect((await browser.post(route, reviewed)).status).toBe(409);
  const updated = await preview(browser);
  await bumpMembershipVersion(env.auth.security.db, acme.id, acme.member.id);
  expect((await browser.post(route, updated)).status).toBe(409);
  const current = await preview(browser);
  env.sqlite.prepare("update appInstallation set mcpGrant=null where appId='agenda' and organizationId=?").run(acme.id);
  expect((await browser.post(route, current)).status).toBe(409);
  const other = { ...input, readList: list.replace("agenda_list_items context:read\n", "") };
  const remaining = await preview(browser, other);
  expect(await save(2, false)).toBe(true);
  expect((await browser.post(route, remaining)).status).toBe(409);
  expect((await browser.post(route, other)).status).toBe(400);
  const page = await (await browser.fetch(route + "?org=acme")).text();
  expect(page).not.toContain("notes_get_item");
  expect(env.sqlite.prepare("select id from mcpAccessKey").all()).toHaveLength(0);
});

it("never extends the original parent expiry even after that rule is relaxed", async () => {
  const { env, acme, browser, trade } = await world();
  const target = { kind: "person" as const, userId: acme.member.id };
  const expiresAt = Math.floor(Date.now() / 1000) + 90;
  expect(await saveBoundary(env.auth.security.db, acme.id, acme.member.id, target, 0,
    { version: 1, mode: "inherit", expiresAt })).toBe(true);
  const reviewed = await preview(browser, { ...input, minutes: "43200" });
  const key = await created(await browser.post(route, reviewed));
  expect(await saveBoundary(env.auth.security.db, acme.id, acme.member.id, target, 1,
    { version: 1, mode: "inherit" })).toBe(true);
  expect(env.sqlite.prepare("select expiresAt from mcpAccessKey").get()).toEqual({ expiresAt: expiresAt * 1000 });
  const traded = await trade(key);
  expect(traded.status).toBe(200);
  expect(decodeJwt(String(traded.json.access_token)).exp).toBe(expiresAt);
});

it.each(["mcp_permissions.changed", "mcp_key.created"])("rolls back the entire issue if the %s audit fails", async action => {
  const { env, browser, logs } = await world();
  const reviewed = await preview(browser);
  env.sqlite.exec(`create trigger fail_audit before insert on auditLog when new.action='${action}' begin
      select raise(abort, 'synthetic failure'); end;`);
  const response = await browser.post(route, reviewed);
  expect(response.status).toBe(503);
  expect(response.headers.get("cache-control")).toContain("no-store");
  const html = await response.text();
  expect(html).toContain("Check your access keys.");
  expect(html).not.toMatch(/amk_|agenda_list_items|notes_get_item|synthetic failure/);
  expect(logs()).toHaveLength(0);
  expect(env.sqlite.prepare("select id from mcpAccessKey").all()).toHaveLength(0);
  expect(env.sqlite.prepare("select selector from mcpBoundary").all()).toHaveLength(0);
});

it("serializes the final slot across ordinary and fixed keys", async () => {
  const { env, acme, browser, logs } = await world();
  const { adapter } = await env.auth.$context;
  const normal = () => mintAccessKey(env.auth.security.db, adapter, env.auth.security.audit, {
    userId: acme.member.id, organizationId: acme.id, name: "Normal", scopes: ["org:read"], days: 1, requiresSelection: false,
  });
  for (let i = 0; i < ACCESS_KEYS_PER_PERSON - 1; i++) await normal();
  const a = await preview(browser);
  const b = await preview(browser);
  const attempts = await Promise.all([browser.post(route, a).then(r => r.status), browser.post(route, b).then(r => r.status),
    normal().then(() => 200, () => 409), normal().then(() => 200, () => 409)]);
  expect(attempts.sort()).toEqual([200, 409, 409, 409]);
  expect((await browser.post(route, await preview(browser))).status).toBe(409);
  await expect(normal()).rejects.toThrow(/25 keys/);
  expect(env.sqlite.prepare("select id from mcpAccessKey").all()).toHaveLength(ACCESS_KEYS_PER_PERSON);
  expect(logs().filter(row => (row as Form).action === "mcp_key.created")).toHaveLength(ACCESS_KEYS_PER_PERSON);
});

it.each(["sign out", "role change", "new parent", "membership change"])("detects a concurrent %s after preview revalidation", async change => {
  const { env, acme, browser } = await world();
  const reviewed = await preview(browser);
  const sqlite = env.sqlite;
  const actual = sqlite.prepare.bind(sqlite);
  const alter = () => {
    if (change === "sign out") actual("delete from session where userId=?").run(acme.member.id);
    if (change === "role change") actual("update member set role='admin' where userId=? and organizationId=?")
      .run(acme.member.id, acme.id);
    if (change === "new parent") actual(`insert into mcpBoundary (organizationId,selector,kind,revision,boundary,updatedAt,updatedBy)
       values (?,json_array('workspace'),'workspace',1,'{"version":1,"mode":"off"}',1,?)`).run(acme.id, acme.owner.id);
    if (change === "membership change") actual(`insert into membershipVersion (organizationId,userId,version) values (?,?,1)
      on conflict(organizationId,userId) do update set version=version+1`).run(acme.id, acme.member.id);
  };
  let attempts = 0;
  const spy = vi.spyOn(sqlite, "prepare").mockImplementation(query => {
    if (query.includes('insert into "mcpIssueFixedRead"')) { attempts++; alter(); }
    return actual(query);
  });
  try {
    const result = await browser.post(route, reviewed);
    expect(attempts).toBe(1);
    expect(result.status).toBe(409);
    expect(await result.text()).not.toContain("amk_");
  } finally { spy.mockRestore(); }
  expect(sqlite.prepare("select id from mcpAccessKey").all()).toHaveLength(0);
  expect(sqlite.prepare("select keyId from mcpBoundary where kind='key'").all()).toHaveLength(0);
});

it("does not issue or disclose another secret when the confirmation page fails after commit", async () => {
  const { env, browser, logs } = await world();
  const reviewed = await preview(browser);
  const actual = env.sqlite.prepare.bind(env.sqlite);
  let attempts = 0;
  const spy = vi.spyOn(env.sqlite, "prepare").mockImplementation(query => {
    if (query.includes('insert into "mcpIssueFixedRead"')) attempts++;
    else if (attempts && query.includes('from "mcpAccessKey"')) throw Error("Synthetic read failure");
    return actual(query);
  });
  try {
    const result = await browser.post(route, reviewed);
    expect(result.status).toBe(503);
    expect(attempts).toBe(1);
    expect(await result.text()).not.toMatch(/amk_|Synthetic read failure/);
  } finally { spy.mockRestore(); }
  expect((await browser.post(route, reviewed)).status).toBe(409);
  expect(await (await browser.fetch("/mcp-keys")).text()).not.toContain("amk_");
  expect(env.sqlite.prepare("select id from mcpAccessKey").all()).toEqual([{ id: reviewed.id }]);
  expect(logs()).toHaveLength(2);
  expect((await browser.post("/mcp-keys/revoke", { key: reviewed.id! })).status).toBe(303);
});
