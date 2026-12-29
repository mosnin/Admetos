import { decodeJwt } from "jose";
import { expect, it, vi } from "vitest";
import {
  MCP_ACCESS_KEY_GRANT, MCP_FIXED_INPUT_TOOLS, MCP_READ_GROUP_LIMIT, mcpDigest,
  mcpFixedReadInputs, mcpFixedReadProof, packMcpAgentReads,
} from "@admetos/contracts";
import { accessKeyCheck } from "../src/access-keys.js";
import { gatewayRequest } from "../src/mcp-gateway-binding.js";
import { resolveAuthority } from "../src/mcp.js";
import type { ReadSlotSpend } from "../src/mcp-read-slots.js";
import { ISSUER, manifest, register, tokenRequest } from "./helpers.js";
import { world, read } from "./mcp-agent-fixture.js";
import { freshReads } from "./mcp-consent-fixture.js";

const exhaustive = process.env.MCP_TICKET_GROUP_GRID === "1";
const holders = ["agent", "key", "oauth"] as const;
type Holder = (typeof holders)[number];
const app = "agenda";
const count = MCP_FIXED_INPUT_TOOLS;
const tools = Array.from({ length: count }, (_, i) => "item" + String(i).padStart(2, "0"));
const names = tools.map(tool => app + "_" + tool);
const rows = names.map(name => name + " context:read\n").join("");
const readList = "admetos.read-list/v1 person\n" + rows;
const readInputs = JSON.stringify(Object.fromEntries(names.map((name, index) => [name, { index }])));
const maskOf = (slots: number[]) => slots.reduce((mask, slot) => mask | (1 << slot), 0);

async function authorized(holder: Holder) {
  if (holder === "agent") {
    const w = await world();
    await w.add(app, tools.map(name => ({ name, effect: "read", access: read })));
    const inputs = await mcpFixedReadInputs(readInputs, names, crypto.randomUUID());
    const token = await w.mint({
      admetos_reads: packMcpAgentReads("admetos.read-list/v1 agent\n" + rows),
      admetos_inputs: JSON.stringify(inputs), admetos_once_per_tool: "1",
    });
    expect(token.status).toBe(200);
    return { env: w.env, claims: decodeJwt(String(token.json.access_token)), table: "mcpReserveAgentRead" };
  }
  const w = await freshReads(false, tools);
  const { env } = w;
  if (holder === "oauth") {
    const { preview, finish } = await w.begin();
    const { fields } = await preview({ oncePerTool: "yes", readList, readInputs, stay: "yes" });
    const token = await finish(await w.send(fields));
    return { env, claims: decodeJwt(token.access!), table: "mcpReserveOAuthTicket" };
  }
  const client = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const path = "/mcp-keys/reads";
  const preview = await w.browser.post(path, {
    intent: "preview", name: "Ticket check", org: "acme", minutes: "15", readList, readInputs, oncePerTool: "yes",
  });
  expect(preview.status).toBe(200);
  const hidden = Object.fromEntries([...(await preview.text()).matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)]
    .map(m => [m[1]!, m[2]!.replaceAll("&quot;", '"').replaceAll("&amp;", "&")]));
  const issued = await w.browser.post(path, { ...hidden, intent: "issue", confirm: "yes" });
  const key = /value="(amk_[A-Za-z0-9]+)"/.exec(await issued.text())?.[1];
  expect(key).toBeTruthy();
  const token = await tokenRequest(env, client, new URLSearchParams({ grant_type: MCP_ACCESS_KEY_GRANT, access_key: key! }));
  expect(token.status).toBe(200);
  return { env, claims: decodeJwt(String(token.json.access_token)), table: "mcpReserveFixedSlot" };
}

type Item = { id: string; slot: number; position: number; detail: { tool: string } };

/** Record four disjoint groups from a real approval. Check the generated
 * mask for each group, then vary only that parameter and its input rows. */
async function capture(holder: Holder) {
  const { env, claims, table } = await authorized(holder);
  const db = env.sqlite, sql = env.auth.security.db;
  let spend: ReadSlotSpend | undefined, nonce: string | undefined;
  await gatewayRequest(new Request(ISSUER + "/oauth2/token", { method: "POST" }), ISSUER, async () => {
    const authority = await resolveAuthority(sql, claims, accessKeyCheck(sql), [app]);
    spend = authority.spend;
    nonce = authority.access.fixedInputs!.nonce;
    return new Response(null);
  });
  expect(spend).toBeDefined();
  const cells = await Promise.all(tools.map(async (tool, index) => ({
    app, tool, scopes: "context:read", proof: await mcpFixedReadProof(nonce!, app, tool, { index }),
  })));
  const now = Math.floor(Date.now() / 1000), deadline = now + 30;
  const writes: { query: string; args: unknown[] }[] = [];
  db.exec("savepoint sample");
  const prepare = db.prepare.bind(db);
  const spy = vi.spyOn(db, "prepare").mockImplementation(query => {
    const stmt = prepare(query);
    const all = stmt.all.bind(stmt);
    if (query.includes('insert into "' + table + '"')) vi.spyOn(stmt, "all").mockImplementation((...values: unknown[]) => {
      writes.push({ query, args: values.flat() });
      return all(...values);
    });
    return stmt;
  });
  try {
    for (const invalid of [[cells[0]!, null], [cells[0]!, cells[0]!]]) {
      expect((await spend!(deadline, invalid, true)).size).toBe(0);
    }
    expect(writes).toHaveLength(0);
    for (let j = 0; j < count; j += MCP_READ_GROUP_LIMIT) {
      const selection = cells.slice(j, j + MCP_READ_GROUP_LIMIT);
      expect([...(await spend!(deadline, selection, true))].sort()).toEqual([0, 1, 2]);
    }
  } finally {
    spy.mockRestore();
    db.exec("rollback to sample; release sample");
  }
  expect(writes).toHaveLength(4);
  const { query, args } = writes[0]!;
  expect(new Set(writes.map(w => w.query)).size).toBe(1);
  expect(args.length).toBeLessThanOrEqual(100);
  const source = args.findIndex(a => typeof a === "string" && a.startsWith('[{"id":"aud_'));
  expect(source).toBeGreaterThan(0);
  const groups = writes.map(w => JSON.parse(w.args[source] as string) as Item[]);
  const all = groups.flat();
  expect(all.map(r => r.detail.tool)).toEqual(tools);
  expect(all.map(r => r.slot)).toEqual(tools.map((_, i) => i));
  const masks = groups.map(g => maskOf(g.map(r => r.slot)));
  const index = args.flatMap((_, i) => writes.every((w, j) => w.args[i] === masks[j]) ? [i] : []);
  expect(index).toHaveLength(1);
  db.function("unixepoch", () => BigInt(now));
  const stmt = db.prepare(query);
  const params = (slots: number[]) => args.map((arg, i) => i === source
    ? JSON.stringify(slots.map((slot, position) => ({ ...all[slot]!, position }))) : i === index[0] ? maskOf(slots) : arg);
  const execute = (values: unknown[]) => stmt.all(...values) as Item[];
  const ledger = holder === "agent" ? "select spent from mcpAgentReadUse" : holder === "key"
    ? "select readGrantMask from mcpAccessKey" : "select sum(1 << slot) from mcpOAuthTicketUse";
  const event = holder === "agent" ? "$.agentReadNumber" : "$.readGrantSlot";
  const state = db.prepare(`select coalesce((${ledger}),0) as spent,
    coalesce(sum(1 << (json_extract(detail,'${event}') - 1)),0) as audited, count(*) as entries
    from auditLog where action='token.exchanged' and json_extract(detail,'$.purpose')='call' and outcome='success'`);
  const observe = () => state.get() as { spent: number; audited: number; entries: number };
  return { db, all, execute, params, observe };
}

it.each(holders)("reserves the whole group or preserves the prior %s ledger and audit", async holder => {
  const { db, all, execute, params, observe } = await capture(holder);
  const masks = 1 << count;
  const pop = Array.from({ length: masks }, (_, m) => m.toString(2).replaceAll("0", "").length);
  const groups = pop.flatMap((n, mask) => {
    if (n < 2 || n > MCP_READ_GROUP_LIMIT) return [];
    const slots = all.flatMap(r => mask & (1 << r.slot) ? [r.slot] : []).reverse();
    return [{ mask, args: params(slots) }];
  });
  const digits = new Array<string>(masks);
  let pairs = 0, triples = 0, attempts = 0;
  function walk(slot: number, prior: number) {
    if (slot < count) {
      walk(slot + 1, prior);
      if (!exhaustive && ![0, 5, 11].includes(slot)) return;
      db.exec("savepoint more");
      if (execute(params([slot])).length !== 1) throw Error("Missing prior use");
      walk(slot + 1, prior | (1 << slot));
      db.exec("rollback to more; release more");
      return;
    }
    let row = "";
    for (const { mask, args } of groups) {
      db.exec("savepoint attempt");
      const added = execute(args);
      const current = observe();
      const fresh = (prior & mask) === 0 ? mask : 0;
      const after = prior | fresh;
      if (current.spent !== after || current.audited !== after || current.entries !== pop[after] ||
          added.length !== pop[fresh] || maskOf(added.map(r => r.slot)) !== fresh ||
          added.some(r => all[r.slot]!.id !== r.id)) throw Error("Wrong reservation at " + [prior, mask]);
      row += String(added.length);
      if (added.length === 2) pairs++;
      if (added.length === 3) triples++;
      attempts++;
      db.exec("rollback to attempt; release attempt");
    }
    digits[prior] = row;
  }
  try {
    walk(0, 0);
    expect(observe()).toEqual({ spent: 0, audited: 0, entries: 0 });
    expect(groups).toHaveLength(286);
    expect(attempts).toBe((exhaustive ? masks : 8) * groups.length);
    if (exhaustive) {
      expect([pairs, triples]).toEqual([66 * 2 ** 10, 220 * 2 ** 9]);
      const digest = await mcpDigest(digits.join(""));
      console.log("MCP_TICKET_GROUPS " + JSON.stringify({ holder, masks, groups: groups.length, attempts, pairs, triples, digest }));
    }
  } finally { db.close(); }
}, 1_200_000);
