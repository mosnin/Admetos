import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { ApprovalHandle, RecordReceipt, argumentsHash, type PendingApproval } from "@admetos/contracts";
import { defineApp } from "@admetos/sdk/app";
import type { Gateway, ToolOutcome } from "@admetos/sdk/gateway";
import { commitLog, expectCommit } from "@admetos/sdk/records";
import { memoryStore, sqliteStore } from "@admetos/sdk/storage";
import { app, manifest, urn } from "./sdk-fixture.js";

const notes = defineApp({ manifest, tools: {
  read: app.tools.read, change: { ...app.tools.change, output: RecordReceipt },
} });
const person = { orgId: "org_example1", principal: { kind: "person" as const, id: "usr_test0001" } };
const args = { urn, version: 0, requestId: "intent-1", title: "Do not persist my payload" };
const call = { expectedVersion: args.version };
const untrusted = { app: "demo", tool: "read", since: "2026-12-25T10:05:00.000Z" };
const approvedAt = "2026-12-25T10:10:00.000Z";

// The real gateway and downstream app run together in e2e/test/demo.test.ts.
function gateway(call: () => Promise<ToolOutcome<RecordReceipt>>) {
  return { call } as unknown as Gateway;
}

async function ack() {
  const expected = await expectCommit(notes, "change", args, { ...person, ...call });
  return RecordReceipt.parse({ ...expected, receiptVersion: 1, id: "rec_unique1", committedAt: approvedAt });
}

describe("caller-side commit log", () => {
  it("admits one submitter across independent SQLite connections, missing replies and restarts", async () => {
    const directory = mkdtempSync(join(tmpdir(), "admetos-submit-"));
    const open = () => new DatabaseSync(join(directory, "intents.sqlite"));
    const first = open(), second = open();
    let calls = 0;
    const client = gateway(async () => {
      calls++;
      return { kind: "indeterminate", reason: "unavailable" };
    });
    const connect = (db: DatabaseSync) => commitLog(notes, { ...person, store: sqliteStore(db), client });
    try {
      const logs = [connect(first), connect(second)];
      const outcomes = await Promise.all(Array.from({ length: 10 }, (_, index) =>
        logs[index % 2]!.submit("change", args, { ...call, untrusted })));
      expect(outcomes.filter((r) => r.kind === "attempted")).toHaveLength(1);
      expect(outcomes.filter((r) => r.kind === "observe")).toHaveLength(9);
      expect(calls).toBe(1);
      first.close(); second.close();
      const third = open();
      try {
        const restored = connect(third);
        expect(restored.lookup(urn, args.requestId)).toMatchObject({ expected: { ...person, version: 1 }, untrusted });
        expect(restored.lookup(urn + "x", args.requestId)).toBeNull();
        expect((await restored.submit("change", args, call)).kind).toBe("observe");
        expect((await restored.submit("change", { ...args, title: "New" }, call)).kind).toBe("conflict");
        expect((await restored.submit("change", args, { expectedVersion: 1 })).kind).toBe("conflict");
        expect(calls).toBe(1);
        expect(JSON.stringify(third.prepare("SELECT * FROM admetos_sdk_v1").all())).not.toContain(args.title);
      } finally { third.close(); }
    } finally {
      if (first.isOpen) first.close();
      if (second.isOpen) second.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("preserves the original bytes and validates both immediate and conflicting receipts", async () => {
    const stored = memoryStore();
    const receipt = await ack();
    const input = { ...args };
    let result = receipt;
    const client = gateway(async () => ({ kind: "result", value: result, content: [], untrusted }));
    const log = commitLog(notes, { ...person, store: stored, client });
    const pending = log.submit("change", input, call);
    input.title = "edited after submit";
    expect(await pending).toMatchObject({ kind: "attempted", outcome: { kind: "result", value: receipt } });
    expect(log.lookup(urn, args.requestId)).toMatchObject({ untrusted, expected: { argumentsHash: await argumentsHash(args) } });
    result = { ...receipt, version: 3 };
    expect(await log.submit("change", { ...args, requestId: "other" }, call))
      .toMatchObject({ kind: "discrepancy", evidence: { kind: "mismatch" } });
    expect(JSON.stringify(stored.snapshotForTests())).not.toContain(args.title);
    expect(JSON.stringify(stored.snapshotForTests())).not.toContain(receipt.id);
    for (const identity of [
      { ...person, orgId: "org_othertest" },
      { ...person, principal: { ...person.principal, id: "usr_another2" } },
      { ...person, principal: { kind: "agent" as const, id: person.principal.id } },
    ]) expect(commitLog(notes, { ...identity, store: stored, client }).lookup(urn, args.requestId)).toBeNull();
  });

  it("records a held handle without storing the approval URL or resuming a call", async () => {
    const store = memoryStore();
    const id = ApprovalHandle.parse("apr_" + "a".repeat(26));
    let calls = 0;
    const client = gateway(async () => {
      calls++;
      const pending = { approval: { id, url: "https://approval.example", expiresAt: approvedAt } } as PendingApproval;
      return { kind: "pending_approval", pending };
    });
    const log = commitLog(notes, { ...person, store, client });
    expect(await log.submit("change", args, call)).toMatchObject({ kind: "attempted", attempt: { approval: id } });
    expect(await log.submit("change", args, call)).toMatchObject({ kind: "observe", attempt: { approval: id } });
    expect(calls).toBe(1);
    expect(JSON.stringify(store.snapshotForTests())).not.toContain("approval.example");
  });

  it("does not dispatch on invalid input, cancellation or failed reservation and never reclaims an uncertain send", async () => {
    let calls = 0;
    const client = gateway(async () => { calls++; throw new Error("stopped between reserve and dispatch"); });
    const log = commitLog(notes, { ...person, store: memoryStore(), client });
    await expect(log.submit("change", args, { ...call, signal: AbortSignal.abort() })).rejects.toThrow(/aborted/);
    await expect(log.submit("change", args, { ...call, idempotencyKey: "different" })).rejects.toThrow();
    await expect(commitLog(notes, { ...person, store: memoryStore({ maxBytes: 2 }), client }).submit("change", args, call)).rejects.toThrow();
    // @ts-expect-error A non-receipt-producing tool is also excluded at compile time.
    await expect(log.submit("read", { urn }, { ...call, idempotencyKey: "read" })).rejects.toThrow();
    expect(calls).toBe(0);
    await expect(log.submit("change", args, call)).rejects.toThrow(/stopped/);
    expect(await log.submit("change", args, call)).toMatchObject({ kind: "observe" });
    expect(calls).toBe(1);
  });
});
