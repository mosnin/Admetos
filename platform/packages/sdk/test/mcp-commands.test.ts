import { describe, expect, it } from "vitest";
import {
  checkMcpCommandAddress, checkMcpCommandInput, d1McpCommands, postgresMcpCommands, prunePostgresMcpCommands,
} from "../src/mcp-commands.js";

const operation = "sha256:" + "0".repeat(64);
const input = "sha256:" + "1".repeat(64);
const org = "O'Brien – 北京";

describe("shared command storage boundary", () => {
  it("accepts exact Unicode and preserves the full database key", () => {
    for (const id of ["org", org, "x".repeat(512), "🚀".repeat(128)]) checkMcpCommandAddress(operation, id);
    for (const id of ["", "a\0b", "\ud800", "\udc00", "🚀".repeat(129), "x".repeat(513)]) {
      expect(() => checkMcpCommandAddress(operation, id)).toThrow();
    }
    for (const d of [operation.toUpperCase(), operation.slice(1), input + "\n", "sha256:", "other", ""]) {
      expect(() => checkMcpCommandInput(d)).toThrow();
      expect(() => checkMcpCommandAddress(d, org)).toThrow();
    }
    for (const v of [[], [operation], null, 0]) expect(() => checkMcpCommandInput(v)).toThrow();
  });

  it("declines invalid data before any driver call", async () => {
    let calls = 0;
    const fail = () => { calls++; throw Error(); };
    for (const db of [postgresMcpCommands(fail), d1McpCommands({ prepare: fail })]) {
      await expect(db.observe(operation, "")).rejects.toThrow("identity");
      await expect(db.reserve("key", input, org)).rejects.toThrow("identity");
      await expect(db.reserve(operation, "input", org)).rejects.toThrow("digest");
      await expect(db.complete(operation, input, "a\0b")).rejects.toThrow("identity");
      await expect(db.complete(operation, "key", org)).rejects.toThrow("digest");
    }
    expect(calls).toBe(0);
  });

  it("declines an invalid D1 row and a mismatched mutation acknowledgement", async () => {
    const open = (row: unknown) => d1McpCommands({
      prepare: () => ({ bind: () => ({ first: async <T>() => row as T }) }),
    });
    for (const row of [{ input_digest: "key", completed_at: null }, { input_digest: input, completed_at: 0 },
      { input_digest: input, completed_at: 1.1 }, { input_digest: input }, { operation: input }]) {
      const db = open(row);
      await expect(db.observe(operation, org)).rejects.toThrow();
      await expect(db.reserve(operation, input, org)).rejects.toThrow();
      await expect(db.complete(operation, input, org)).rejects.toThrow();
    }
  });
});

describe("PostgreSQL primary acknowledgements", () => {
  it("binds parameters, reads a fresh snapshot after a duplicate and never starts on a miss", async () => {
    const calls: string[][] = [];
    const db = postgresMcpCommands(async (statement, values) => {
      for (const part of [org, input, operation]) expect(statement).not.toContain(part);
      calls.push(values);
      return [];
    });
    expect(await db.reserve(operation, input, org)).toBe("conflict");
    expect(calls).toEqual([[org, operation, input], [org, operation]]);
    await expect(db.complete(operation, input, org)).rejects.toThrow("not recorded");
    expect(calls[2]).toEqual([org, operation, input]);
    expect(await db.observe(operation, org)).toEqual({ operation, state: "absent" });
  });

  it("requires exactly one correctly shaped receipt before allowing an effect", async () => {
    for (const rows of [[{ operation: input }], [{ operation }, { operation }], [null], ["ok"], [[]], [{}]]) {
      const db = postgresMcpCommands(async () => rows);
      await expect(db.reserve(operation, input, org)).rejects.toThrow();
      await expect(db.complete(operation, input, org)).rejects.toThrow();
    }
    for (const row of [{ input_digest: "x", completed: false }, { input_digest: input, completed: "f" },
      { input_digest: input }, null, "unknown"]) {
      const db = postgresMcpCommands(async text => text.startsWith("insert") ? [] : [row]);
      await expect(db.observe(operation, org)).rejects.toThrow();
      await expect(db.reserve(operation, input, org)).rejects.toThrow();
    }
    await expect(prunePostgresMcpCommands(async () => Array(1001))).rejects.toThrow();
  });

  it("never replays a claim or an acknowledgement when the driver loses a committed reply", async () => {
    let row: { input_digest: string; completed: boolean } | undefined;
    let sent = 0;
    const db = postgresMcpCommands(async (statement, [, , digest]) => {
      if (statement.startsWith("select")) return row ? [{ ...row }] : [];
      sent++;
      if (statement.startsWith("insert")) {
        if (row) return [];
        row = { input_digest: digest!, completed: false };
      } else if (row && !row.completed && row.input_digest === digest) row.completed = true;
      else return [];
      throw Error("driver disconnected");
    });
    await expect(db.reserve(operation, input, org)).rejects.toThrow("disconnected");
    expect(sent).toBe(1);
    expect(await db.observe(operation, org)).toEqual({ operation, state: "submitted", digest: input });
    expect(await db.reserve(operation, input, org)).toBe("submitted");
    expect(await db.reserve(operation, operation, org)).toBe("conflict");
    await expect(db.complete(operation, input, org)).rejects.toThrow("disconnected");
    expect(sent).toBe(4);
    expect(await db.observe(operation, org)).toEqual({ operation, state: "complete", digest: input });
    expect(await db.reserve(operation, input, org)).toBe("complete");
    await expect(db.complete(operation, input, org)).rejects.toThrow("not recorded");
  });

  it("does not retry a failed driver request before commit", async () => {
    let attempts = 0;
    const db = postgresMcpCommands(async () => { attempts++; throw Error("unavailable"); });
    await expect(db.reserve(operation, input, org)).rejects.toThrow("unavailable");
    expect(attempts).toBe(1);
    await expect(db.observe(operation, org)).rejects.toThrow("unavailable");
    expect(attempts).toBe(2);
  });
});
