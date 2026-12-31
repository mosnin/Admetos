import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import {
  ObjectUrn, OperationKey, RecordReceipt, recordHoldBinding, type RecordHold,
} from "@admetos/contracts";
import { defineApp, z } from "@admetos/sdk/app";
import type { Gateway, ToolOutcome } from "@admetos/sdk/gateway";
import { commitLog, expectCommit, type ContinuationReview } from "@admetos/sdk/records";
import { memoryStore, sqliteStore, type AtomicStore } from "@admetos/sdk/storage";
import { app, manifest, urn } from "./sdk-fixture.js";

const notes = defineApp({ manifest, tools: {
  read: app.tools.read,
  change: { ...app.tools.change, output: RecordReceipt },
  metadata: { ...app.tools.write, output: RecordReceipt },
  receipt: { ...app.tools.read,
    input: z.strictObject({ urn: ObjectUrn, operation: OperationKey }),
    output: z.strictObject({ receipt: RecordReceipt.nullable() }) },
} });
const person = { orgId: "org_example1", principal: { kind: "person" as const, id: "usr_test0001" } };
const requestId = "intent-1";
const input = { urn, version: 0, title: "A private draft" };
const draft = { ...input, requestId };
const scope = { ...person, expectedVersion: 0, idempotencyKey: requestId };
const label = { since: "2026-12-01T00:00:00.000Z", app: "demo", tool: "first" };
const current = { since: "2026-12-02T00:00:00.000Z", app: "demo", tool: "receipt" };
const now = "2026-12-03T00:00:00.000Z";
const id = "apr_" + "a".repeat(26);
const approve = () => true;
const options = { expectedVersion: 0, receipt: { tool: "receipt", keyArgument: "operation" }, permit: approve } as const;
const success = (value: unknown) => ({ kind: "result" as const, value, content: [], untrusted: current });

async function setup(store: AtomicStore = memoryStore(), metadata = false, held = true, expiresAt = "2100-01-01T00:00:00.000Z") {
  const name = metadata ? "metadata" : "change";
  const expected = await expectCommit(notes, name, metadata ? input : draft, scope);
  const receipt = RecordReceipt.parse({ ...expected, receiptVersion: 1, id: "rec_00000001", committedAt: now });
  const fields = { ...person, tool: name, subject: urn, id, argumentsHash: expected.argumentsHash,
    idempotencyKey: requestId, expiresAt };
  const state: RecordHold = { holdVersion: 1, id, status: "approved",
    binding: await recordHoldBinding(fields), expiresAt: fields.expiresAt };
  const read = vi.fn<() => Promise<ToolOutcome>>(async () => success({ receipt: null }));
  const recordHold = vi.fn(async () => state);
  const resume = vi.fn<Gateway["resume"]>(async () => success(receipt));
  const call = vi.fn(async (_app: unknown, tool: string, args: unknown, opts: { untrusted?: unknown }) => {
    if (tool === "receipt") {
      expect(args).toEqual({ urn, operation: requestId });
      expect(opts.untrusted).toBeDefined();
      return read();
    }
    expect(tool).toBe(name);
    return held ? { kind: "pending_approval", pending: { approval: { id, expiresAt: state.expiresAt, url: "https://example.invalid/review" } } }
      : { kind: "indeterminate", reason: "unavailable" };
  });
  const client = { call, recordHold, resume } as unknown as Gateway;
  const connect = (other: AtomicStore = store) => commitLog(notes, { ...person, store: other, client });
  const log = connect();
  if (metadata) await log.submit("metadata", input, { ...scope, untrusted: label });
  else await log.submit("change", draft, { ...scope, untrusted: label });
  return { store, call, log, connect, client, read, recordHold, state, resume, receipt, fields };
}

describe("one explicit attempt to continue an exact record change", () => {
  it("claims once on independent SQLite connections and is observation-only after restart", async () => {
    const root = mkdtempSync(join(tmpdir(), "admetos-continue-"));
    const open = () => new DatabaseSync(join(root, "attempts.sqlite"));
    const a = open(), b = open();
    try {
      const { connect, log, read, resume, call, receipt } = await setup(sqliteStore(a));
      const second = connect(sqliteStore(b));
      const permit = vi.fn((r: ContinuationReview) => {
        expect(Object.isFrozen(r.input)).toBe(true);
        expect(Object.isFrozen(r.expected.principal)).toBe(true);
        expect(Object.isFrozen(r.hold)).toBe(true);
        expect(r).toMatchObject({ expected: { ...person, subject: urn, version: 1 }, input: draft, hold: { id },
          operation: requestId, action: { tool: "change", target: urn }, proposalLabel: label, untrusted: current });
        return true;
      });
      const requests = Array.from({ length: 10 }, (_, i) =>
        (i % 2 ? second : log).resume("change", draft, { ...options, permit }));
      const outcomes = await Promise.all(requests);
      expect(outcomes.filter((o) => o.kind === "confirmed")).toHaveLength(1);
      expect(outcomes.filter((o) => o.kind === "observe")).toHaveLength(9);
      expect(resume).toHaveBeenCalledTimes(1);
      expect(resume.mock.calls[0]![0]).toBe(id);
      expect(permit).toHaveBeenCalled();
      expect(call.mock.calls.filter(([, tool]) => tool === "change")).toHaveLength(1);
      a.close(); b.close();
      const c = open();
      try {
        const recovered = connect(sqliteStore(c));
        expect(recovered.lookup(urn, requestId)).toMatchObject({ approval: id, continuation: "claimed", proposalLabel: label, untrusted: current });
        expect(await recovered.resume("change", draft, options)).toMatchObject({ kind: "observe" });
        read.mockResolvedValueOnce(success({ receipt }));
        expect(await recovered.resume("change", draft, options)).toMatchObject({ kind: "confirmed", via: "receipt", receipt });
        expect(resume).toHaveBeenCalledTimes(1);
        const saved = JSON.stringify(c.prepare("SELECT * FROM admetos_sdk_v1").all());
        for (const hidden of [receipt.id, draft.title, "example.invalid"]) expect(saved).not.toContain(hidden);
      } finally { c.close(); }
    } finally {
      if (a.isOpen) a.close();
      if (b.isOpen) b.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("binds all waitpoint fields including a key carried only as metadata", async () => {
    const { log, fields, state, recordHold, resume, receipt } = await setup(undefined, true);
    const base = { ...options, idempotencyKey: requestId };
    for (const change of [{ id: "apr_" + "b".repeat(26) }, { orgId: "other" },
      { principal: { kind: "agent" as const, id: person.principal.id } },
      { principal: { kind: "person" as const, id: "usr_other" } },
      { subject: urn + "x" }, { subject: urn.replace(":demo:", ":other:") },
      { tool: "other" }, { argumentsHash: "sha256:" + "a".repeat(64) },
      { idempotencyKey: requestId + "-new" }, { expiresAt: now }]) {
      recordHold.mockResolvedValueOnce({ ...state, binding: await recordHoldBinding({ ...fields, ...change }) });
      expect(await log.resume("metadata", input, base)).toMatchObject({ kind: "discrepancy", reason: "binding" });
    }
    expect(resume).not.toHaveBeenCalled();
    expect(await log.resume("metadata", input, base)).toMatchObject({ kind: "confirmed", via: "resume", receipt });
  });

  it("will not change the proposal or accept inconsistent, unavailable or missing evidence", async () => {
    const { log, read, recordHold, resume, receipt } = await setup();
    expect(await log.resume("change", { ...draft, title: "Another" }, options)).toEqual({ kind: "conflict" });
    expect(await log.resume("change", draft, { ...options, expectedVersion: 1 })).toEqual({ kind: "conflict" });
    expect(await log.resume("change", { ...draft, requestId: "unknown" }, options)).toEqual({ kind: "unknown" });
    expect(read).not.toHaveBeenCalled();
    read.mockResolvedValueOnce(success({ receipt }));
    expect(await log.resume("change", draft, options)).toMatchObject({ kind: "confirmed", via: "receipt", receipt });
    read.mockResolvedValueOnce(success({ receipt: { ...receipt, version: 2 } }));
    expect(await log.resume("change", draft, options)).toMatchObject({ kind: "discrepancy", reason: "mismatch" });
    read.mockResolvedValueOnce(success({}));
    expect(await log.resume("change", draft, options)).toMatchObject({ kind: "discrepancy", reason: "invalid" });
    read.mockResolvedValueOnce({ kind: "refused", code: 403, reasons: [] });
    expect(await log.resume("change", draft, options)).toMatchObject({ kind: "blocked", reason: "receipt" });
    expect(recordHold).not.toHaveBeenCalled();
    expect(resume).not.toHaveBeenCalled();
    const absent = await setup(undefined, false, false);
    expect(await absent.log.inspect(urn, requestId)).toMatchObject({ kind: "observe" });
    expect(await absent.log.resume("change", draft, options)).toMatchObject({ kind: "observe" });
    expect(absent.recordHold).not.toHaveBeenCalled();
    expect(absent.resume).not.toHaveBeenCalled();
  });

  it("inspects without a vote or an attempt and requires a fresh decision after expiry or denial", async () => {
    const store = memoryStore();
    const { log, state, fields, read, recordHold, resume, client } = await setup(store);
    const permit = vi.fn(() => false);
    expect(await log.inspect(urn, requestId)).toMatchObject({ kind: "held", hold: state });
    expect(read).not.toHaveBeenCalled();
    for (const status of ["pending", "running", "finished", "denied", "expired", "closed", "unavailable"] as const) {
      recordHold.mockResolvedValueOnce({ ...state, status });
      expect(await log.resume("change", draft, { ...options, permit })).toMatchObject({ kind: "held", hold: { status } });
    }
    recordHold.mockResolvedValueOnce({ ...state, expiresAt: now, binding: await recordHoldBinding({ ...fields, expiresAt: now }) });
    expect(await log.resume("change", draft, { ...options, permit })).toMatchObject({ kind: "discrepancy", reason: "binding" });
    const expired = await setup(undefined, false, true, now);
    expect(await expired.log.resume("change", draft, { ...options, permit })).toMatchObject({ kind: "blocked", reason: "expired" });
    expect(permit).not.toHaveBeenCalled();
    expect(await log.resume("change", draft, { ...options, permit })).toMatchObject({ kind: "blocked", reason: "declined" });
    expect(permit).toHaveBeenCalledTimes(1);
    await expect(log.resume("change", draft, { ...options, signal: AbortSignal.abort() })).rejects.toMatchObject({ code: "aborted" });
    const stop = new AbortController();
    await expect(log.resume("change", draft, { ...options, signal: stop.signal, permit: () => {
      stop.abort(); return true;
    } })).rejects.toMatchObject({ code: "aborted" });
    expect(log.lookup(urn, requestId)?.continuation).toBeUndefined();
    delete client.recordHold;
    await expect(log.resume("change", draft, options)).rejects.toMatchObject({ code: "unavailable" });
    expect(resume).not.toHaveBeenCalled();
    expect(store.snapshotForTests()[0]?.schedule?.queue).toContain("person-receipts");
  });

  it("reads historical holds without inventing a new deadline or continuing an old reservation", async () => {
    const store = memoryStore();
    const { log, state, read, receipt, resume } = await setup(store);
    const previous = log.lookup(urn, requestId)!;
    expect(previous).toMatchObject({ attemptVersion: 2, approvalExpiresAt: state.expiresAt });
    const row = store.snapshotForTests()[0]!;
    store.transaction((tx) => tx.put(row.key, JSON.stringify({
      attemptVersion: 1, approval: id, expected: previous.expected, untrusted: previous.untrusted,
    }), row.schedule));
    expect(await log.inspect(urn, requestId)).toMatchObject({ kind: "held", hold: state });
    expect(await log.resume("change", draft, options)).toMatchObject({ kind: "blocked", reason: "legacy" });
    expect(log.lookup(urn, requestId)?.attemptVersion).toBe(1);
    read.mockResolvedValueOnce(success({ receipt }));
    expect(await log.resume("change", draft, options)).toMatchObject({ kind: "confirmed", via: "receipt", receipt });
    expect(resume).not.toHaveBeenCalled();
  });

  it("treats a stop before send and a lost reply after commit as observation-only", async () => {
    for (const committed of [false, true]) {
      const { resume, log, receipt, read, connect } = await setup();
      resume.mockImplementationOnce(async () => {
        if (committed) read.mockResolvedValue(success({ receipt }));
        throw new Error("private transport details");
      });
      expect(await log.resume("change", draft, options)).toMatchObject({ kind: "indeterminate", attempt: { continuation: "claimed" } });
      expect(await connect().resume("change", draft, options)).toMatchObject(committed
        ? { kind: "confirmed", via: "receipt", receipt } : { kind: "observe" });
      expect(resume).toHaveBeenCalledTimes(1);
    }
  });

  it("never mistakes a gateway status for a receipt or accepts evidence of a different commit", async () => {
    for (const kind of ["invalid", "mismatch", "approval", "refused"] as const) {
      const { log, resume, receipt, state } = await setup();
      if (kind === "approval") resume.mockResolvedValueOnce({ kind: "approval", state: { ...state, tool: "demo_change",
        argumentsHash: receipt.argumentsHash, traceId: "1".repeat(32) } });
      else if (kind === "refused") resume.mockResolvedValueOnce({ kind: "refused", code: 403, reasons: [] });
      else resume.mockResolvedValueOnce(success(kind === "invalid" ? state : { ...receipt, version: 2 }));
      const result = await log.resume("change", draft, options);
      expect(result).toMatchObject(kind === "invalid" || kind === "mismatch"
        ? { kind: "discrepancy", reason: kind } : { kind: "indeterminate" });
      expect(await log.resume("change", draft, options)).toMatchObject({ kind: "observe" });
      expect(resume).toHaveBeenCalledTimes(1);
    }
  });

  it("cannot expand the receipt read or the proposed effect", async () => {
    const { log, read, resume } = await setup();
    // @ts-expect-error The read tool produces ordinary data, not a receipt observation.
    await expect(log.resume("change", draft, { ...options, receipt: { tool: "read", keyArgument: "operation" } })).rejects.toThrow();
    // @ts-expect-error The wrong key argument is not in the declared reader.
    await expect(log.resume("change", draft, { ...options, receipt: { tool: "receipt", keyArgument: "extra" } })).rejects.toThrow();
    // @ts-expect-error A read cannot be resumed as a mutation.
    await expect(log.resume("read", { urn }, options)).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
    expect(resume).not.toHaveBeenCalled();
  });

  it("rechecks the reviewed row under the transaction and does not restore an erased row", async () => {
    for (const action of ["erase", "label", "lateErase"] as const) {
      const store = memoryStore();
      const { log, resume } = await setup(store);
      const update = () => {
        const [{ key, value, schedule }] = store.snapshotForTests() as [{ key: string; value: string; schedule: { queue: string; at: number } }];
        store.transaction((tx) => {
          if (action === "label") tx.put(key, JSON.stringify({ ...JSON.parse(value),
            untrusted: { ...label, tool: "other", since: now } }), schedule);
          else tx.delete(key);
        });
      };
      const permit = () => { if (action !== "lateErase") update(); return true; };
      resume.mockImplementationOnce(async () => { update(); return success({}); });
      expect(await log.resume("change", draft, { ...options, permit })).toMatchObject({
        kind: action === "label" ? "observe" : action === "lateErase" ? "discrepancy" : "unknown",
      });
      expect(resume).toHaveBeenCalledTimes(action === "lateErase" ? 1 : 0);
      expect(store.snapshotForTests()).toHaveLength(action === "label" ? 1 : 0);
    }
  });
});
