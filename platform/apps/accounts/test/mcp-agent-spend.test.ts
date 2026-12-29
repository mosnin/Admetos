import { expect, it, vi } from "vitest";
import { decodeJwt } from "jose";
import {
  ACCESS_TOKEN_TYPE, MCP_ACCESS_VERSION, MCP_GROUP_GRANTS_RESOURCE, MCP_GROUP_GRANTS_TYPE,
  TOKEN_EXCHANGE_GRANT, canonicalJson, mcpAgentReadClaims, mcpFixedReadInputs, mcpFixedReadProof,
  mcpListRequest, mcpPermit, packMcpAgentReads,
} from "@admetos/contracts";
import { mintAgentReadToken, type AgentReadOptions } from "@admetos/sdk";
import { decodeMcpGroupGrants } from "@admetos/sdk/mcp-wire";
import type { CatalogEntry } from "../src/mcp-directory.js";
import { auditPage } from "../src/pages.js";
import { runRetention } from "../src/retention.js";
import { ISSUER } from "./helpers.js";
import { agent, world } from "./mcp-agent-fixture.js";

const list = "admetos.read-list/v1 agent\nnotes_detail context:read\nnotes_summary context:read\n";
const args = { query: "private-search" };
const readInputs = JSON.stringify({ notes_detail: args, notes_summary: {} });

async function fixture(ticketed = false) {
  const w = await world(ticketed);
  const { mint, catalog, exchange, env, gateway, acme, privateRequest } = w;
  const db = env.sqlite;
  const nonce = crypto.randomUUID();
  const fixed = await mcpFixedReadInputs(readInputs, ["notes_detail", "notes_summary"], nonce);
  const fields = { admetos_reads: packMcpAgentReads(list), admetos_inputs: JSON.stringify(fixed), admetos_once_per_tool: "1" };
  const issue = async () => {
    const reply = await mint(fields);
    expect(reply.status, String(reply.json.error_description)).toBe(200);
    return reply.json.access_token as string;
  };
  const token = await issue();
  const { apps } = await (await catalog(token)).json() as { apps: CatalogEntry[] };
  const notes = apps[0]!;
  const permit = async (name: string, input: object) => mcpPermit(notes, {
    params: { name, arguments: input }, fixedInput: await mcpFixedReadProof(nonce, "notes", name, input),
  });
  const detail = await permit("detail", args);
  const summary = await permit("summary", {});
  const group = async (subject: string, calls = [detail, summary]) => {
    const body = new URLSearchParams({
      grant_type: TOKEN_EXCHANGE_GRANT, subject_token: subject, subject_token_type: ACCESS_TOKEN_TYPE,
      resource: MCP_GROUP_GRANTS_RESOURCE, requested_token_type: MCP_GROUP_GRANTS_TYPE,
      admetos_mcp: canonicalJson({
        v: 1, accessVersion: MCP_ACCESS_VERSION, nonce: crypto.randomUUID(), org: { id: acme.id, slug: "acme" },
        calls: calls.map(permit => ({ app: "notes", permit })),
      }),
    });
    return privateRequest(new Request(ISSUER + "/oauth2/token", { method: "POST", headers: {
      "content-type": "application/x-www-form-urlencoded", authorization: "Basic " + btoa(gateway.clientId + ":" + gateway.clientSecret),
    }, body }));
  };
  const slots = async (...p: Parameters<typeof group>) => {
    const resp = await group(...p);
    expect(resp.status).toBe(200);
    const wire = (await resp.json() as { access_token: string }).access_token;
    return decodeMcpGroupGrants(wire).entries.map(e => e && decodeJwt(e.access_token));
  };
  const used = () => db.prepare("select * from mcpAgentReadUse order by runRef").all() as {
    runRef: string; spent: number; expiresAt: number;
  }[];
  const events = () => (db.prepare(`select detail from auditLog
    where action='token.exchanged' and json_type(detail,'$.agentReadRef')='text' order by seq`).pluck().all() as string[])
    .map(row => JSON.parse(row));
  return { ...w, token, fields, issue, db, permit, detail, summary, notes, group, slots, events, used,
    use: (proof = detail, run = token) => exchange(run, proof) };
}

it("spends one slot per tool across interleaved groups, ordinary calls and fresh tickets", async () => {
  const { token, issue, used, events, slots, use, summary, detail, notes, permit, db, env, acme } = await fixture();
  const claims = mcpAgentReadClaims(decodeJwt(token))!;
  expect(claims.admetos_agent_reads.oncePerTool).toBe(true);
  expect((await use(await mcpListRequest(notes))).status).toBe(200);
  expect((await use(await permit("detail", {}))).status).toBe(400);
  expect(used()).toEqual([]);
  const attempts = await Promise.all(Array.from({ length: 8 }, () => use()));
  expect(attempts.filter(r => r.status === 200)).toHaveLength(1);
  expect(attempts.filter(r => r.status === 400)).toHaveLength(7);
  const ticket = decodeJwt((await attempts.find(r => r.ok)!.json() as { access_token: string }).access_token);
  expect(ticket).toMatchObject({ admetos_agent_input: "once", admetos_mcp: { singleUse: true, tool: "detail" } });
  expect(used()).toEqual([{ runRef: expect.stringMatching(/^[a-f0-9]{64}$/), expiresAt: claims.exp, spent: 1 }]);
  expect(await slots(token)).toMatchObject([null, {
    admetos_agent_input: "once", admetos_mcp: { singleUse: true, tool: "summary" },
  }]);
  expect(used()[0]!.spent).toBe(3);
  expect(await slots(token, [summary, detail])).toEqual([null, null]);
  expect((await use(summary)).status).toBe(400);
  const another = await issue();
  const [pair, single] = await Promise.all([slots(another), use(summary, another)]);
  expect(pair[0]).toBeTruthy();
  expect(Number(!!pair[1]) + Number(single.ok)).toBe(1);
  expect(used().map(r => r.spent)).toEqual([3, 3]);
  const audit = events();
  const refs = (db.prepare("select json_extract(detail,'$.agentReadRef') from auditLog where action='agent.mcp_reads'")
    .pluck().all() as string[]).sort();
  expect(refs).toEqual(used().map(r => r.runRef));
  expect(audit).toHaveLength(4);
  for (const ref of refs) {
    expect(audit.filter(r => r.agentReadRef === ref).map(r => r.agentReadNumber).sort()).toEqual([1, 2]);
  }
  const { entries } = await env.auth.security.audit.forWorkspace(acme.id);
  const html = await auditPage({ org: { name: "Acme", slug: "acme" }, entries, names: new Map() }).text();
  expect(html).toContain("One ticket per tool");
  for (const n of [1, 2]) expect(html).toContain("One-time ticket for read " + n);
  for (const ref of refs) expect(html).not.toContain(ref);
  const state = JSON.stringify([used(), audit, html]);
  for (const secret of [args.query, claims.jti, claims.admetos_agent_reads.inputs!.nonce,
    ...claims.admetos_agent_reads.inputs!.hashes]) expect(state).not.toContain(secret);
});

it("requires explicit fixed inputs, unambiguous fields and issuer agreement on one use", async () => {
  const { fields, mint, token, env, acme, govern, keys } = await fixture();
  for (const mode of ["", "yes", "0", "true", "01", "1 "]) {
    expect((await mint({ ...fields, admetos_once_per_tool: mode })).status).toBe(400);
  }
  expect((await mint({ admetos_once_per_tool: "1" })).status).toBe(400);
  const jwks = await keys();
  const send = vi.fn<typeof fetch>(async (request, init) => env.app.request(new Request(request, init)));
  const options: AgentReadOptions = { issuer: ISSUER, clientId: govern.clientId, clientSecret: govern.clientSecret!,
    orgId: acme.id, agent, readList: list, fetch: send, jwks, oncePerTool: true };
  await expect(mintAgentReadToken(options)).rejects.toThrow();
  for (const oncePerTool of [false, 1, "1", null]) {
    await expect(mintAgentReadToken({ ...options, oncePerTool, readInputs } as unknown as AgentReadOptions)).rejects.toThrow();
  }
  expect(send).not.toHaveBeenCalled();
  const issued = await mintAgentReadToken({ ...options, readInputs });
  const marked = decodeJwt(issued.access_token);
  expect(marked.admetos_agent_reads).toMatchObject({ oncePerTool: true });
  for (const jti of ["", "X".repeat(33), "Y".repeat(31) + " "]) {
    expect(mcpAgentReadClaims({ ...marked, jti })).toBeUndefined();
  }
  const mutate = (update: (f: URLSearchParams) => void): typeof fetch => async (request, init) => {
    const params = new URLSearchParams(String(init!.body));
    expect(params.get("admetos_once_per_tool")).toBe("1");
    update(params);
    return send(request, { ...init, body: params });
  };
  for (const fetch of [mutate(f => f.delete("admetos_once_per_tool")), mutate(f => f.append("admetos_once_per_tool", "1"))]) {
    await expect(mintAgentReadToken({ ...options, readInputs, fetch })).rejects.toThrow();
  }
  const claims = decodeJwt(token);
  const grant = claims.admetos_agent_reads as Record<string, unknown>;
  for (const edit of [{ oncePerTool: false }, { inputs: undefined }, { oncePerTool: 1 }]) {
    expect(mcpAgentReadClaims({ ...claims, admetos_agent_reads: { ...grant, ...edit } })).toBeUndefined();
  }
});

it("rolls back a suppressed write or second audit and never retries an ambiguous commit", async () => {
  const { db, group, token, use, summary, used, events } = await fixture();
  for (const trigger of [
    "before insert on mcpAgentReadUse",
    "before update on mcpAgentReadUse",
    "before insert on auditLog when new.action='token.exchanged' and json_extract(new.detail,'$.agentReadNumber')=2",
  ]) {
    db.exec("create temp trigger suppress " + trigger + " begin select raise(ignore); end");
    const blocked = await group(token);
    expect(blocked.status).toBe(503);
    expect(await blocked.text()).not.toMatch(/access_token|private-search|mcpAgentReadUse|nonce/);
    db.exec("drop trigger suppress");
    expect(used()).toEqual([]);
    expect(events()).toEqual([]);
  }
  let attempts = 0;
  const prepare = db.prepare.bind(db);
  const spy = vi.spyOn(db, "prepare").mockImplementation(query => {
    const statement = prepare(query);
    if (query.includes('insert into "mcpReserveAgentRead"')) {
      const apply = statement.all.bind(statement);
      vi.spyOn(statement, "all").mockImplementation((...values: unknown[]) => {
        attempts++;
        apply(...values);
        throw Error("Lost local acknowledgement");
      });
    }
    return statement;
  });
  try {
    const response = await use();
    expect(response.status).toBe(503);
    expect(await response.text()).not.toMatch(/access_token|Lost local|private-search|mcpAgentReadUse|nonce/);
  } finally { spy.mockRestore(); }
  expect(attempts).toBe(1);
  expect(used()[0]!.spent).toBe(1);
  expect((await use()).status).toBe(400);
  expect((await use(summary)).status).toBe(200);
  expect(events()).toHaveLength(2);
});

it("keeps live masks monotone and limits both cleanup paths to safe expired rows", async () => {
  const { db, env, slots, use, used, token, issue } = await fixture();
  expect((await slots(token)).every(Boolean)).toBe(true);
  const row = used()[0]!;
  const second = await issue();
  expect((await use(undefined, second)).status).toBe(200);
  expect(used()).toHaveLength(2);
  for (const change of ["spent=1", "spent=3", "spent=15", "spent=4099", "expiresAt=expiresAt-1",
    "runRef=lower(hex(randomblob(32)))"]) {
    expect(() => db.prepare("update mcpAgentReadUse set " + change + " where runRef=?").run(row.runRef)).toThrow();
  }
  expect(() => db.prepare("delete from mcpAgentReadUse where runRef=?").run(row.runRef)).toThrow();
  expect(() => db.prepare("insert or replace into mcpAgentReadUse values (?,?,1)").run(row.runRef, row.expiresAt)).toThrow();
  const ctx = await env.auth.$context;
  const last = Math.max(...used().map(r => r.expiresAt));
  const cleanup = async (now: number) => (await runRetention(ctx.adapter, env.auth.security, { batch: 1 }, now * 1000)).mcpAgentRuns;
  expect(await cleanup(last + 1000)).toBe(0);
  let clock = Math.min(...used().map(r => r.expiresAt)) + 59;
  db.function("unixepoch", () => BigInt(clock));
  expect(await cleanup(last + 60)).toBe(0);
  clock = last + 60;
  expect(await cleanup(last + 60)).toBe(1);
  expect(used()).toHaveLength(1);
  const fresh = "a".repeat(64);
  db.prepare("insert into mcpAgentReadUse values (?,?,1)").run(fresh, clock + 40);
  expect(used()).toEqual([{ runRef: fresh, expiresAt: clock + 40, spent: 1 }]);
});

it("requires a ticket per name for protected products even without a workspace or agent requirement", async () => {
  const { fields, mint, used, notes, slots, token, use } = await fixture(true);
  expect((await mint()).status).toBe(400);
  expect((await mint({ admetos_reads: fields.admetos_reads, admetos_inputs: fields.admetos_inputs })).status).toBe(400);
  expect(notes.tools.map(t => t.readTicket).sort()).toEqual(["fixed-single-use", "single-use"]);
  expect(used()).toEqual([]);
  const result = await slots(token);
  expect(result).toMatchObject(["detail", "summary"].map(tool => ({
    admetos_agent_input: "once", admetos_mcp: { singleUse: true, tool, fixedInput: { app: "notes" } },
  })));
  expect(used()[0]?.spent).toBe(3);
  expect((await use()).status).toBe(400);
});
