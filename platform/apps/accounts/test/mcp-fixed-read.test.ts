import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { decodeJwt } from "jose";
import { ACCESS_TOKEN_TYPE, MCP_ACCESS_KEY_GRANT, MCP_STATELESS_VERSION, TOKEN_EXCHANGE_GRANT, mcpPermit, type McpDestinationGrant } from "@admetos/contracts";
import { McpFixedReadInputs, canonicalJson, mcpFixedReadProof, type McpFixedReadProof } from "@admetos/contracts";
import { ACCESS_KEYS_PER_PERSON, accessKeyCheck, mintAccessKey } from "../src/access-keys.js";
import { personalRule } from "./mcp-personal-rule.js";
import { resolveAuthority } from "../src/mcp.js";
import { saveBoundary } from "../src/mcp-boundaries.js";
import { appendKeyUse, credentialState } from "../src/mcp-identity.js";
import { installFirstPartyApp } from "../src/clients.js";
import { bumpMembershipVersion } from "../src/security.js";
import { exportAccount } from "../src/rights.js";
import { auditPage } from "../src/pages.js";
import { ISSUER, appAudience, cheapPasswordHasher, manifest, org, register, setup, tokenRequest, Browser } from "./helpers.js";

const route = "/mcp-keys/reads";
const list = "admetos.read-list/v1 person\nagenda_list_items context:read\nnotes_get_item drive:app\n";
const input = { name: "File review", org: "acme", minutes: "60", readList: list, intent: "preview" };
type Form = Record<string, string>;

async function world(ticketed = false) {
  const env = await setup({ passwordHasher: cheapPasswordHasher, keyRecheck: "compare" });
  const gateway = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const acme = await org(env, "acme");
  const install = async (id: string, scope: string, name: string) => {
    await register(env, {
      ...(manifest({ id, firstParty: true, scopes: ["openid", "org:read", scope, "context:write"] }) as object),
      mcp: { url: "https://" + id + ".example.com/mcp", protocolVersion: MCP_STATELESS_VERSION, tools: [
        { name, effect: "read", ...(ticketed && { readTicket: id === "agenda" ? "single-use" : "fixed-single-use" }), access: { scopes: [scope], principals: ["person"] } },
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
  return { env, acme, browser, trade, directory, logs, gateway };
}

function fields(html: string) {
  return Object.fromEntries([...html.matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)]
    .map(m => [m[1]!, m[2]!.replaceAll("&quot;", '"').replaceAll("&amp;", "&")]));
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
  const commitment = "sha256:" + createHash("sha256").update(JSON.stringify([
    "admetos.fixed-read-list/v1", acme.id, acme.member.id, stored.id, list,
  ])).digest("hex");
  expect(JSON.stringify(logs())).not.toContain(commitment);
  expect(JSON.parse(body)).toMatchObject({ revision: 1, boundary: { mode: "custom", graph: false,
    fixedReadListDigest: commitment, expiresAt: Math.floor(Number(stored.expiresAt) / 1000), apps: [
    { app: "agenda", tools: ["list_items"] }, { app: "notes", tools: ["get_item"] },
  ] } });
  expect(body).not.toContain(key);
  const mine = await exportAccount((await env.auth.$context).adapter, env.auth.security, acme.member.id);
  expect(mine?.mcpKeys).toMatchObject([{ id: reviewed.id, requiresSelection: true, fixedRead: true }]);
  expect(JSON.stringify(mine?.mcpKeys)).not.toMatch(/amk_|"keyHash"|"hint"|sha256:/);
  expect(await (await browser.fetch("/mcp-keys")).text()).not.toContain(key);
  expect(browser.urls.join("\n")).not.toContain(key);
  expect((await browser.post("/mcp-permissions", { org: "acme", target, revision: "1", preset: "off" })).status).toBe(409);
  expect(await saveBoundary(env.auth.security.db, acme.id, acme.member.id,
    { kind: "person", userId: acme.member.id }, 0, JSON.parse(body).boundary)).toBe(false);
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

type ReadWorld = Awaited<ReturnType<typeof world>>;

const marker = "reviewed-field-34981";
const selectors = { agenda_list_items: { after: 3 }, notes_get_item: { file: marker + "</textarea><em>" } };
const setupInputs = { ...input, readInputs: JSON.stringify(selectors), readGrantLimit: "2" };

it("displays escaped arguments once, confirms only a signed commitment and rejects any change", async () => {
  const { browser, acme, logs, env } = await world();
  const initial = await browser.post(route, setupInputs);
  expect(initial.status).toBe(200);
  expect(initial.headers.get("cache-control")).toContain("no-store");
  const html = await initial.text();
  expect(html).toContain(marker + "&lt;/textarea&gt;&lt;em&gt;");
  expect(html.match(new RegExp(marker, "g"))).toHaveLength(1);
  const saved = fields(html);
  expect(saved).not.toHaveProperty("readInputs");
  expect(JSON.stringify(saved)).not.toContain(marker);
  const table = McpFixedReadInputs.parse(JSON.parse(saved.inputReview!));
  const again = fields(await (await browser.post(route, setupInputs)).text());
  const next = McpFixedReadInputs.parse(JSON.parse(again.inputReview!));
  expect(next.nonce).not.toBe(table.nonce);
  expect(next.hashes.some(h => table.hashes.includes(h))).toBe(false);
  const issue = { ...saved, intent: "issue", confirm: "yes" };
  expect((await acme.owner.browser.post(route, issue)).status).toBe(409);
  for (const inputReview of [
    "", "{}", "{", again.inputReview!, " " + saved.inputReview, saved.inputReview!.repeat(20),
    canonicalJson({ ...table, hashes: [...table.hashes].reverse() }), canonicalJson({ ...table, hashes: [table.hashes[0]] }),
  ]) expect((await browser.post(route, { ...issue, inputReview })).status).toBe(409);
  const missing = new URLSearchParams(issue);
  missing.delete("inputReview");
  expect((await browser.post(route, Object.fromEntries(missing))).status).toBe(409);
  expect((await browser.post(route, { ...issue, readInputs: setupInputs.readInputs })).status).toBe(409);
  for (const readInputs of ['{"notes_get_item":{}}', '{"agenda_list_items":{},"notes_get_item":{"secret":"test"}}', "x".repeat(8193)]) {
    expect((await browser.post(route, { ...input, readInputs })).status).toBe(400);
  }
  const duplicate = new URLSearchParams(setupInputs);
  duplicate.append("readInputs", setupInputs.readInputs);
  expect((await browser.fetch(route, {
    method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" }, body: duplicate.toString(),
  })).status).toBe(400);
  expect(logs()).toHaveLength(0);
  const res = await browser.post(route, issue);
  expect(await res.clone().text()).not.toContain(marker);
  await created(res);
  const page = await (await browser.fetch("/mcp-permissions?org=acme&target=key:" + saved.id)).text();
  const receipt = await (await browser.post("/mcp-permissions/receipt", fields(page))).text();
  expect(JSON.parse(receipt).boundary.fixedReadInputs).toEqual(table);
  expect(page + receipt).not.toContain(marker);
  expect(page).not.toContain(table.nonce);
  expect(env.sqlite.serialize().includes(Buffer.from(marker))).toBe(false);
});

it.each([false, true])("matches a single product slot before signing a read, with a grant cap %s", async bounded => {
  const { env, gateway, browser, trade, directory } = await world();
  const reviewed = fields(await (await browser.post(route, bounded ? setupInputs : { ...input, readInputs: setupInputs.readInputs })).text());
  const key = await created(await browser.post(route, { ...reviewed, intent: "issue", confirm: "yes" }));
  const token = String((await trade(key)).json.access_token);
  const table = McpFixedReadInputs.parse(JSON.parse(reviewed.inputReview!));
  expect(decodeJwt(token).admetos_read_inputs).toEqual(table);
  const hash = createHash("sha256").update(key).digest("hex");
  const db = env.auth.security.db;
  const matched = (await credentialState(db, { hash }))!;
  expect(matched.fixedKey).toBe(1);
  expect(JSON.parse(matched.inputReview!)).toEqual(table);
  for (const snapshot of [{ ...matched, fixedKey: 0, inputReview: null }, { ...matched, inputReview: null }]) {
    expect(await appendKeyUse(db, snapshot, hash, null, Date.now())).toBe(false);
  }
  expect(env.sqlite.prepare("select count(*) as n from auditLog where action='mcp_key.used'").get()).toEqual({ n: 1 });
  const { apps } = (await directory(token)).body as { apps: McpDestinationGrant[] };
  expect(JSON.stringify(apps)).not.toContain(table.nonce);
  const [agenda, notes] = apps;
  const proof = (await mcpFixedReadProof(table.nonce, "notes", "get_item", selectors.notes_get_item))!;
  const other = (await mcpFixedReadProof(table.nonce, "agenda", "list_items", selectors.agenda_list_items))!;
  const exchange = async (app: McpDestinationGrant, fixedInput?: McpFixedReadProof, listing = false) => {
    const permit = await mcpPermit(app, listing ? undefined : {
      params: { name: app.tools![0]!.name }, receipt: "test-receipt",
    });
    return tokenRequest(env, gateway, new URLSearchParams({
      grant_type: TOKEN_EXCHANGE_GRANT, subject_token: token, subject_token_type: ACCESS_TOKEN_TYPE,
      resource: appAudience(app.id), admetos_mcp: JSON.stringify({ ...permit, fixedInput }),
    }));
  };
  const issued = () => (env.sqlite.prepare("select readGrantsUsed as n from mcpAccessKey").get() as { n: number }).n;
  expect((await exchange(notes!, undefined, true)).status).toBe(200);
  for (const wrong of [undefined, other, { ...proof, nonce: crypto.randomUUID() }, { ...proof, digest: other.digest },
    await mcpFixedReadProof(table.nonce, "notes", "get_item", { file: "other" })]) {
    expect((await exchange(notes!, wrong)).status).toBe(400);
  }
  expect((await exchange(agenda!, proof)).status).toBe(400);
  expect((await exchange(notes!, proof, true)).status).toBe(400);
  expect(issued()).toBe(0);
  const approved = await exchange(notes!, proof);
  expect(approved.status).toBe(200);
  const signed = decodeJwt(String(approved.json.access_token));
  expect(signed).toMatchObject({ admetos_mcp: { fixedInput: proof } });
  expect(signed).not.toHaveProperty("admetos_read_inputs");
  expect(JSON.stringify(signed)).not.toContain(other.digest);
  expect((await exchange(agenda!, other)).status).toBe(200);
  expect(issued()).toBe(bounded ? 2 : 0);
  expect((await trade(key)).status).toBe(bounded ? 400 : 200);
  const logs = JSON.stringify(env.sqlite.prepare("select detail from auditLog").all());
  for (const hidden of [marker, table.nonce, ...table.hashes]) expect(logs).not.toContain(hidden);
});

async function limited(w: ReadWorld, limit: number) {
  const { env, gateway, browser, trade, directory } = w;
  const response = await browser.post(route, { ...input, readGrantLimit: String(limit) });
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain("Lifetime read grants · <strong>" + limit + "</strong>");
  const reviewed = fields(html);
  expect(reviewed.readGrantLimit).toBe(String(limit));
  const id = reviewed.id!;
  const key = await created(await browser.post(route, { ...reviewed, intent: "issue", confirm: "yes" }));
  const token = String((await trade(key)).json.access_token);
  const { apps } = (await directory(token)).body as { apps: McpDestinationGrant[] };
  expect(apps.map(a => a.id)).toEqual(["agenda", "notes"]);
  const use = async (target: number, listing = false, name?: string) => {
    const app = apps[target % 2]!;
    const permit = await mcpPermit(app, listing ? undefined : {
      params: { name: name ?? app.tools![0]!.name }, receipt: "receipt-" + target,
    });
    return tokenRequest(env, gateway, new URLSearchParams({
      grant_type: TOKEN_EXCHANGE_GRANT, subject_token: token, subject_token_type: ACCESS_TOKEN_TYPE,
      resource: appAudience(app.id), admetos_mcp: JSON.stringify(permit),
    }));
  };
  const count = () => (env.sqlite.prepare(`select readGrantsUsed as used from mcpAccessKey where id=?`)
    .get(id) as { used: number }).used;
  return { id, key, token, use, count };
}

it("serializes a lifetime allowance across two product audiences and exhausts even previously issued subjects", async () => {
  const w = await world();
  const { env, acme, browser } = w;
  const { id, key, token, count, use } = await limited(w, 7);
  expect((await use(0, true)).status).toBe(200);
  expect((await use(1, true)).status).toBe(200);
  expect((await use(2, false, "other")).status).toBe(400);
  expect((await use(2, false, "write")).status).toBe(400);
  expect(count()).toBe(0);
  const permissions = await (await browser.fetch("/mcp-permissions?org=acme&target=key:" + id)).text();
  const receipt = await browser.post("/mcp-permissions/receipt", fields(permissions));
  const approved = await receipt.text();
  expect(JSON.parse(approved)).toMatchObject({ boundary: { mode: "custom", readGrantLimit: 7 } });
  expect(approved).not.toContain("readGrantsUsed");
  expect(JSON.parse(String((w.logs()[1] as { detail: string }).detail))).toMatchObject({ fixedRead: true, readGrantLimit: 7 });
  expect((await use(0)).status).toBe(200);
  expect((await w.trade(key)).status).toBe(200);
  expect(count()).toBe(1);
  expect(await (await browser.fetch("/mcp-keys")).text()).toContain("1 of 7 lifetime read grants used");
  const burst = await Promise.all(Array.from({ length: 24 }, (_, i) => use(i + 1)));
  expect(burst.filter(r => r.status === 200)).toHaveLength(6);
  expect(burst.filter(r => r.json.error === "invalid_grant")).toHaveLength(18);
  expect(count()).toBe(7);
  expect((await w.trade(key)).json.error).toBe("invalid_grant");
  expect((await w.directory(token)).status).toBe(401);
  expect((await use(40)).json.error).toBe("invalid_grant");
  const screen = await (await browser.fetch("/mcp-keys")).text();
  expect(screen).toContain("7 of 7 lifetime read grants used");
  expect(screen).toContain("Exhausted");
  const closed = await (await browser.fetch("/mcp-permissions?org=acme&target=key:" + id)).text();
  expect(closed).toContain("This key has used all its read grants.");
  expect(closed).toContain("7 of 7 lifetime read grants used");
  expect(closed).toContain("It carries no key, lifetime, grant limit or approval.");
  expect(await (await browser.post("/mcp-permissions/receipt", fields(closed))).text()).toBe(approved);
  const mine = await exportAccount((await env.auth.$context).adapter, env.auth.security, acme.member.id);
  expect(mine?.mcpKeys).toMatchObject([{ id, readGrantLimit: 7, readGrantsUsed: 7 }]);
  const events = env.sqlite.prepare(`select detail from auditLog where action='token.exchanged'
    and json_extract(detail,'$.purpose')='call' order by seq`).all() as { detail: string }[];
  expect(events.map(e => JSON.parse(String(e.detail)).readGrantNumber)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  expect(JSON.stringify(events)).not.toMatch(/amk_|mak_|sha256:|receipt-/);
  for (const sql of [
    "update mcpAccessKey set readGrantLimit=8", "update mcpAccessKey set readGrantLimit=null",
    "update mcpAccessKey set readGrantsUsed=0", "update mcpAccessKey set readGrantsUsed=8",
    "update mcpAccessKey set readGrantsUsed=6",
  ]) expect(() => env.sqlite.exec(sql)).toThrow();
  expect((await browser.post("/mcp-keys/delete", { key: id })).status).toBe(303);
  expect((await w.trade(key)).json.error).toBe("invalid_grant");
  expect(env.sqlite.prepare("select id from mcpAccessKey").all()).toEqual([]);
}, 20_000);

it("reconciles equal allowances without exporting key references on the workspace audit page", async () => {
  const w = await world();
  const { env, acme } = w;
  const first = await limited(w, 3);
  const second = await limited(w, 3);
  for (const subject of [first, second, second, first, second]) expect((await subject.use(0)).status).toBe(200);
  const recorded = env.sqlite.prepare(`select action, target, json_extract(detail,'$.readGrantRef') as ref,
      json_extract(detail,'$.readGrantNumber') as n from auditLog where json_extract(detail,'$.readGrantRef') is not null
      order by seq`).all() as { action: string; target: string; ref: string; n: number | null }[];
  const [a, b] = recorded;
  expect(a!.target).toBe(first.id);
  expect(b!.target).toBe(second.id);
  expect(a!.ref).toMatch(/^[0-9a-f]{32}$/);
  expect(b!.ref).toMatch(/^[0-9a-f]{32}$/);
  expect(a!.ref).not.toBe(b!.ref);
  for (const [i, row] of recorded.entries()) {
    expect(row.action).toBe(i < 2 ? "mcp_key.created" : "token.exchanged");
    if (i >= 2) expect(row.target).toBe("agenda");
  }
  expect(recorded.filter(r => r.ref === a!.ref).map(r => r.n)).toEqual([null, 1, 2]);
  expect(recorded.filter(r => r.ref === b!.ref).map(r => r.n)).toEqual([null, 1, 2, 3]);
  expect(() => env.sqlite.exec("update mcpAccessKey set readGrantRef=lower(hex(randomblob(16)))")).toThrow();
  const { entries } = await env.auth.security.audit.forWorkspace(acme.id);
  const html = await auditPage({ org: { name: "Acme", slug: "acme" }, entries, names: new Map() }).text();
  expect(html).toContain("Lifetime read grant limit 3");
  expect(html).toContain("Read grant 3 of 3");
  for (const hidden of [first.id, second.id, first.key, second.key, a!.ref, b!.ref]) expect(html).not.toContain(hidden);
});

it("rolls back the debit with the audit and never refunds an issued grant", async () => {
  const w = await world();
  const { id, key, use, count } = await limited(w, 1);
  w.env.sqlite.exec(`create trigger failGrant before insert on auditLog when new.action='token.exchanged'
    begin select raise(abort,'synthetic audit failure'); end;`);
  const denied = await use(0);
  expect(denied.status).toBe(503);
  expect(denied.json.error).toBe("temporarily_unavailable");
  expect(JSON.stringify(denied.json)).not.toMatch(/synthetic|amk_|mak_|sqlite/i);
  expect(denied.json.access_token).toBeUndefined();
  expect(count()).toBe(0);
  w.env.sqlite.exec("drop trigger failGrant");
  w.env.sqlite.exec(`create trigger skipGrant before insert on auditLog when new.action='token.exchanged'
    begin select raise(ignore); end;`);
  expect((await use(0)).status).toBe(503);
  expect(count()).toBe(0);
  w.env.sqlite.exec("drop trigger skipGrant");
  expect((await use(0)).status).toBe(200);
  expect(count()).toBe(1);
  expect((await use(0)).json.error).toBe("invalid_grant");
  expect((await w.trade(key)).json.error).toBe("invalid_grant");
  expect((await w.browser.post("/mcp-keys/revoke", { key: id })).status).toBe(303);
  expect(count()).toBe(1);
});

it("keeps the committed debit after an interrupted grant response, without retrying", async () => {
  const w = await world();
  const { use, count, key } = await limited(w, 2);
  const audit = w.env.auth.security.audit;
  const debit = audit.reserveFixedRead.bind(audit);
  const interrupted = vi.spyOn(audit, "reserveFixedRead").mockImplementationOnce(async input => {
    if (await debit(input)) throw Error("simulated lost response");
    return false;
  });
  try {
    const lost = await use(0);
    expect(lost.status).toBe(503);
    expect(lost.json.error).toBe("temporarily_unavailable");
    expect(lost.json.access_token).toBeUndefined();
    expect(JSON.stringify(lost.json)).not.toMatch(/simulated|amk_|mak_|sqlite/i);
    expect(count()).toBe(1);
    expect(interrupted).toHaveBeenCalledTimes(1);
    expect((await use(1)).status).toBe(200);
    expect((await w.trade(key)).json.error).toBe("invalid_grant");
    expect(count()).toBe(2);
  } finally { interrupted.mockRestore(); }
});

it("binds the optional limit to preview and rejects ambiguous counts without creating keys", async () => {
  const w = await world();
  const { browser } = w;
  for (const value of ["-1", "+1", " 1", "0", "01", "1.0", "1e2", "10001", "Infinity", "9".repeat(100)]) {
    expect((await browser.post(route, { ...input, readGrantLimit: value })).status).toBe(400);
  }
  const duplicate = new URLSearchParams({ ...input, readGrantLimit: "2" });
  duplicate.append("readGrantLimit", "3");
  const repeated = await browser.fetch(route, { method: "POST", headers: { origin: ISSUER }, body: duplicate });
  expect(repeated.status).toBe(400);
  const approved = fields(await (await browser.post(route, { ...input, readGrantLimit: "10000" })).text());
  expect(approved.readGrantLimit).toBe("10000");
  const { readGrantLimit: _, ...rest } = approved;
  for (const altered of [rest, { ...rest, readGrantLimit: "1" }, { ...rest, readGrantLimit: "" }]) {
    expect((await browser.post(route, { ...altered, intent: "issue", confirm: "yes" })).status).toBe(409);
  }
  const unlimited = await preview(browser);
  expect((await browser.post(route, { ...unlimited, readGrantLimit: "2" })).status).toBe(409);
  expect(w.logs()).toHaveLength(0);
  expect((await browser.post(route, { ...approved, intent: "issue", confirm: "yes" })).status).toBe(200);
  expect((await browser.post(route, { ...input, readGrantLimit: "" })).status).toBe(200);
});

it("shows product minima and requires a sufficient grant before signing a review", async () => {
  const { browser, logs, trade, directory } = await world(true);
  const menu = await (await browser.fetch(route + "?org=acme")).text();
  expect(menu).toContain("Requires a grant limit and exact arguments");
  expect(menu).toContain("Requires a grant limit</span>");
  const limited = { ...input, readGrantLimit: "2", readList: list.split("notes_")[0]! };
  for (const form of [input, { ...input, readGrantLimit: "2" }, { ...input, readInputs: setupInputs.readInputs },
    { ...input, readList: limited.readList }]) {
    expect((await browser.post(route, form)).status).toBe(400);
  }
  expect(logs()).toHaveLength(0);
  for (const form of [limited, setupInputs]) {
    const review = await browser.post(route, form);
    expect(review.status).toBe(200);
    const saved = fields(await review.text());
    const key = await created(await browser.post(route, { ...saved, intent: "issue", confirm: "yes" }));
    const token = String((await trade(key)).json.access_token);
    const { apps } = (await directory(token)).body as { apps: McpDestinationGrant[] };
    expect(apps.flatMap(app => app.tools?.map(t => t.readTicket))).toEqual(form === limited
      ? ["single-use"] : ["single-use", "fixed-single-use"]);
    const current = await browser.fetch("/mcp-permissions/current?org=acme&target=key:" + saved.id);
    expect(current.status).toBe(200);
    const page = await current.text();
    expect(page).toContain("Requires a grant limit");
    expect(page.includes("Requires a grant limit and exact arguments")).toBe(form !== limited);
    expect(page).not.toContain(marker);
  }
});

async function perToolKey(existing?: ReadWorld, together = false) {
  const w = existing ?? await world(true);
  const { browser, gateway, env, trade, directory } = w;
  const result = await browser.post(route, { ...setupInputs, readGrantLimit: "", oncePerTool: "yes", ...(together && { issueTogether: "yes" }) });
  expect(result.status).toBe(200);
  const html = await result.text();
  expect(html).toContain("One ticket per selected tool");
  const reviewed = fields(html);
  expect(reviewed.oncePerTool).toBe("yes");
  expect(reviewed.issueTogether).toBe(together ? "yes" : undefined);
  expect(html.includes("All tickets must be issued in one request")).toBe(together);
  expect(reviewed.readGrantLimit).toBeUndefined();
  const key = await created(await browser.post(route, { ...reviewed, intent: "issue", confirm: "yes" }));
  const token = String((await trade(key)).json.access_token);
  expect(decodeJwt(token)).toMatchObject({ admetos_key_once: true, admetos_metered_read: true });
  const { nonce } = McpFixedReadInputs.parse(JSON.parse(reviewed.inputReview!));
  const { apps } = (await directory(token)).body as { apps: McpDestinationGrant[] };
  expect(apps.map(a => a.id)).toEqual(["agenda", "notes"]);
  const proofs = [
    (await mcpFixedReadProof(nonce, "agenda", "list_items", selectors.agenda_list_items))!,
    (await mcpFixedReadProof(nonce, "notes", "get_item", selectors.notes_get_item))!,
  ];
  const ask = async (index: number, use = index, listing = false) => {
    const app = apps[index]!;
    const permit = await mcpPermit(app, listing ? undefined : {
      params: { name: app.tools![0]!.name }, receipt: "review-" + index,
    });
    return tokenRequest(env, gateway, new URLSearchParams({
      grant_type: TOKEN_EXCHANGE_GRANT, subject_token: token, subject_token_type: ACCESS_TOKEN_TYPE,
      resource: appAudience(app.id), admetos_mcp: JSON.stringify({ ...permit, ...(!listing && { fixedInput: proofs[use] }) }),
    }));
  };
  const balance = () => env.sqlite.prepare("select readGrantsUsed as n,readGrantMask as mask,readGrantLimit as cap from mcpAccessKey where id=?").get(id);
  const id = reviewed.id!;
  const page = async () => (await browser.fetch("/mcp-permissions?org=acme&target=key:" + id)).text();
  return { ...w, page, balance, proofs, ask, key, token, id };
}

it("binds one ticket to each fixed key tool across repeated exchanges, with current status for its owner", async () => {
  const w = await perToolKey();
  const { env, key, id, token, browser, acme } = w;
  const db = env.auth.security.db;
  const claims = decodeJwt(token);
  const authorize = (patch: Record<string, unknown>) => resolveAuthority(db, { ...claims, ...patch }, accessKeyCheck(db));
  await expect(authorize({})).resolves.toBeDefined();
  for (const patch of [
    { admetos_key_once: false }, { admetos_key_once: undefined }, { admetos_key_once: "true" },
    { admetos_metered_read: undefined }, { admetos_read_inputs: undefined },
  ]) await expect(authorize(patch)).rejects.toThrow();
  expect(w.balance()).toEqual({ n: 0, mask: 0, cap: 2 });
  const before = await w.page();
  expect(before).toContain("1. agenda_list_items</span><span class=\"ui-row-meta\">Unused");
  expect(before).toContain("2. notes_get_item</span><span class=\"ui-row-meta\">Unused");
  const receipt = await (await browser.post("/mcp-permissions/receipt", fields(before))).text();
  expect(JSON.parse(receipt).boundary).toMatchObject({ oncePerTool: true, readGrantLimit: 2 });
  expect((await w.ask(1, 0)).status).toBe(400);
  expect((await w.ask(1, 1, true)).status).toBe(200);
  expect(w.balance()).toEqual({ n: 0, mask: 0, cap: 2 });
  const competing = await Promise.all(Array.from({ length: 7 }, () => w.ask(1)));
  expect(competing.map(r => r.status).sort()).toEqual([200, 400, 400, 400, 400, 400, 400]);
  const product = decodeJwt(String(competing.find(r => r.status === 200)!.json.access_token));
  expect(product).toMatchObject({ admetos_mcp: { singleUse: true, fixedInput: w.proofs[1] } });
  expect(product).not.toHaveProperty("admetos_key_once");
  expect(w.balance()).toEqual({ n: 1, mask: 2, cap: 2 });
  const again = await w.page();
  expect(again).toContain("1. agenda_list_items</span><span class=\"ui-row-meta\">Unused");
  expect(again).toContain("2. notes_get_item</span><span class=\"ui-row-meta\">Issued");
  expect(again).not.toContain(marker);
  expect(again).not.toContain(w.proofs[1]!.nonce);
  expect((await w.trade(key)).status).toBe(200);
  expect((await w.ask(0)).status).toBe(200);
  expect(w.balance()).toEqual({ n: 2, mask: 3, cap: 2 });
  expect((await w.directory(token)).status).toBe(401);
  expect((await w.trade(key)).json.error).toBe("invalid_grant");
  const after = await w.page();
  expect(after).toContain("1. agenda_list_items</span><span class=\"ui-row-meta\">Issued");
  expect(await (await browser.post("/mcp-permissions/receipt", fields(after))).text()).toBe(receipt);
  const download = await exportAccount((await env.auth.$context).adapter, env.auth.security, acme.member.id);
  expect(download?.mcpKeys).toMatchObject([{ id, oncePerTool: true, readGrantsUsed: 2, spentReadTickets: [1, 2] }]);
  const details = env.sqlite.prepare(`select detail from auditLog where json_extract(detail,'$.oncePerTool')=1 order by seq`).all();
  expect(details.map(row => JSON.parse(String((row as Form).detail)))).toMatchObject([
    { fixedRead: true, readGrantLimit: 2 },
    { readGrantNumber: 1, readGrantSlot: 2 },
    { readGrantNumber: 2, readGrantSlot: 1 },
  ]);
  expect(JSON.stringify(details)).not.toMatch(/amk_|sha256:|reviewed-field|receipt-/);
}, 20_000);

it("requires exact arguments and rejects switching between pooled and per-tool review", async () => {
  const { browser, logs } = await world();
  const one = { ...input, oncePerTool: "yes", readInputs: setupInputs.readInputs };
  for (const form of [{ ...one, readGrantLimit: "2" }, { ...one, readInputs: "" }, { ...one, oncePerTool: "true" },
    { ...one, oncePerTool: "" }, { ...one, readInputs: "{}" }]) {
    expect((await browser.post(route, form)).status).toBe(400);
  }
  const doubled = new URLSearchParams(one);
  doubled.append("oncePerTool", "yes");
  expect((await browser.fetch(route, {
    method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" }, body: doubled.toString(),
  })).status).toBe(400);
  for (const form of [setupInputs, one]) {
    const saved = fields(await (await browser.post(route, form)).text());
    if (saved.oncePerTool) { delete saved.oncePerTool; saved.readGrantLimit = "2"; }
    else { delete saved.readGrantLimit; saved.oncePerTool = "yes"; }
    expect((await browser.post(route, { ...saved, intent: "issue", confirm: "yes" })).status).toBe(409);
  }
  expect(logs()).toEqual([]);
});

it.each(["role", "teams", "membership", "verified", "parent", "product", "key"])(
  "stops a per-tool reservation on a late %s change", async change => {
    const w = await perToolKey();
    const { env: { sqlite }, acme } = w;
    const actual = sqlite.prepare.bind(sqlite);
    let seen = 0;
    const spy = vi.spyOn(sqlite, "prepare").mockImplementation(statement => {
      if (statement.includes('insert into "mcpReserveFixedSlot"')) {
        seen++;
        const user = acme.member.id;
        if (change === "role") actual("update member set role='admin' where userId=? and organizationId=?").run(user, acme.id);
        if (change === "teams") {
          const team = "tem_" + "a".repeat(26);
          actual("insert into orgTeam values (?,?,'Current',1,1)").run(team, acme.id);
          actual("insert into orgTeamMember values (?,?,?,1)").run(team, acme.id, user);
        }
        if (change === "membership") actual(`insert into membershipVersion (organizationId,userId,version) values (?,?,1)
          on conflict(organizationId,userId) do update set version=version+1`).run(acme.id, user);
        if (change === "verified") actual("update user set emailVerified=0 where id=?").run(user);
        if (change === "parent") actual(`insert into mcpBoundary (organizationId,selector,kind,revision,boundary,updatedAt,updatedBy)
          values (?,json_array('workspace'),'workspace',1,'{"version":1,"mode":"off"}',1,?)`).run(acme.id, acme.owner.id);
        if (change === "product") actual("update appInstallation set mcpGrant=null where appId='notes' and organizationId=?").run(acme.id);
        if (change === "key") actual("update mcpAccessKey set revokedAt=?").run(Date.now());
      }
      return actual(statement);
    });
    try {
      const result = await w.ask(1);
      expect(seen).toBe(1);
      expect(result.status).toBe(400);
      expect(result.json.access_token).toBeUndefined();
      expect(w.balance()).toEqual({ n: 0, mask: 0, cap: 2 });
    } finally { spy.mockRestore(); }
  });

it("requires individual tickets on existing and new keys while preserving accrued usage", async () => {
  // Both credential formats target the same unrestricted read definitions.
  const w = await world();
  const { acme, browser, directory } = w;
  const pooled = await limited(w, 2);
  expect((await pooled.use(0)).status).toBe(200);
  expect(pooled.count()).toBe(1);
  const rules = await personalRule(acme.owner.browser, 0, { oauthTickets: "off" });
  expect(rules.html).toContain("Unexpired, unrevoked keys · 1");
  expect(rules.html).toContain("0 with one ticket per tool · 1 without");
  expect(rules.html).not.toContain("Consents for public MCP registrations");
  await rules.commit();
  expect((await directory(pooled.token)).body).toMatchObject({ apps: [] });
  expect((await pooled.use(1)).status).toBe(400);
  expect(pooled.count()).toBe(1);
  const query = "?org=acme&target=key:" + pooled.id;
  expect(await (await browser.fetch("/mcp-permissions" + query)).text()).toContain("workspace requires a fixed read key");
  expect(await (await browser.fetch("/mcp-permissions/current" + query)).text()).toContain("This key cannot be converted");
  const menu = await (await browser.fetch(route + "?org=acme")).text();
  expect(menu).toContain("workspace requires one ticket per selected tool");
  expect(menu).toContain('name="oncePerTool" value="yes"');
  expect(menu).not.toContain('name="readGrantLimit"');
  for (const ordinary of [input, setupInputs, { ...setupInputs, readGrantLimit: "2" }]) {
    expect((await browser.post(route, ordinary)).status).toBe(400);
  }
  const specific = await perToolKey(w);
  expect((await specific.ask(0)).status).toBe(200);
  expect((await specific.ask(0)).status).toBe(400);
  expect(specific.balance()).toEqual({ n: 1, mask: 1, cap: 2 });
  const release = await personalRule(acme.owner.browser, 1, { oauthTickets: "off", keys: "on" });
  expect(release.html).toContain("1 with one ticket per tool · 1 without");
  expect(release.html).not.toContain(marker);
  await release.commit();
  expect((await pooled.use(1)).status).toBe(200);
  expect(pooled.count()).toBe(2);
  expect((await specific.ask(0)).status).toBe(400);
  expect((await specific.ask(1)).status).toBe(200);
});

// Capture the three production statements once under a live signed grant.
// Re-run against the same membership, then change selected primary rows
// immediately before execution. Every insertion must keep its own audit.
it("rechecks pooled authority on the primary at each individual or grouped debit", async () => {
  const full = process.env.MCP_POOL_AUTHORITY === "1";
  const w = await world();
  const { env, acme } = w;
  const { id, token, count } = await limited(w, 3);
  const user = acme.member.id, org = acme.id;
  const { audit, db } = env.auth.security;
  const sqlite = env.sqlite;
  const authority = await resolveAuthority(db, decodeJwt(token), accessKeyCheck(db), ["agenda", "notes"]);
  if (!authority.guard || authority.spend || authority.products?.length !== 2) throw Error("Expected a pooled key");
  const now = Math.floor(Date.now() / 1000), expiresAt = now + 25;
  const input = { guard: authority.guard, userId: user, organizationId: org, keyId: id, limit: 3, expiresAt };
  const reads = [
    { app: "agenda", detail: { via: "mcp", purpose: "call" as const, tool: "list_items", scopes: "context:read" } },
    { app: "notes", detail: { via: "mcp", purpose: "call" as const, tool: "get_item", scopes: "drive:app" } },
  ];
  const writes: { query: string; args: unknown[] }[] = [];
  const prepare = sqlite.prepare.bind(sqlite);
  const spy = vi.spyOn(sqlite, "prepare").mockImplementation(query => {
    const stmt = prepare(query);
    if (query.includes('insert into "mcpReserveFixedRead"')) {
      const original = stmt.all.bind(stmt);
      vi.spyOn(stmt, "all").mockImplementation((...values: unknown[]) => {
        writes.push({ query, args: values.flat() });
        return original(...values);
      });
    }
    return stmt;
  });
  sqlite.exec("savepoint capture");
  try {
    expect(await audit.reserveFixedRead({ ...input, ...reads[0]! })).toBe(true);
    for (const requireAllTickets of [undefined, true] as const) {
      sqlite.exec("rollback to capture");
      expect(await audit.reserveFixedReads({ ...input, reads, requireAllTickets })).toBe(2);
    }
  } finally {
    spy.mockRestore();
    sqlite.exec("rollback to capture; release capture");
  }
  expect(writes).toHaveLength(3);
  expect(count()).toBe(0);
  let clock = now;
  sqlite.function("unixepoch", () => BigInt(clock));
  sqlite.exec(`create temp table interrupted(kind text);
    create temp trigger missCharge before update of readGrantsUsed on mcpAccessKey
      when exists(select 1 from interrupted where kind='charge') begin select raise(ignore); end;
    create temp trigger missEvent before insert on auditLog when new.action='token.exchanged'
      and exists(select 1 from interrupted where kind='first' or (kind='second' and new.target='notes'))
      begin select raise(ignore); end;`);
  const team = "tem_" + "c".repeat(26);
  sqlite.prepare("insert into orgTeam values (?,?,'Group',1,1)").run(team, org);
  const change = (query: string, ...args: string[]) => {
    const stmt = sqlite.prepare(query);
    return () => {
      if (Number(stmt.run(...args).changes) !== 1) throw Error("Wrong change at " + query);
    };
  };
  const edits = {
    role: change("update member set role='admin' where userId=? and organizationId=?", user, org),
    teams: change("insert into orgTeamMember values (?,?,?,1)", team, org, user),
    membership: change(`insert into membershipVersion (organizationId,userId,version) values (?,?,1)
      on conflict(organizationId,userId) do update set version=version+1`, org, user),
    verified: change("update user set emailVerified=0 where id=?", user),
    slug: change("update organization set slug='changed' where id=?", org),
    workspace: change(`insert into mcpBoundary (organizationId,selector,kind,revision,boundary,updatedAt,updatedBy)
      values (?,json_array('workspace'),'workspace',1,'{"version":1,"mode":"off"}',1,?)`, org, acme.owner.id),
    person: change(`insert into mcpBoundary (organizationId,selector,kind,userId,revision,boundary,updatedAt,updatedBy)
      values (?,json_array('person',?),'person',?,1,'{"version":1,"mode":"off"}',1,?)`, org, user, user, acme.owner.id),
    revoked: change("update mcpAccessKey set revokedAt=1 where id=?", id),
    agendaReview: change("update appInstallation set mcpGrant=null where organizationId=? and appId='agenda'", org),
    agendaClient: change("update oauthClient set disabled=1 where softwareId='agenda'"),
    notesScopes: change("update appInstallation set scopes='[]' where organizationId=? and appId='notes'", org),
    notesClient: change("update oauthClient set metadata='{}' where softwareId='notes'"),
    charge: change("insert into interrupted values ('charge')"),
    first: change("insert into interrupted values ('first')"),
    second: change("insert into interrupted values ('second')"),
  };
  const state = sqlite.prepare(`select readGrantsUsed as used,
    (select count(*) from auditLog where action='token.exchanged' and outcome='success') as events
    from mcpAccessKey where id=?`);
  const apply = writes.map(({ query, args }) => {
    expect(args.length).toBeLessThanOrEqual(100);
    const stmt = sqlite.prepare(query);
    return () => stmt.all(...args).length;
  });
  const axes = [...Object.keys(edits), "late"];
  const actions = Object.values(edits);
  const rows: string[] = [];
  function visit(i: number, mask: number) {
    if (i < actions.length) {
      visit(i + 1, mask);
      if (full || !mask) {
        sqlite.exec("savepoint variant");
        actions[i]!();
        visit(i + 1, mask | (1 << i));
        sqlite.exec("rollback to variant; release variant");
      }
      return;
    }
    for (const late of [false, true]) {
      if (!full && late && mask) continue;
      const code = mask | (late ? 1 << i : 0);
      clock = late ? expiresAt : expiresAt - 1;
      const failures = axes.filter((_, bit) => code & (1 << bit));
      const row = apply.map((run, index) => {
        const relevant = failures.filter(f => index > 0 || !["notesScopes", "notesClient", "second"].includes(f));
        const refused = relevant.some(f => !["charge", "first", "second"].includes(f));
        const failed = !refused && relevant.length > 0;
        const expected = relevant.length ? 0 : index === 0 ? 1 : 2;
        sqlite.exec("savepoint attempt");
        let n = 0, interrupted = false;
        try { n = run(); } catch { interrupted = true; }
        const actual = state.get(id) as { used: number; events: number };
        if (actual.used !== expected || actual.events !== expected || n !== expected || interrupted !== failed) {
          throw Error("Wrong pooled result at " + [index, code, failures.join("."), n, actual.used, actual.events, interrupted]);
        }
        sqlite.exec("rollback to attempt; release attempt");
        return interrupted ? "x" : String(n);
      });
      rows[code] = row.join("");
    }
  }
  try {
    visit(0, 0);
    expect(rows.filter(Boolean)).toHaveLength(full ? 2 ** axes.length : axes.length + 1);
    expect(count()).toBe(0);
    if (full) console.log("MCP_POOL_AUTHORITY " + JSON.stringify({
      axes, states: rows.length, statements: rows.length * apply.length,
      digest: createHash("sha256").update(rows.join("")).digest("hex"),
    }));
  } finally { sqlite.close(); }
}, 600_000);

it("keeps the required group through key redemption, even when the host asks for an individual ticket", async () => {
  const w = await perToolKey(undefined, true);
  try {
    const { env, token, acme, id } = w;
    expect(decodeJwt(token)).toMatchObject({ admetos_read_inputs: { issueTogether: true } });
    const before = await w.page();
    expect(before).toContain("Accounts refuses a request for only part of the group");
    expect(before).not.toContain(marker);
    for (const i of [0, 1]) {
      expect((await w.ask(i, i, true)).status).toBe(200);
      expect((await w.ask(i)).status).toBe(400);
    }
    expect(w.balance()).toEqual({ n: 0, mask: 0, cap: 2 });
    const state = await exportAccount((await env.auth.$context).adapter, env.auth.security, acme.member.id);
    expect(state?.mcpKeys).toMatchObject([{ id, oncePerTool: true, issueTogether: true, readGrantsUsed: 0 }]);
    const file = await (await w.browser.post("/mcp-permissions/receipt", fields(before))).text();
    expect(JSON.parse(file).boundary).toMatchObject({ oncePerTool: true, fixedReadInputs: { issueTogether: true } });
  } finally { w.env.sqlite.close(); }
});

it("binds the group choice to both the key review and the complete input table", async () => {
  const w = await world(true);
  try {
    const { browser } = w;
    const request = { ...setupInputs, readGrantLimit: "", oncePerTool: "yes", issueTogether: "yes" };
    for (const form of [{ ...request, issueTogether: "true" }, { ...request, oncePerTool: "" },
      { ...setupInputs, issueTogether: "yes" }, { ...request, readGrantLimit: "2" },
      { ...request, readList: list.split("notes_")[0]!, readInputs: JSON.stringify({ agenda_list_items: {} }) }]) {
      expect((await browser.post(route, form)).status).toBe(400);
    }
    const approved = fields(await (await browser.post(route, request)).text());
    expect(approved.issueTogether).toBe("yes");
    const changed = { ...approved, intent: "issue", confirm: "yes" } as Form;
    delete changed.issueTogether;
    expect((await browser.post(route, changed)).status).toBe(409);
    const table = JSON.parse(approved.inputReview!);
    delete table.issueTogether;
    changed.inputReview = canonicalJson(table);
    expect((await browser.post(route, changed)).status).toBe(409);
    expect(w.env.sqlite.prepare("select count(*) from mcpAccessKey").pluck().get()).toBe(0);
  } finally { w.env.sqlite.close(); }
});
