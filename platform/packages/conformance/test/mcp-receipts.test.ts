import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson, MCP_SELECTION_FORMAT } from "@admetos/contracts";
import { compareMcpReceipts, MCP_RECEIPT_BYTES } from "../src/mcp-receipts.js";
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

it("reports the approved grant ceiling and refuses a ceiling on other target kinds", async () => {
  const target = ["key", privateId, "private-key"];
  const ceiling = { ...boundary, readGrantLimit: 20 };
  const one = file(receipt(1, { target, boundary: ceiling }));
  const two = file(receipt(2, { target, boundary: { ...ceiling, readGrantLimit: 2 } }));
  const diff = await compareMcpReceipts(one, two);
  expect(diff).toMatchObject({
    ok: true, relation: "narrower", mayReduce: ["readGrants"], before: { readGrantLimit: 20 }, after: { readGrantLimit: 2 },
  });
  expect(JSON.stringify(diff)).not.toContain("private-key");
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
