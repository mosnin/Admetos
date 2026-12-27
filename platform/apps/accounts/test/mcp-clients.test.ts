import { expect, it } from "vitest";
import { MCP_AUDIENCE } from "@admetos/contracts";
import { clientEditor, commitClientChange, proposeClientChange, type ClientEditor } from "../src/mcp-clients.js";
import { registration, type ClientRecord } from "../src/mcp-registration.js";
import { saveBoundary } from "../src/mcp-boundaries.js";
import { setup, org } from "./helpers.js";

it("reviews every distinct registration and keeps other workspaces and unrelated clients out", async () => {
  const { auth, sqlite } = await setupWorld();
  const { owner, id, member } = auth.workspace;
  const now = Date.now();
  const client = sqlite.prepare(`insert into oauthClient
    (id,clientId,name,redirectUris,tokenEndpointAuthMethod) values (?,?,?,?,'none')`);
  const consent = sqlite.prepare(`insert into oauthConsent (id,clientId,userId,referenceId,scopes,createdAt,updatedAt)
    values (?,?,?,?,'["context:read"]',?,?)`);
  const resource = sqlite.prepare(`insert into oauthClientResource (id,clientId,resourceId) values (?,?,?)`);
  sqlite.transaction(() => {
    for (let i = 0; i < 280; i++) {
      const code = "client-" + i.toString().padStart(3, "0");
      client.run("r" + i, code, "Reviewer " + i, JSON.stringify(["https://review.example/cb?code=" + i]));
      if (i !== 277) resource.run("r" + i, code, MCP_AUDIENCE);
      if (i === 279) continue;
      for (const who of [owner, member]) {
        consent.run("grant" + i + who.id, code, who.id, i === 278 ? "other" : id, now, now);
      }
    }
  })();
  const { db, adapter } = auth;
  const open = async (list = "connected", after?: string) => (await clientEditor(adapter, db, owner.id, "acme", list, after))!;
  expect(await clientEditor(adapter, db, member.id, "acme")).toBeUndefined();
  expect(await clientEditor(adapter, db, owner.id, "other")).toBeUndefined();
  expect(await clientEditor(adapter, db, owner.id, "acme", "unknown")).toBeUndefined();
  expect(await clientEditor(adapter, db, owner.id, "acme", "connected", "invalid:id")).toBeUndefined();
  const traverse = async (list: string) => {
    const cards: ClientEditor["cards"] = [];
    let after: string | undefined;
    do {
      const page = await open(list, after);
      expect(page.cards.length).toBeLessThanOrEqual(12);
      cards.push(...page.cards);
      expect(cards.length).toBeLessThanOrEqual(277);
      after = page.next;
    } while (after);
    return cards;
  };
  const all = await traverse("connected");
  expect(all.map(c => c.id)).toEqual(Array.from({ length: 277 }, (_, i) => "r" + i));
  expect(all.every(c => c.current && !c.approved)).toBe(true);
  expect(JSON.stringify(all)).not.toContain("code=");
  expect((await open("connected", "r278")).cards).toEqual([]);
  const toggle = new URLSearchParams({ action: "settings", oauth: "all", keys: "on", specialists: "on", agents: "on", dpop: "on" });
  const editor = await open();
  const review = await proposeClientChange(editor, toggle);
  expect(review?.impact).toEqual({ total: 256, bearer: 256, more: true });
  expect(review?.rules.requireDpop).toBe(true);
  for (const value of ["", "true", "1", "deny"]) {
    const invalid = new URLSearchParams(toggle);
    invalid.set("dpop", value);
    expect(await proposeClientChange(editor, invalid)).toBeUndefined();
  }
  toggle.append("dpop", "on");
  expect(await proposeClientChange(editor, toggle)).toBeUndefined();
  toggle.set("dpop", "on");
  sqlite.exec("update oauthClient set dpopBoundAccessTokens=1 where id='r42'");
  const changed = await proposeClientChange(await open(), toggle);
  expect(changed?.impact).toEqual({ total: 256, bearer: 255, more: true });
  expect(changed?.confirmation).not.toBe(review?.confirmation);
  sqlite.exec("update oauthClient set dpopBoundAccessTokens=0 where id='r42'");
  const approved = all.slice(0, 256).map(c => c.current!.pin);
  const rule = { version: 1 as const, mode: "inherit" as const,
    clients: { approved, oauth: "approved" as const, keys: true, specialists: false, agents: true } };
  expect(await saveBoundary(db, id, member.id, { kind: "workspace" }, 0, rule)).toBe(false);
  expect(await saveBoundary(db, id, member.id, { kind: "person", userId: member.id }, 0, rule)).toBe(false);
  expect(await saveBoundary(db, id, owner.id, { kind: "workspace" }, 0, rule)).toBe(true);
  expect((await traverse("approved")).map(c => c.approved!.id)).toEqual(approved.map(p => p.id).sort());
  const first = await open();
  const last = await open("connected", "r255");
  const add = (page: ClientEditor) => new URLSearchParams({ action: "approve", ...page.cards[0]!.current!.pin });
  expect(await proposeClientChange(first, add(last))).toBeUndefined();
  expect(await proposeClientChange(last, add(last))).toBeUndefined();
  const remove = await proposeClientChange(first, new URLSearchParams({ action: "remove", ...approved[0]! }));
  expect(remove!.rules.approved).toHaveLength(255);
  // A failure in the client audit trigger must roll back the entire edit.
  sqlite.exec(`create trigger fail_client_audit before insert on auditLog when new.action = 'mcp_clients.changed'
    begin select raise(abort, 'client audit paused'); end;`);
  await expect(commitClientChange(db, first, remove!)).rejects.toThrow();
  expect((await open()).rules.approved).toHaveLength(256);
  sqlite.exec("drop trigger fail_client_audit");
  expect(await commitClientChange(db, first, remove!)).toBe("saved");
  expect(await commitClientChange(db, first, remove!)).toBe("conflict");
  const pending = await open("connected", "r255");
  const values = add(pending);
  expect(await proposeClientChange(pending, values)).toBeDefined();
  sqlite.prepare("update oauthClient set disabled = 1 where id = ?").run(pending.cards[0]!.id);
  expect(await proposeClientChange(await open("connected", "r255"), values)).toBeUndefined();
  const another = await open("connected", "r256");
  const next = await proposeClientChange(another, add(another));
  sqlite.prepare("update member set role='member' where organizationId=? and userId=?").run(id, owner.id);
  expect(await commitClientChange(db, another, next!)).toBe("conflict");
  expect(await open()).toBeUndefined();
}, 30_000);

async function setupWorld() {
  const env = await setup();
  const workspace = await org(env, "acme");
  const adapter = (await env.auth.$context).adapter;
  return { auth: { workspace, adapter, db: env.auth.security.db }, sqlite: env.sqlite };
}

it("restricts review to public registrations and binds all exact callbacks without displaying paths or queries", async () => {
  const values = ["https://service.example/cb?request=private", "app.example:/finish", "http://[::1]:3001/callback"];
  const row: ClientRecord = {
    clientId: "https://service.example/cimd", registrationId: "r1", discovery: "cimd", revision: 0,
    publicClient: 1, redirects: JSON.stringify(values),
  };
  const valid = await registration(row);
  expect(valid?.native).toBe(true);
  expect(valid?.origins).toEqual(["https://service.example", "app.example:", "http://[::1]:3001"]);
  expect(JSON.stringify(valid)).not.toContain("private");
  for (const redirects of [null, "not-json", "[]", "[1]", JSON.stringify(Array(11).fill(values[0])),
    ...["https://user@a.example/cb", "http://plain.example/", "https://service.example/path#part",
      "file:///test", "data:,abc", "with spaces"].map(v => JSON.stringify([v]))]) {
    expect(await registration({ ...row, redirects })).toBeUndefined();
  }
  for (const extra of [{ registrationId: null }, { revision: -1 }, { publicClient: 0 }]) {
    expect(await registration({ ...row, ...extra })).toBeUndefined();
  }
  expect((await registration({ ...row, dpop: 0 }))?.pin).toEqual(valid?.pin);
  expect((await registration({ ...row, dpop: 1 }))?.dpop).toBe(true);
  for (const extra of [{ dpop: 1 }, { registrationId: "r2" }, { revision: 1 }, { discovery: null }, { clientId: "new" },
    { redirects: JSON.stringify([values[0]]) }, { redirects: row.redirects!.replace("private", "other") }]) {
    const current = await registration({ ...row, ...extra });
    expect(current).toBeDefined();
    expect(current!.pin.binding).not.toBe(valid!.pin.binding);
  }
});
