import { expect, it } from "vitest";
import {
  MCP_FIXED_INPUT_BYTES, MCP_FIXED_INPUT_TOOLS, McpBoundary, McpExchangePermit, McpFixedReadInputs,
  McpFixedReadProof, McpPermit, compareMcpBoundaries, mcpAccess, mcpDigest, mcpFixedReadInputs, mcpFixedReadProof, mcpReadInputNames, parseMcpReadInputs,
} from "../src/index.js";

const nonce = "ee7d01cf-7ca6-436a-8cad-8377348169f6";
const name = "notes_get.item";
const names = [name];
const one = (args: unknown) => JSON.stringify({ [name]: args });
const first = { test: "café 旅行", str: 'a "hi" \\ b  c', k: false, arr: [{ a: true }, null, -12, 0] };
const second = { arr: [{ a: true }, null, -12, 0], test: first.test, str: first.str, k: false };
const result = (args: unknown) => parseMcpReadInputs(one(args), names);
const ref = "sha256:" + "a".repeat(64);

it("binds every field and array position, and separates tools, products and keys", async () => {
  const proof = (await mcpFixedReadProof(nonce, "notes", "get.item", first))!;
  expect(proof.digest).toBe(await mcpDigest(["admetos.fixed-read-input/v1", nonce, "notes", "get.item", second]));
  expect(result(first)).toEqual(result(second));
  for (const args of [{ ...first, str: first.str.trimEnd() + " " }, { ...first, more: null },
    { ...first, k: 0 }, { ...first, arr: [...first.arr].reverse() }, {}]) {
    expect((await mcpFixedReadProof(nonce, "notes", "get.item", args))!.digest).not.toBe(proof.digest);
  }
  const table = await mcpFixedReadInputs(JSON.stringify({ [name]: first, agenda_get: first }, null, 2), [name, "agenda_get"], nonce);
  expect(table).toEqual({ v: 1, nonce, hashes: [(await mcpFixedReadProof(nonce, "agenda", "get", first))!.digest, proof.digest] });
  for (const [n, app, t] of [[nonce, "other", "get.item"], [nonce, "notes", "get"], [nonce.replace("ee", "aa"), "notes", "get.item"]] as const) {
    expect((await mcpFixedReadProof(n, app, t, first))!.digest).not.toBe(proof.digest);
  }
  expect(JSON.stringify(table)).not.toContain(first.test);
});

it("requires one complete literal for every canonical tool with bounded UTF-8, nesting and shape", async () => {
  const tools = Array.from({ length: MCP_FIXED_INPUT_TOOLS + 1 }, (_, i) => "app_item" + i);
  for (let i = 0; i <= tools.length; i++) {
    const selected = tools.slice(0, i);
    const text = JSON.stringify(Object.fromEntries(selected.map(n => [n, {}])));
    expect(!!await mcpFixedReadInputs(text, selected, nonce)).toBe(i > 0 && i < tools.length);
    const together = await mcpFixedReadInputs(text, selected, nonce, true);
    expect(!!together).toBe(i === 2 || i === 3);
    if (together) {
      // The issuer checks the group. Each product sees the same per-call proof.
      const independent = await mcpFixedReadInputs(text, selected, nonce);
      expect(together).toEqual({ ...independent, issueTogether: true });
      for (const issueTogether of [false, 1, null, "yes"]) {
        expect(McpFixedReadInputs.safeParse({ ...independent, issueTogether }).success).toBe(false);
      }
    }
  }
  const near = one({ key: "é" });
  const padded = near.padEnd(MCP_FIXED_INPUT_BYTES - 1);
  expect(parseMcpReadInputs(padded, names)).toEqual({ [name]: { key: "é" } });
  expect(parseMcpReadInputs(padded + " ", names)).toBeUndefined();
  for (const [data, selected] of [
    ["{}", names], [one({}), ["notes_other"]], [one({}), [name, "notes_other"]], [one({}), [name, name]],
    ['{"admetos_read":{}}', ["admetos_read"]], ['{"notes":{}}', ["notes"]],
    ['{"notes_get.item":{},"notes_get.item":{}}', names], ['{"notes_get.item":{},"x":{}}', names],
  ] as const) expect(parseMcpReadInputs(data, selected)).toBeUndefined();
  for (const v of ["null", "true", "[]", "1", "1e3", '{"k":0,"k":0}', '{"n":-0}', '{"n":1e2}',
    '{"n":1.0}', '{"n":3.0000000000000001}', '{"n":9007199254740993}', '{"n":"\\u00e9"}',
    '{"__proto__":{}}', '{"x":"\\/"}', '{"x":[[[[[0]]]]]}']) {
    expect(parseMcpReadInputs('{"notes_get.item":' + v + "}", names)).toBeUndefined();
  }
  const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => ["k" + i, i]));
  const row = Array(32).fill(null);
  for (const literal of [null, "", [], { n: 0.1 }, { n: Number.MAX_SAFE_INTEGER + 1 },
    ...["constructor", "prototype", "_meta", "cookie", "api_key", "bearer", "Access.Token", "private-key",
      "idempotencyKey", "Authorization", "k".repeat(65)].map(k => ({ nested: [{ [k]: 1 }] })),
    ...["amk_fake", " Bearer x", "GitHub_PAT_key", "\n", "\u202e", "\u2029", "e\u0301", "\ud800", "😀".repeat(257)].map(x => ({ x })),
    many(33), { a: Array(33).fill("x") }, { a: row, b: row, c: row, d: row }]) {
    expect(result(literal)).toBeUndefined();
    expect(await mcpFixedReadProof(nonce, "notes", "get.item", literal)).toBeUndefined();
  }
  for (const valid of [{}, { x: "😀".repeat(256) }, many(32), { array: row }, { nested: [[[[0]]]] }]) {
    expect(result(valid)).toEqual({ [name]: valid });
  }
});

it("reports removing a required companion as a possible expansion even for a smaller list", async () => {
  const names = ["notes_a", "notes_b", "notes_c"];
  const approved = async (count: number, together?: true) => {
    const rows = names.slice(0, count);
    const text = JSON.stringify(Object.fromEntries(rows.map(n => [n, {}])));
    const fixedReadInputs = await mcpFixedReadInputs(text, rows, nonce, together);
    return {
      version: 1, mode: "custom", graph: false, expiresAt: 2000000000,
      apps: [{ app: "notes", tools: rows.map(n => n.slice(6)), binding: ref, scopes: ["context:read"] }],
      fixedReadListDigest: ref, fixedReadInputs, oncePerTool: true, readGrantLimit: count,
    };
  };
  const raw = await approved(3, true);
  const grouped = McpBoundary.parse(raw);
  const compare = (other: unknown) => compareMcpBoundaries("key", grouped, McpBoundary.parse(other));
  expect(compare(grouped).relation).toBe("equivalent");
  expect(compare({ mode: "off", version: 1 }).mayExpand).toEqual([]);
  expect(compare(await approved(3))).toEqual({ relation: "broader", mayExpand: ["readGrants"], mayReduce: [] });
  for (const candidate of [await approved(2, true), await approved(2), await approved(1)]) {
    expect(compare(candidate)).toMatchObject({ relation: "mixed", mayExpand: ["readGrants"] });
  }
  for (const patch of [{ oncePerTool: undefined }, { readGrantLimit: 2 }, { readGrantLimit: undefined }]) {
    expect(McpBoundary.safeParse({ ...raw, ...patch }).success).toBe(false);
  }
});

it("requires a key-specific boundary, full table, canonical nonce and the correct lexical slot", async () => {
  const all = [name, "agenda_get"];
  const fixedReadInputs = (await mcpFixedReadInputs(JSON.stringify({ [name]: {}, agenda_get: {} }), all, nonce))!;
  const apps = [{ app: "notes", tools: ["get.item"] }, { app: "agenda", tools: ["get"] }]
    .map(app => ({ ...app, binding: ref, scopes: ["context:read"] }));
  expect(mcpReadInputNames(apps)).toEqual([...all].reverse());
  const saved = { version: 1, mode: "custom", graph: false, expiresAt: Math.floor(Date.now()/1000) + 60,
    apps, fixedReadListDigest: ref, fixedReadInputs };
  const key = McpBoundary.parse(saved);
  const compare = (change: object) => compareMcpBoundaries("key", key, McpBoundary.parse({ ...saved, ...change }));
  expect(compare({})).toMatchObject({ relation: "equivalent" });
  expect(compare({ fixedReadInputs: undefined })).toEqual({ relation: "broader", mayExpand: ["readInputs"], mayReduce: [] });
  expect(compare({ fixedReadInputs: { ...fixedReadInputs, nonce: crypto.randomUUID() } })).toMatchObject({ relation: "mixed" });
  expect(compare({ fixedReadInputs: { ...fixedReadInputs, hashes: [...fixedReadInputs.hashes].reverse() } })).toMatchObject({ relation: "mixed" });
  expect(compare({ apps: apps.slice(0, 1), fixedReadInputs: { ...fixedReadInputs, hashes: fixedReadInputs.hashes.slice(1) } }))
    .toMatchObject({ relation: "narrower", mayExpand: [] });
  for (const invalid of [{ expiresAt: undefined }, { graph: true }, { fixedReadListDigest: undefined },
    { apps: apps.slice(1) }, { requireSelection: true }, { mode: "off" }]) {
    expect(McpBoundary.safeParse({ ...saved, ...invalid }).success).toBe(false);
  }
  const via = { kind: "key", requiresSelection: true } as const;
  const allowed = mcpAccess([], key, via);
  expect(allowed.candidates).toEqual(["agenda", "notes"]);
  for (const blocked of [mcpAccess([key]), mcpAccess([], key), mcpAccess([], key, { kind: "key" }),
    mcpAccess([], key, { kind: "oauth" }), mcpAccess([key], key, via)]) expect(blocked.candidates).toEqual([]);
  const proof = (await mcpFixedReadProof(nonce, "notes", "get.item", {}))!;
  expect(allowed.matchesInput("notes", "get.item", proof)).toBe(true);
  expect(mcpAccess([]).matchesInput("notes", "get.item", proof)).toBe(false);
  for (const bad of [undefined, { ...proof, app: "agenda" }, { ...proof, digest: fixedReadInputs.hashes[0]! }]) {
    expect(allowed.matchesInput("notes", "get.item", bad)).toBe(false);
  }
  expect(allowed.matchesInput("notes", "other", proof)).toBe(false);
  const permit = { v: 1, purpose: "call", destination: ref, authority: ref, request: ref, tool: "get.item", effect: "read", fixedInput: proof };
  for (const schema of [McpPermit, McpExchangePermit]) {
    expect(schema.safeParse(permit).success).toBe(true);
    for (const change of [{ effect: "write" }, { purpose: "list" }, { fixedInput: { ...proof, extra: true } }]) {
      expect(schema.safeParse({ ...permit, ...change }).success).toBe(false);
    }
  }
  expect(McpFixedReadInputs.safeParse({ ...fixedReadInputs, hashes: [ref, ref] }).success).toBe(false);
  for (const bad of [nonce.toUpperCase(), nonce.replace("-4", "-1"), "x"]) {
    expect(McpFixedReadInputs.safeParse({ ...fixedReadInputs, nonce: bad }).success).toBe(false);
    expect(McpFixedReadProof.safeParse({ ...proof, nonce: bad }).success).toBe(false);
  }
});
