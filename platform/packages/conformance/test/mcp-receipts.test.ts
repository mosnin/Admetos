import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import { link, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson, MCP_SELECTION_FORMAT } from "@admetos/contracts";
import { verifyMcpOAuthTicketReceipt, compareMcpReceipts, verifyMcpAgentReceipts, verifyMcpReceipt, MCP_RECEIPT_BYTES, type McpReceiptExpectation } from "../src/mcp-receipts.js";
import { runCli } from "../src/run.js";

const privateId = "personal-identifier";
const pin = "sha256:" + "a".repeat(64);
const app = { app: "private-app", binding: pin, tools: ["hidden_tool"], scopes: ["drive:read"] };
const boundary = { version: 1, mode: "custom", graph: false, apps: [app] };
function receipt(revision: number, extra: Record<string, unknown> = {}) {
  return { format: MCP_SELECTION_FORMAT, organizationId: "private-workspace", target: ["person", privateId],
    revision, updatedAt: 1800000000000, nonce: crypto.randomUUID(), boundary, ...extra };
}
function pack(text: string | Uint8Array) {
  const bytes = typeof text === "string" ? new TextEncoder().encode(text) : text;
  return { bytes, expected: "sha256:" + createHash("sha256").update(bytes).digest("hex") };
}
const file = (input: unknown) => pack(canonicalJson(input));
const first = receipt(1);
const before = file(first);
const next = receipt(2, { boundary: { ...boundary, apps: [{ ...app, binding: "sha256:" + "b".repeat(64) }] } });
const after = file(next);

it("checks both audit markers, compares a shifted pin and returns aggregates alone", async () => {
  const result = await compareMcpReceipts(before, after);
  expect(result).toMatchObject({
    ok: true, relation: "mixed", kind: "person", skippedRevisions: 0, mayExpand: ["bindings"], mayReduce: ["bindings"],
    before: { selectedApps: 1, selectedTools: 1, selectedScopes: 1, savedReviews: 0, revision: 1 },
    after: { selectedTools: 1, revision: 2 },
  });
  for (const secret of [privateId, first.organizationId, app.app, pin, first.nonce, "hidden_tool", "drive:read", before.expected, after.expected]) {
    expect(JSON.stringify(result)).not.toContain(secret);
  }
  expect(await compareMcpReceipts({ ...before, expected: after.expected }, after)).toEqual({ ok: false, problem: "invalid_earlier" });
  expect(await compareMcpReceipts(before, { ...after, expected: before.expected })).toEqual({ ok: false, problem: "invalid_later" });
});

it("reports the approved grant ceiling and rejects edits to a capped key", async () => {
  const target = ["key", privateId, "private-key"];
  const ceiling = { ...boundary, readGrantLimit: 20 };
  const one = file(receipt(1, { target, boundary: ceiling }));
  const two = file(receipt(2, { target, boundary: { ...ceiling, readGrantLimit: 2 } }));
  const result = await verifyMcpReceipt(one);
  expect(result).toMatchObject({ ok: true, readGrantLimit: 20, checked: "audit" });
  expect(JSON.stringify(result)).not.toContain("private-key");
  expect(await verifyMcpReceipt(two)).toEqual({ ok: false, problem: "invalid_receipt" });
  expect(await compareMcpReceipts(one, file(receipt(2, { target }))))
    .toEqual({ ok: false, problem: "immutable_key" });
  expect(await compareMcpReceipts(file(receipt(1, { boundary: ceiling })), two))
    .toEqual({ ok: false, problem: "invalid_earlier" });
});

it("compares only the same workspace and exact tuple in strictly increasing revision order", async () => {
  const target = ["client", privateId, "https://client.example.org/id?v=1"];
  for (const change of [{ organizationId: "another-org" }, { target }, { target: ["agent", privateId] },
    { target: ["person", privateId + "x"] }]) {
    expect(await compareMcpReceipts(before, file(receipt(2, change)))).toEqual({ ok: false, problem: "different_target" });
  }
  const client = file(receipt(1, { target }));
  expect(await compareMcpReceipts(client, file(receipt(2, { target: [...target.slice(0, 2), target[2] + "x"] }))))
    .toMatchObject({ ok: false, problem: "different_target" });
  expect(await compareMcpReceipts(client, file(receipt(100, { target })))).toMatchObject({
    ok: true, kind: "client", relation: "equivalent", skippedRevisions: 98,
  });
  for (const invalid of [before, file(receipt(1)), file({ ...first, revision: 2 })]) {
    expect(await compareMcpReceipts(before, invalid)).toEqual({ ok: false, problem: "revision_order" });
  }
  expect(await compareMcpReceipts(after, before)).toEqual({ ok: false, problem: "revision_order" });
});

it("rejects noncanonical or invalid rules even with matching byte hashes", async () => {
  const text = canonicalJson(next);
  const large = { ...boundary, apps: Array.from({ length: 256 }, (_, i) =>
    ({ ...app, app: "app" + i, tools: Array.from({ length: 30 }, (_, j) => "private_" + j) })) };
  for (const invalid of [
    pack(text + "\n"), pack("\ufeff" + text), pack(text.replace('"revision":2', '"revision":1,"revision":2')),
    pack(Uint8Array.of(0xff, 0xfe)), pack(new Uint8Array(MCP_RECEIPT_BYTES + 1)), pack("{}".repeat(2)),
    file({ ...next, extra: true }), file({ ...next, target: ["workspace", privateId] }),
    file({ ...next, nonce: "no" }), file({ ...next, revision: Number.MAX_SAFE_INTEGER + 1 }),
    file({ ...next, target: ["key", privateId, "token"], boundary: { ...boundary, requireSelection: true } }),
    file({ ...next, target: ["team", "team1"], boundary: large }),
    file({ ...next, boundary: { ...boundary, clients: { approved: [], agents: true, specialists: true, keys: true, oauth: "all" } } }),
  ]) {
    expect(await compareMcpReceipts(before, invalid)).toEqual({ ok: false, problem: "invalid_later" });
    expect(await verifyMcpReceipt(invalid)).toEqual({ ok: false, problem: "invalid_receipt" });
  }
  // The workspace and personal rule size limit is higher than a team's.
  expect(await compareMcpReceipts(before, file({ ...next, boundary: large }))).toMatchObject({
    ok: true, after: { selectedApps: 256, selectedTools: 7680 },
  });
});

it("runs without network, rejects gaps under the optional no-expansion gate and keeps failure output private", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-receipts-"));
  try {
    const old = join(dir, privateId);
    const current = join(dir, "new");
    await writeFile(old, before.bytes);
    const run = async (candidate: typeof after, gate = true, path = current) => {
      await writeFile(current, candidate.bytes);
      const out: string[] = [];
      const args = ["--compare-mcp-receipts", old, "--from", before.expected, "--later", path, "--to", candidate.expected];
      if (gate) args.push("--no-expansion");
      const exit = await runCli(args, { out: s => out.push(s), err: s => out.push(s), fetch: () => { throw Error(); } });
      const text = out.join("\n");
      expect(text).not.toContain(privateId);
      expect(text).not.toContain(dir);
      return { exit, text };
    };
    expect(await run(after, false)).toMatchObject({ exit: 0 });
    const widened = await run(after);
    expect(widened.exit).toBe(1);
    expect(JSON.parse(widened.text)).toMatchObject({ ok: false, verified: true, relation: "mixed", noExpansionRequired: true });
    expect(await run(file(receipt(2)))).toMatchObject({ exit: 0 });
    expect(await run(file(receipt(2, { boundary: { version: 1, mode: "off" } })))).toMatchObject({ exit: 0 });
    expect(await run(file(receipt(2, { boundary: { ...boundary, safety: "paused" } })))).toMatchObject({ exit: 0 });
    const paused = file(receipt(2, { boundary: { ...boundary, safety: "paused", graph: true } }));
    const hidden = await run(paused);
    expect(hidden.exit).toBe(1);
    expect(JSON.parse(hidden.text)).toMatchObject({
      verified: true, ok: false, relation: "narrower", mayExpand: [],
      underlying: { identical: false, mayExpand: ["graph"], relaxesSafety: false },
    });
    expect((await run(paused, false)).exit).toBe(0);
    expect(await run(file(receipt(4)))).toMatchObject({ exit: 1, text: expect.stringContaining('"skippedRevisions": 2') });
    expect(await run(pack("[]"), false)).toMatchObject({ exit: 1 });
    expect(await run(after, false, dir)).toMatchObject({ exit: 2 });
    expect(await run(after, false, "https://fixture.invalid/never")).toMatchObject({ exit: 2 });
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});
it("flags graph swaps without revealing the saved operations or any identifiers", async () => {
  const grant = (revision: number, tool: string) => file(receipt(revision, {
    boundary: { ...boundary, graph: true, graphTools: [tool] },
  }));
  const first = grant(1, "admetos_object");
  const result = await compareMcpReceipts(first, grant(2, "admetos_brief"));
  expect(result).toMatchObject({
    ok: true, relation: "mixed", mayExpand: ["graph"], mayReduce: ["graph"],
    before: { graphReads: 1 }, after: { graphReads: 1 },
  });
  expect(JSON.stringify(result)).not.toMatch(/admetos_object|admetos_brief|personal-identifier/);
  expect(await compareMcpReceipts(first, grant(2, "admetos_call"))).toEqual({ ok: false, problem: "invalid_later" });
});

const saved = {
  ...boundary, readGrantLimit: 3,
  apps: [
    { ...app, tools: ["hidden_tool", "another"], scopes: ["drive:read", "context:read"] },
    { ...app, app: "agenda", tools: ["today"] },
  ],
};
const keyReceipt = (rule: unknown = saved) => file(receipt(1, { target: ["key", privateId, "private-key"], boundary: rule }));
const intended = [
  "admetos.read-list/v1 person", "agenda_today drive:read", "private-app_another context:read", "private-app_hidden_tool drive:read",
].join("\n");
const request: McpReceiptExpectation = { target: "key", readList: intended, readGrantLimit: 3, allowGrouped: true };

// Independent encoding of the domain-separated issuer fingerprint.
function listDigest(list = intended) {
  const fields = ["admetos.fixed-read-list/v1", "private-workspace", privateId, "private-key", list + "\n"];
  return "sha256:" + createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}
const committed = { ...saved, expiresAt: 1800000900, fixedReadListDigest: listDigest() };
const inputs = { agenda_today: {}, "private-app_another": { file: "private-id", maxBytes: 30 }, "private-app_hidden_tool": { query: 1 } };
const nonce = "47c76930-54c4-49b8-b879-ec9b6a1cddb5";
const hashes = Object.entries(inputs).map(([name, args]) => {
  const k = name.indexOf("_");
  const fields = ["admetos.fixed-read-input/v1", nonce, name.slice(0, k), name.slice(k + 1), args];
  return "sha256:" + createHash("sha256").update(JSON.stringify(fields)).digest("hex");
});
const exactRule = { ...committed, fixedReadInputs: { v: 1, nonce, hashes } };
const constrained = keyReceipt(exactRule);
const allocated = keyReceipt({ ...exactRule, oncePerTool: true });
const together = keyReceipt({ ...exactRule, oncePerTool: true,
  fixedReadInputs: { ...exactRule.fixedReadInputs, issueTogether: true } });

it("distinguishes independent tickets from an equally sized shared allowance", async () => {
  const exact = { target: "key" as const, readGrantLimit: 3, readList: intended, readInputs: JSON.stringify(inputs) };
  const wanted = { ...exact, oncePerTool: true as const };
  expect(await verifyMcpReceipt(allocated)).toMatchObject({ ok: true, oncePerTool: true, readGrantLimit: 3 });
  expect(await verifyMcpReceipt(allocated, wanted)).toMatchObject({ ok: true, oncePerTool: true, checked: "audit_and_exact_reads" });
  expect(await verifyMcpReceipt(together, { ...wanted, issueTogether: true })).toMatchObject({ ok: true, issueTogether: true });
  expect(await verifyMcpReceipt(together, wanted)).toEqual({ ok: false, problem: "different_group" });
  expect(await verifyMcpReceipt(allocated, { ...wanted, issueTogether: true })).toEqual({ ok: false, problem: "different_group" });
  expect(await verifyMcpReceipt(together, { ...exact, issueTogether: true })).toEqual({ ok: false, problem: "invalid_expectation" });
  expect(await verifyMcpReceipt(allocated, exact)).toEqual({ ok: false, problem: "different_allocation" });
  expect(await verifyMcpReceipt(constrained, wanted)).toEqual({ ok: false, problem: "different_allocation" });
  for (const patch of [{ allowGrouped: true }, { readInputs: undefined }, { readGrantLimit: null }, { oncePerTool: false }]) {
    expect(await verifyMcpReceipt(allocated, { ...wanted, ...patch } as never)).toEqual({ ok: false, problem: "invalid_expectation" });
  }
  for (const patch of [{ fixedReadInputs: undefined }, { readGrantLimit: 4 }, { readGrantLimit: undefined }]) {
    const changed = keyReceipt({ ...exactRule, oncePerTool: true, ...patch });
    expect(await verifyMcpReceipt(changed, wanted)).toEqual({ ok: false, problem: "invalid_receipt" });
  }
});

it("never silently omits or adds fixed arguments on a key expectation", async () => {
  const plain = { target: "key" as const, readGrantLimit: 3, readList: intended };
  const readInputs = JSON.stringify(inputs);
  const intent = { ...plain, readInputs };
  expect(await verifyMcpReceipt(constrained)).toMatchObject({ ok: true, hasFixedInputs: true, checked: "audit" });
  for (const missing of [plain, request]) {
    expect(await verifyMcpReceipt(constrained, missing)).toEqual({ ok: false, problem: "missing_inputs" });
  }
  expect(await verifyMcpReceipt(constrained, { ...intent, allowGrouped: true })).toMatchObject({ problem: "invalid_expectation" });
  expect(await verifyMcpReceipt(keyReceipt(committed), intent)).toMatchObject({ problem: "different_inputs" });
  for (const text of [readInputs, JSON.stringify(inputs, null, 2), readInputs.replace('{"file":"private-id","maxBytes":30}', '{"maxBytes":30,"file":"private-id"}')]) {
    const result = await verifyMcpReceipt(constrained, { ...intent, readInputs: text });
    expect(result).toMatchObject({ ok: true, hasFixedInputs: true, checked: "audit_and_exact_reads" });
    for (const secret of [nonce, ...hashes, "private-id", "maxBytes", "private-app"]) expect(JSON.stringify(result)).not.toContain(secret);
  }
  for (const text of ["{}", " ".repeat(8193), readInputs.replace("private-id", "other"), readInputs.replace("30", "31")]) {
    expect(await verifyMcpReceipt(constrained, { ...intent, readInputs: text })).toMatchObject({ ok: false });
  }
});

it("requires the issued per-tool assignment by default and never ignores a present commitment", async () => {
  const exact = { target: "key", readList: intended, readGrantLimit: 3 } as const;
  const input = keyReceipt(committed);
  const swapped = intended.replace("another context:read", "another drive:read").replace("tool drive:read", "tool context:read");
  const [header, ...rows] = intended.split("\n");
  for (const readList of [intended, [header, ...rows.reverse(), ""].join("\r\n")]) {
    expect(await verifyMcpReceipt(input, { ...exact, readList })).toMatchObject({
      ok: true, hasListCommitment: true, hasSelectionDeadline: true, checked: "audit_and_exact_reads",
    });
  }
  for (const intent of [exact, request]) {
    expect(await verifyMcpReceipt(input, { ...intent, readList: swapped })).toEqual({ ok: false, problem: "different_assignment" });
  }
  expect(await verifyMcpReceipt(keyReceipt(), exact)).toEqual({ ok: false, problem: "missing_commitment" });
  const change = (extra: object) => file(receipt(1, { target: ["key", privateId, "private-key"], boundary: committed, ...extra }));
  for (const extra of [{ organizationId: "workspace-two" }, { target: ["key", "other", "private-key"] },
    { target: ["key", privateId, "another-key"] }]) {
    expect(await verifyMcpReceipt(change(extra), exact)).toEqual({ ok: false, problem: "different_assignment" });
  }
  for (const extra of [{ revision: 2 }, { target: ["client", privateId, "client"] },
    { updatedAt: 1800000900000 }, { updatedAt: 1800000900000 - 30 * 86400_000 - 1 }]) {
    expect(await verifyMcpReceipt(change(extra))).toEqual({ ok: false, problem: "invalid_receipt" });
  }
});

it("matches every product, exact tool set and per-product scope union without releasing any identifiers", async () => {
  const input = keyReceipt();
  const match = await verifyMcpReceipt(input, request);
  expect(match).toEqual({
    ok: true, format: "admetos.mcp.receipt-check/v1", checked: "audit_and_grouped_reads", revision: 1, kind: "key",
    mode: "custom", selectedScopes: 3, selectedApps: 2, selectedTools: 3, savedReviews: 0, graphReads: 0,
    readGrantLimit: 3, hasClientRules: false, requiresSelection: false, hasSelectionDeadline: false, hasListCommitment: false, hasFixedInputs: false,
  });
  // The receipt groups scopes by app, so neither this file nor this
  // check distinguishes two assignments with the same scope union.
  const swapped = intended.replace("another context:read", "another drive:read").replace("tool drive:read", "tool context:read");
  expect(await verifyMcpReceipt(input, { ...request, readList: swapped })).toEqual(match);
  const draft = { ...request };
  const copy = verifyMcpReceipt(input, draft);
  draft.readList = "cleared";
  input.bytes.fill(0);
  expect(await copy).toEqual(match);
  expect(await verifyMcpReceipt(input, request)).toEqual({ ok: false, problem: "invalid_receipt" });

  const uncounted = { ...saved, readGrantLimit: undefined };
  const noLimit = { ...request, readGrantLimit: null };
  const ordinary = keyReceipt(JSON.parse(JSON.stringify(uncounted)));
  expect(await verifyMcpReceipt(ordinary, noLimit)).toMatchObject({ ok: true });
  for (const [candidate, goal] of [[keyReceipt(), noLimit], [keyReceipt(), { ...request, readGrantLimit: 4 }], [ordinary, request]] as const) {
    expect(await verifyMcpReceipt(candidate, goal)).toEqual({ ok: false, problem: "different_limit" });
  }
  for (const text of [
    intended.replace("agenda", "other"), intended.replace("today", "tomorrow"), intended.replace("agenda_today drive:read", "agenda_today context:read"),
    intended.split("\n").slice(0, 3).join("\n"), intended + "\nextra_hidden drive:read", intended + "\nagenda_extra drive:read",
    intended.replace("another context:read", "another context:read org:read"),
  ]) expect(await verifyMcpReceipt(keyReceipt(), { ...request, readList: text })).toEqual({ ok: false, problem: "different_selection" });
  for (const bad of [null, {}, { ...request, readGrantLimit: undefined }, { ...request, unexpected: true },
    { ...request, readGrantLimit: 0 }, { ...request, readList: intended + "\nagenda_today drive:read" },
    { ...request, readList: intended.replace("person", "agent") }, { ...request, readList: "\uFEFF" + intended }]) {
    expect(await verifyMcpReceipt(keyReceipt(), bad as McpReceiptExpectation)).toEqual({ ok: false, problem: "invalid_expectation" });
  }
  const other = { target: "client", readList: intended } as const;
  expect(await verifyMcpReceipt(keyReceipt(), other)).toEqual({ ok: false, problem: "different_kind" });
  for (const rule of [{ ...boundary, graph: true }, { version: 1, mode: "inherit" }, { version: 1, mode: "off" }]) {
    expect(await verifyMcpReceipt(keyReceipt(rule), noLimit)).toEqual({ ok: false, problem: "different_selection" });
  }
});

it("requires the intended caller kind and keeps application pins separate from the portable list", async () => {
  const { readGrantLimit: _, ...uncounted } = saved;
  for (const target of ["agent", "client"] as const) {
    const readList = target === "agent" ? intended.replace("person", "agent") : intended;
    const addresses = target === "agent" ? ["agent", privateId] : ["client", privateId, "private-client"];
    const read = (change: boolean) => file(receipt(1, {
      target: addresses,
      boundary: { ...uncounted, apps: uncounted.apps.map(a => change ? { ...a, binding: "sha256:" + "e".repeat(64) } : a) },
    }));
    const input = read(false);
    const changed = read(true);
    expect(await verifyMcpReceipt(input, { target, readList })).toMatchObject({ ok: true, kind: target });
    expect(await verifyMcpReceipt({ ...changed, expected: input.expected }, { target, readList }))
      .toEqual({ ok: false, problem: "invalid_receipt" });
    expect(await verifyMcpReceipt(changed, { target, readList })).toMatchObject({ ok: true, kind: target });
  }
});

it("checks one regular local receipt with optional explicit list intent and no network or path output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-audit-"));
  try {
    const path = join(dir, "private-receipt");
    const list = join(dir, "private-list");
    const linked = join(dir, "private-link");
    const input = keyReceipt();
    await writeFile(path, input.bytes);
    await writeFile(list, intended);
    const run = async (extra: string[] = [], file = path, expected = input.expected) => {
      const out: string[] = [];
      let requests = 0;
      const args = ["--check-mcp-receipt", file, "--expect", expected, ...extra];
      const exit = await runCli(args, { out: s => out.push(s), err: s => out.push(s), fetch: () => { requests++; throw Error(); } });
      expect(requests).toBe(0);
      const text = out.join("\n");
      for (const value of [privateId, dir, pin, input.expected, "private-app", "hidden_tool", "private-key"]) expect(text).not.toContain(value);
      return { exit, text };
    };
    const extra = ["--read-list", list, "--target", "key", "--grants"];
    expect(await run()).toMatchObject({ exit: 0, text: expect.stringContaining('"checked": "audit"') });
    expect(await run([...extra, "3"])).toMatchObject({ exit: 1, text: expect.stringContaining("missing_commitment") });
    expect(await run([...extra, "3", "--allow-grouped"])).toMatchObject({ exit: 0, text: expect.stringContaining("audit_and_grouped_reads") });
    const exact = keyReceipt(committed);
    await writeFile(path, exact.bytes);
    expect(await run([...extra, "3"], path, exact.expected)).toMatchObject({ exit: 0, text: expect.stringContaining("audit_and_exact_reads") });
    const local = join(dir, "private-inputs");
    await writeFile(local, JSON.stringify(inputs));
    await writeFile(path, constrained.bytes);
    const precise = [...extra, "3", "--inputs", local];
    expect(await run(precise, path, constrained.expected)).toMatchObject({ exit: 0, text: expect.stringContaining('"hasFixedInputs": true') });
    const once = [...precise, "--once-per-tool"];
    expect(await run(once, path, constrained.expected)).toMatchObject({ exit: 1, text: expect.stringContaining("different_allocation") });
    await writeFile(path, allocated.bytes);
    expect(await run(once, path, allocated.expected)).toMatchObject({ exit: 0, text: expect.stringContaining('"oncePerTool": true') });
    expect(await run(precise, path, allocated.expected)).toMatchObject({ exit: 1, text: expect.stringContaining("different_allocation") });
    for (const args of [[...extra, "3", "--once-per-tool"], [...extra, "none", "--inputs", local, "--once-per-tool"],
      [...precise, "--issue-together"], [...once, "--issue-together", "--issue-together"],
      [...once, "--once-per-tool"]]) expect((await run(args, path, allocated.expected)).exit).toBe(2);
    const required = [...once, "--issue-together"];
    expect(await run(required, path, allocated.expected)).toMatchObject({ exit: 1, text: expect.stringContaining("different_group") });
    await writeFile(path, together.bytes);
    expect(await run(required, path, together.expected)).toMatchObject({ exit: 0, text: expect.stringContaining('"issueTogether": true') });
    expect(await run(once, path, together.expected)).toMatchObject({ exit: 1, text: expect.stringContaining("different_group") });
    await writeFile(path, constrained.bytes);
    expect((await run([...precise, "--allow-grouped"], path, constrained.expected)).exit).toBe(2);
    expect((await run([...extra, "3"], path, constrained.expected)).exit).toBe(1);
    await writeFile(local, JSON.stringify(inputs).replace("private-id", "test"));
    expect((await run(precise, path, constrained.expected)).exit).toBe(1);
    await writeFile(local, " ".repeat(8193));
    expect((await run(precise, path, constrained.expected)).exit).toBe(2);
    await writeFile(path, input.bytes);
    expect(await run([...extra, "none"])).toMatchObject({ exit: 1 });
    expect(await run([], path, before.expected)).toMatchObject({ exit: 1 });
    for (const bad of [extra, extra.slice(0, 4), [...extra, "03"], [...extra, "1e3"], [...extra, "10001"], [...extra, "3", "--grants", "3"],
      ["--read-list", list, "--target", "agent", "--grants", "none"], ["--unexpected", "private-key"]]) {
      expect((await run(bad)).exit).toBe(2);
    }
    await symlink(path, linked);
    expect((await run([], linked)).exit).toBe(2);
    expect((await run([], dir)).exit).toBe(2);
    await writeFile(list, "x".repeat(24 * 1024 + 1));
    expect((await run([...extra, "3"])).exit).toBe(2);
    await link(path, join(dir, "linked-again"));
    expect((await run()).exit).toBe(2);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it("distinguishes every assignment of three nonempty read scope sets, including equal unions", async () => {
  const scopes = ["context:read", "drive:read", "org:read"];
  const tools = ["first", "second", "third"];
  const lines = (a: number, b: number, c: number) => [
    "admetos.read-list/v1 person",
    ...[a, b, c].map((bits, i) => "drive_" + tools[i] + " " + scopes.filter((_, j) => bits & (1 << j)).join(" ")),
  ].join("\n");
  const grouped = { ...boundary, apps: [{ app: "drive", binding: pin, tools, scopes }] };
  const old = keyReceipt(grouped);
  const exact = keyReceipt({ ...grouped, expiresAt: 1800000900, fixedReadListDigest: listDigest(lines(7, 7, 7)) });
  let observations = "";
  for (let a = 1; a < 8; a++) for (let b = 1; b < 8; b++) for (let c = 1; c < 8; c++) {
    const goal = { target: "key", readList: lines(a, b, c), readGrantLimit: null, allowGrouped: true } as const;
    const legacy = await verifyMcpReceipt(old, goal);
    const actual = await verifyMcpReceipt(exact, goal);
    if (legacy.ok !== ((a | b | c) === 7) || actual.ok !== ((a & b & c) === 7)) throw Error("Wrong assignment decision");
    observations += actual.ok ? "E" : legacy.ok ? "G" : "D";
  }
  expect(observations).toHaveLength(343);
  expect(observations.match(/E/g)).toHaveLength(1);
  expect(observations.match(/G/g)).toHaveLength(264);
  if (process.env.MCP_EVIDENCE === "1") console.log("MCP_RECEIPT_GRID", JSON.stringify({ observations }));
});

it("checks a complete 64-read, 12-app receipt without assuming a single displayed page", async () => {
  const apps = Array.from({ length: 12 }, (_, i) => ({
    app: "app" + String(i).padStart(2, "0"), tools: Array.from({ length: i < 4 ? 6 : 5 }, (_, j) => "read" + j),
    scopes: ["drive:read"], binding: pin,
  }));
  const readList = [
    "admetos.read-list/v1 person", ...apps.flatMap(p => p.tools.map(t => p.app + "_" + t + " drive:read")),
  ].join("\n");
  const rule = { ...boundary, apps, expiresAt: 1800000900, fixedReadListDigest: listDigest(readList) };
  const goal = { target: "key", readList, readGrantLimit: null } as const;
  expect(await verifyMcpReceipt(keyReceipt(rule), goal)).toMatchObject({
    ok: true, checked: "audit_and_exact_reads", selectedApps: 12, selectedTools: 64,
  });
  expect(await verifyMcpReceipt(keyReceipt(rule), { ...goal, readList: readList + "\napp00_extra drive:read" }))
    .toEqual({ ok: false, problem: "invalid_expectation" });
});

it("distinguishes a pause from hidden edits to the choices it preserves", async () => {
  const blocked = { ...boundary, safety: "paused", graph: true };
  const a = file(receipt(1, { boundary: { ...boundary, graph: true } }));
  const b = file(receipt(2, { boundary: blocked }));
  const c = file(receipt(3, { boundary: { ...blocked, apps: [{ ...app, tools: ["hidden_tool", "hidden_other"] }] } }));
  expect(await verifyMcpReceipt(b)).toMatchObject({ ok: true, safety: "paused", graphReads: 0, savedGraphReads: 4 });
  const pause = await compareMcpReceipts(a, b);
  expect(pause).toMatchObject({
    ok: true, relation: "narrower", underlying: { identical: true, relation: "equivalent" },
    after: { safety: "paused", graphReads: 0, savedGraphReads: 4 },
  });
  const edit = await compareMcpReceipts(b, c);
  expect(edit).toMatchObject({
    ok: true, relation: "equivalent", underlying: { identical: false, relation: "broader", mayExpand: ["tools"] },
  });
  const lift = await compareMcpReceipts(c, file(receipt(4, { boundary: { ...boundary, graph: true } })));
  expect(lift).toMatchObject({ ok: true, relation: "broader", underlying: { identical: false, relation: "narrower" } });
  expect(JSON.stringify([pause, edit, lift])).not.toMatch(/hidden_|private-|personal-identifier/);
});

it("fails the release gate on hidden expansion or a weaker safety limit even for zero active tools", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-safety-"));
  const left = join(dir, "left"), right = join(dir, "right");
  try {
    const empty = { version: 1, mode: "off" };
    const current = { ...boundary, safety: "paused" };
    const changeApproval = { changes: { people: 2, admins: 0 }, irreversible: { people: 2, admins: 1 } };
    for (const [earlier, later, relaxed] of [
      [current, { ...current, graph: true }, false],
      [{ ...empty, safety: "paused" }, { ...empty, safety: "reads" }, true],
      [{ ...empty, safety: "basic" }, empty, true],
      [{ ...empty, requireChangeReview: true }, empty, true],
      [{ ...current, requireChangeReview: true }, current, true],
      [{ ...empty, changeApproval }, empty, true],
      [{ ...current, inputLimits: [{ app: app.app, binding: pin, rules: [
        { tool: "send", name: "cost", type: "amount", max: 10 },
      ] }] }, current, true],
      [{ ...current, changeApproval }, { ...current, changeApproval: { irreversible: { people: 3, admins: 2 } } }, true],
      [{ ...current, changeApproval }, { ...current, changeApproval: { ...changeApproval, irreversible: { people: 4, admins: 0 } } }, true],
    ] as const) {
      const a = file(receipt(1, { boundary: earlier })), b = file(receipt(2, { boundary: later }));
      await writeFile(left, a.bytes);
      await writeFile(right, b.bytes);
      const out: string[] = [];
      const exit = await runCli(["--compare-mcp-receipts", left, "--from", a.expected, "--later", right,
        "--to", b.expected, "--no-expansion"], { out: t => out.push(t), err: t => out.push(t), fetch: () => { throw Error(); } });
      expect(exit).toBe(1);
      expect(JSON.parse(out[0]!)).toMatchObject({
        ok: false, verified: true, relation: "equivalent", mayExpand: [], underlying: { relaxesSafety: relaxed },
      });
    }
  } finally { await rm(dir, { force: true, recursive: true }); }
});

it("reports counts and input expansion alone, including swaps of equal size during a pause", async () => {
  const at = (n: number, domain: string, max: number) => file(receipt(n, { boundary: {
    ...boundary, safety: "paused", inputLimits: [{ app: app.app, binding: pin, rules: [
      { tool: "hidden_send", name: "cost", type: "amount", max },
      { tool: "hidden_send", name: "recipient", type: "domain", allow: [domain] },
    ] }],
  } }));
  const a = at(1, "a.example", 172635), b = at(2, "a.example", 172634), c = at(3, "b.example", 172634);
  const check = await verifyMcpReceipt(a);
  expect(check).toMatchObject({ ok: true, inputRules: 2, limitedProducts: 1 });
  const tighter = await compareMcpReceipts(a, b);
  expect(tighter).toMatchObject({ ok: true, relation: "equivalent", changeInputs: { mayReduce: true, mayExpand: false },
    underlying: { identical: true, relaxesSafety: false } });
  const swap = await compareMcpReceipts(b, c);
  expect(swap).toMatchObject({ ok: true, before: { inputRules: 2 }, after: { inputRules: 2 },
    changeInputs: { mayReduce: true, mayExpand: true }, underlying: { identical: true, relaxesSafety: true } });
  expect(JSON.stringify([check, tighter, swap])).not.toMatch(/private-|hidden_|recipient|example|17263|sha256/);
});

const subject = "agt_private_identity";
const agentList = intended.replace("person", "agent");
const named = { version: 1, mode: "custom", graph: false, apps: saved.apps };
const agentRecord = (rule = "inherit", version = 2, data: object = named) =>
  receipt(version, { target: ["agent", subject], boundary: { ...data, ...(rule !== "inherit" && { agentReads: rule }) } });
const workspaceRecord = (rule = "general", version = 1, data: object = named) =>
  receipt(version, { target: ["workspace"], boundary: { ...data, clients: {
    keys: true, oauth: "all", approved: [], specialists: true, agents: rule !== "off",
    ...(!["off", "general"].includes(rule) && { agentReads: rule }),
  } } });

it("matches only the combined rule while distinguishing the saved local requirement", async () => {
  const choices = ["off", "once", "fixed", "selected", "general"] as const;
  const rows: number[] = [];
  for (const [i, client] of choices.entries()) {
    const parent = file(workspaceRecord(client));
    for (const [k, agent] of ["once", "fixed", "selected", "inherit"].entries()) {
      const local = file(agentRecord(agent));
      expect(await verifyMcpReceipt(local, { target: "agent", readList: agentList, agentRule: "once" }))
        .toMatchObject(agent === "once" ? { ok: true, agentRule: "once" } : { ok: false, problem: "different_agent_rule" });
      expect(await verifyMcpReceipt(parent)).toMatchObject({ ok: true, agentRule: client });
      for (const [j, rule] of choices.entries()) {
        const result = await verifyMcpAgentReceipts(parent, local, { rule, readList: agentList });
        if (j === Math.min(i, k + 1)) {
          expect(result).toEqual({ ok: true, format: "admetos.mcp.agent-receipts/v1",
            checked: "credential_rules_and_grouped_reads", rule, requiresSelection: false, coversAgentApps: true,
            agent: { revision: 2, mode: "custom", hasSelectionDeadline: false, rule: agent },
            workspace: { revision: 1, mode: "custom", hasSelectionDeadline: false, rule: client } });
        } else expect(result).toEqual({ ok: false, problem: "different_combined_rule" });
        rows.push(+result.ok);
      }
    }
  }
  if (process.env.MCP_AGENT_RECEIPTS === "1") console.log("MCP_AGENT_RECEIPT_RULES " + JSON.stringify({ rule: rows.join("") }));
});

it("checks dormant changes, grouped coverage, independence, exact bytes and caller snapshots", async () => {
  const w = { version: 1, mode: "inherit", requireSelection: true, safety: "paused" };
  const a = { version: 1, mode: "inherit", expiresAt: 1 };
  const parent = file(workspaceRecord("fixed", 7, w));
  const before = file(agentRecord("once", 5, a));
  const intent = { rule: "once" as const };
  expect(await verifyMcpAgentReceipts(parent, before, intent)).toMatchObject({
    ok: true, workspace: { revision: 7, safety: "paused", rule: "fixed" },
    requiresSelection: true, agent: { hasSelectionDeadline: true, rule: "once" }, coversAgentApps: null });
  expect(await verifyMcpAgentReceipts(parent, before, { ...intent, readList: agentList }))
    .toEqual({ ok: false, problem: "different_selection" });
  const chosen = file(agentRecord("once"));
  const expected = { rule: "once" as const, readList: agentList };
  const result = verifyMcpAgentReceipts(parent, chosen, expected);
  expected.readList = "";
  chosen.bytes.fill(0);
  parent.bytes.fill(0);
  expect(await result).toMatchObject({ ok: true, coversAgentApps: true });
  const other = file(agentRecord("once"));
  const off = file(workspaceRecord("general", 2, { version: 1, mode: "off" }));
  expect(await verifyMcpAgentReceipts(off, other, intent)).toMatchObject({ ok: true, coversAgentApps: false });
  expect(await verifyMcpAgentReceipts(off, other, { ...intent, readList: agentList }))
    .toEqual({ ok: false, problem: "outside_workspace_selection" });
  for (const invalid of [{ rule: "inherit" }, {}, { ...intent, future: true }, { ...intent, readList: "" }]) {
    expect(await verifyMcpAgentReceipts(off, other, invalid as never)).toEqual({ ok: false, problem: "invalid_expectation" });
  }
  for (const make of [agentRecord, workspaceRecord]) {
    const empty = { version: 1, mode: "off" };
    const changes = await compareMcpReceipts(file(make("once", 1, empty)), file(make("selected", 2, empty)));
    expect(changes).toMatchObject({ ok: true, relation: "equivalent", agentCredentials: { mayExpand: true, mayReduce: false },
      before: { agentRule: "once" }, after: { agentRule: "selected" } });
  }
});

it.runIf(process.env.MCP_AGENT_RECEIPTS === "1")("rejects every tested alteration of a paired agent check without echoing contents", async () => {
  const axes = ["workspaceDigest", "workspaceTarget", "agentDigest", "agentTarget", "principal", "organization",
    "nonce", "credential", "graph", "list", "app", "binding", "tool", "scope"];
  const outcomes = ["ok", "invalid_workspace_receipt", "invalid_agent_receipt", "unrelated_receipts", "different_combined_rule",
    "different_selection", "outside_workspace_selection"];
  const selected: number[] = [];
  for (let mask = 0; mask < 2 ** axes.length; mask++) {
    const bit = (i: number) => !!(mask & 2 ** i);
    const [first, second] = saved.apps;
    const parent = workspaceRecord("fixed", 1, { ...named, apps: [
      { ...first, app: bit(10) ? "other" : first!.app, binding: bit(11) ? "sha256:" + "f".repeat(64) : pin,
        tools: bit(12) ? ["another"] : first!.tools, scopes: bit(13) ? ["context:read"] : first!.scopes },
      second,
    ] });
    const local = agentRecord(bit(7) ? "inherit" : "once", 1, { ...named, graph: bit(8) });
    const w = file({ ...parent, ...(bit(1) && { target: ["team", privateId] }) });
    const a = file({ ...local, target: [bit(3) ? "person" : "agent", bit(4) ? privateId : subject],
      ...(bit(5) && { organizationId: "personal-workspace" }), ...(bit(6) && { nonce: parent.nonce }) });
    if (bit(0)) w.expected = pin;
    if (bit(2)) a.expected = pin;
    const result = await verifyMcpAgentReceipts(w, a, {
      rule: "once", readList: bit(9) ? agentList.replace("hidden_tool", "missing") : agentList,
    });
    const outcome = outcomes.indexOf(result.ok ? "ok" : result.problem);
    if (result.ok !== !mask || outcome < 0 || !result.ok && Object.keys(result).length !== 2) throw Error("Unexpected decision at " + mask);
    selected.push(outcome);
  }
  console.log("MCP_AGENT_RECEIPT_PAIRS " + JSON.stringify({ axes, outcomes, selected: selected.join("") }));
}, 90_000);

it("gates two local files and an optional list, flags a hidden relaxation and prints no private values", async () => {
  const directory = await mkdtemp(join(tmpdir(), "admetos-agent-"));
  try {
    const a = join(directory, "named.json"), w = join(directory, "workspace.json"), path = join(directory, "list");
    const agent = file(agentRecord()), workspace = file(workspaceRecord("once"));
    await Promise.all([writeFile(a, agent.bytes), writeFile(w, workspace.bytes), writeFile(path, agentList)]);
    const run = async (...args: string[]) => {
      const log: string[] = [];
      let requests = 0;
      const exit = await runCli(args, { out: v => log.push(v), err: v => log.push(v), fetch: () => { requests++; throw Error(); } });
      expect(requests).toBe(0);
      const text = log.join("\n");
      for (const value of [directory, subject, privateId, "private-workspace", "private-app", "hidden_tool",
        pin, agent.expected, workspace.expected, "not_a_rule"]) expect(text).not.toContain(value);
      return { exit, text };
    };
    const args = ["--check-mcp-agent", a, "--expect", agent.expected, "--workspace", w,
      "--expect-workspace", workspace.expected, "--rule"];
    const list = ["--read-list", path];
    expect(await run(...args, "once")).toMatchObject({ exit: 0, text: expect.stringContaining('"credential_rules"') });
    expect(await run(...args, "once", ...list)).toMatchObject({
      exit: 0, text: expect.stringContaining('"credential_rules_and_grouped_reads"') });
    expect(await run(...args, "fixed")).toMatchObject({ exit: 1, text: expect.stringContaining("different_combined_rule") });
    const single = ["--check-mcp-receipt", a, "--expect", agent.expected, ...list, "--target", "agent", "--agent-rule"];
    expect(await run(...single, "inherit")).toMatchObject({ exit: 0, text: expect.stringContaining('"inherit"') });
    expect(await run(...single, "once")).toMatchObject({ exit: 1, text: expect.stringContaining("different_agent_rule") });
    for (const invalid of [args, [...args, "not_a_rule"], [...args, "once", "--rule", "general"],
      [...args, "once", ...list, ...list], [...single, "off"], [...single, "once", "--allow-grouped"]]) {
      expect((await run(...invalid)).exit).toBe(2);
    }
    await symlink(path, path + ".alias");
    expect((await run(...args, "once", "--read-list", path + ".alias")).exit).toBe(2);
    await link(w, w + ".alias");
    expect((await run(...args, "once")).exit).toBe(2);
    await rm(w + ".alias");
    const inactive = { version: 1, mode: "off" };
    const earlier = file(workspaceRecord("once", 3, inactive)), later = file(workspaceRecord("fixed", 4, inactive));
    await Promise.all([writeFile(a, earlier.bytes), writeFile(w, later.bytes)]);
    const diff = ["--compare-mcp-receipts", a, "--from", earlier.expected, "--later", w, "--to", later.expected];
    expect((await run(...diff)).exit).toBe(0);
    const refusal = await run(...diff, "--no-expansion");
    expect(refusal.exit).toBe(1);
    expect(JSON.parse(refusal.text)).toMatchObject({ ok: false, verified: true, agentCredentials: { mayExpand: true } });
    const prior = file(receipt(3, { target: ["workspace"], boundary: { ...inactive, clients: {
      keys: true, agents: true, specialists: true, oauth: "all", approved: [], requireOAuthTickets: true, requireKeyTickets: true,
    } } }));
    const general = file(workspaceRecord("general", 4, inactive));
    await Promise.all([writeFile(a, prior.bytes), writeFile(w, general.bytes)]);
    const dropTickets = await run("--compare-mcp-receipts", a, "--from", prior.expected, "--later", w, "--to", general.expected, "--no-expansion");
    expect(dropTickets.exit).toBe(1);
    expect(JSON.parse(dropTickets.text)).toMatchObject({ ok: false, verified: true, relation: "equivalent",
      before: { requireKeyTickets: true, requireOAuthTickets: true }, ticketRules: { mayExpand: ["oauth", "keys"], mayReduce: [] } });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const taskDigest = "sha256:" + createHash("sha256").update(JSON.stringify([
  "admetos.oauth-read-list/v1", "private-workspace", privateId, "private-client", nonce, intended + "\n",
])).digest("hex");
const taskReceipt = {
  format: "admetos.oauth-tickets/v1", nonce: crypto.randomUUID(), organizationId: "private-workspace",
  target: ["client", privateId, "private-client"], approvedAt: 1800000000000,
  approval: {
    boundary: { ...boundary, apps: saved.apps, expiresAt: 1800000900 },
    tickets: { v: 1, inputs: { v: 1, nonce, hashes }, readListDigest: taskDigest },
  },
};
const taskIntent = { readList: intended, readInputs: JSON.stringify(inputs) };

it("requires the private OAuth task, independent reference, original assignments and exact inputs together", async () => {
  const task = file(taskReceipt);
  const check = verifyMcpOAuthTicketReceipt;
  const success = { ok: true, format: "admetos.oauth-ticket-check/v1", kind: "task", checked: "audit_and_exact_reads",
    apps: 2, tools: 3, oncePerTool: true, hasSelectionDeadline: true };
  expect(await check(task, taskIntent)).toEqual(success);
  const copy = { ...taskIntent };
  const inFlight = check(file(taskReceipt), copy);
  copy.readInputs = "{}";
  expect(await inFlight).toEqual(success);
  const reorder = intended.split("\n");
  expect(await check(task, { ...taskIntent,
    readList: [reorder[0], ...reorder.slice(1).reverse()].join("\n") })).toEqual(success);
  const changed = intended.replace("another context:read", "another drive:read").replace("hidden_tool drive:read", "hidden_tool context:read");
  expect(await check(task, { ...taskIntent, readList: changed })).toEqual({ ok: false, problem: "different_assignment" });
  expect(await check(task, { ...taskIntent, readList: intended.replace("another", "other") }))
    .toEqual({ ok: false, problem: "different_selection" });
  for (const [name] of Object.entries(inputs)) {
    const actual = JSON.stringify({ ...inputs, [name]: { wrong: true } });
    expect(await check(task, { ...taskIntent, readInputs: actual })).toEqual({ ok: false, problem: "different_inputs" });
  }
  for (const patch of [{ readInputs: "{}" }, { readInputs: undefined }, { readInputs: " ".repeat(8193) },
    { readList: intended.replace("person", "agent") }, { allowGrouped: true }, { oncePerTool: true }, { readGrantLimit: 3 }]) {
    expect(await check(task, { ...taskIntent, ...patch } as never)).toEqual({ ok: false, problem: "invalid_expectation" });
  }
  expect(await verifyMcpReceipt(task)).toEqual({ ok: false, problem: "invalid_receipt" });
  expect((await compareMcpReceipts(task, task)).ok).toBe(false);
  const raw = canonicalJson(taskReceipt);
  const { approval } = taskReceipt;
  const client = file(receipt(1, { target: taskReceipt.target, boundary: approval.boundary }));
  for (const bad of [
    client, allocated, constrained, { ...task, expected: after.expected }, pack("\uFEFF" + raw), pack(raw + " "),
    pack('{"approval":null,' + raw.slice(1)), file({ ...taskReceipt, nonce }),
    file({ ...taskReceipt, approval: { ...approval, boundary: { ...approval.boundary, expiresAt: 1802592001 } } }),
    file({ ...taskReceipt, approval: { ...approval, boundary: { ...approval.boundary, graph: true } } }),
    file({ ...taskReceipt, approval: { ...approval, tickets: { ...approval.tickets, nonce } } }),
  ]) expect(await check(bad, taskIntent)).toEqual({ ok: false, problem: "invalid_receipt" });
  for (const change of [{ organizationId: "other" }, { target: ["client", "other", "private-client"] },
    { target: ["client", privateId, "other"] }]) {
    expect(await check(file({ ...taskReceipt, ...change }), taskIntent)).toEqual({ ok: false, problem: "different_assignment" });
  }
});

it("checks one-time OAuth receipts through the bounded offline CLI and refuses key and client modes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "admetos-task-"));
  try {
    const task = file(taskReceipt), list = join(directory, "list"), args = join(directory, "inputs"), path = join(directory, "task");
    await Promise.all([writeFile(path, task.bytes), writeFile(list, intended), writeFile(args, taskIntent.readInputs)]);
    const run = async (...params: string[]) => {
      const out: string[] = [];
      let requests = 0;
      const code = await runCli(params, { out: text => out.push(text), err: text => out.push(text), fetch: () => { requests++; throw Error(); } });
      expect(requests).toBe(0);
      for (const secret of [directory, taskDigest, task.expected, "private-client", "hidden_tool", "private-id", nonce, pin, ...hashes]) {
        expect(out.join("")).not.toContain(secret);
      }
      return code;
    };
    const cmd = ["--check-mcp-receipt", path, "--expect", task.expected];
    const target = [...cmd, "--read-list", list, "--target"];
    expect(await run(...cmd)).toBe(1);
    expect(await run(...target, "client")).toBe(1);
    expect(await run(...target, "task")).toBe(2);
    expect(await run(...target, "task", "--grants", "3", "--inputs", args, "--once-per-tool")).toBe(2);
    expect(await run(...target, "task", "--inputs", args)).toBe(0);
    expect(await run(...target, "task", "--inputs", args, "--issue-together")).toBe(1);
    const grouped = structuredClone(taskReceipt);
    Object.assign(grouped.approval.tickets.inputs, { issueTogether: true });
    const required = file(grouped);
    await writeFile(path, required.bytes);
    const selected = ["--check-mcp-receipt", path, "--expect", required.expected,
      "--read-list", list, "--target", "task", "--inputs", args];
    expect(await run(...selected)).toBe(1);
    expect(await run(...selected, "--issue-together")).toBe(0);
    expect(await run(...selected, "--issue-together", "--issue-together")).toBe(2);
    await writeFile(path, task.bytes);
    await writeFile(args, taskIntent.readInputs.replace("private-id", "other"));
    expect(await run(...target, "task", "--inputs", args)).toBe(1);
    await writeFile(args, " ".repeat(8193));
    expect(await run(...target, "task", "--inputs", args)).toBe(2);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
