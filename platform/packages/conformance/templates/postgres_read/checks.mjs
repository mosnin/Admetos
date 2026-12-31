import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { MCP_POSTGRES_READ_REDEMPTIONS_SQL } from "@admetos/sdk/mcp";
import { reviewMcpProduct } from "@admetos/conformance";
import { definitions, review, service } from "./product.mjs";
import { queries, recordStore } from "./store.mjs";

const text = name => readFileSync(new URL(name, import.meta.url), "utf8");
const { issuer, appId } = JSON.parse(text("service.json"));
const tool = "get_record";

test("one fixed person read, no implicit approval", async () => {
  const { manifest, listing } = definitions();
  const report = await reviewMcpProduct(manifest, { listing });
  assert.equal(report.ok, true);
  assert.equal(manifest.mcp.tools.length, 1);
  assert.equal(manifest.mcp.tools[0].readTicket, "fixed-single-use");
  assert.deepEqual(manifest.mcp.tools[0].access.principals, ["person"]);
  assert.equal(text("migrations/04-tickets.sql"), MCP_POSTGRES_READ_REDEMPTIONS_SQL + "\n");
  const checked = await review();
  assert.equal(checked.approved, false);
  assert.equal(checked.hashes.length, 10);
  const closed = async () => { throw Error("Unexpected database call"); };
  const config = { expected: checked.pin, jwks: closed, reader: { query: closed }, tickets: { query: closed } };
  await assert.rejects(service({ ...config, expected: "changed" }));
  await assert.rejects(service({ ...config, tickets: config.reader }));
  const product = await service(config);
  const response = await product.fetch(new Request(manifest.mcp.url, { method: "POST" }));
  assert.equal(response.status, 401);
});

test("no fallback for duplicate, absent or mismatched rows", async () => {
  const key = { issuer, appId, kind: "person", orgId: "remote", subject: "subject", clientId: "client" };
  const signal = AbortSignal.timeout(2000);
  const target = { tool, recordId: "record_1" };
  const row = {
    issuer, app: appId, workspace: "remote", kind: key.kind, subject: key.subject, client_id: key.clientId,
    workspace_id: "w", actor_id: "a", grant_id: "g", revision: "7", membership_version: "1",
    active: true, role: "member", tool, granted: true, minimum_role: "member", object_id: target.recordId,
  };
  const calls = [];
  let rows = [row];
  const store = recordStore(async (sql, args) => { calls.push([sql, args]); return rows; }, { issuer, appId, tool });
  assert.equal((await store.lookupRecord(key, signal, target)).recordId, target.recordId);
  assert.deepEqual(calls, [[queries.allow, [issuer, appId, "remote", "person", "subject", "client", tool, target.recordId]]]);
  for (rows of [[], [row, row], [{ ...row, object_id: "other" }], [{ ...row, membership_version: "01" }]]) {
    assert.equal(await store.lookupRecord(key, signal, target), null);
  }
  assert.equal(calls.length, 5);
  assert.equal(await store.lookup({ ...key, kind: "agent" }, signal), null);
  assert.equal(calls.length, 5);
});
