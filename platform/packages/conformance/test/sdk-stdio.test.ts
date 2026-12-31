import { describe, expect, it } from "vitest";
import { mcp20260728 } from "@admetos/sdk/mcp";
import { serveApp } from "@admetos/sdk/app";
import { serveStdioAgent, type StdioAgentOptions } from "../src/stdio.js";
import { app, urn } from "./sdk-fixture.js";
import { TEST_AGENT, TEST_ORG } from "../src/issuer.js";

const frame = (method: string, id?: number | string, params?: unknown) =>
  JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
const init = (id: number | string = 0, protocolVersion = "2025-11-25") => frame("initialize", id, {
  protocolVersion, clientInfo: { name: "test", version: "1" }, capabilities: {},
});
const ready = frame("notifications/initialized");
const begin = init() + ready;
const title = "Wärme · 水 🌅\nsecond line";
const change = { name: "change", arguments: { urn, version: 0, title, requestId: "operation-1" } };
const save = (id?: number | string) => frame("tools/call", id, change);
const read = (id: number | string, name = "read") => frame("tools/call", id, { name, arguments: { urn } });
const listing = frame("tools/list", 1);
const bytes = (s: string) => new TextEncoder().encode(s);
async function* from(...chunks: (string | Uint8Array)[]) {
  for (const value of chunks) yield typeof value === "string" ? bytes(value) : value;
}
function fixture(edit = false) {
  const seen: string[] = [];
  let allowed = true;
  const options: StdioAgentOptions = {
    app, scopes: edit ? ["context:read", "context:write"] : ["context:read"],
    instructions: "Local data only.",
    open({ store, issuer, jwks, orgId, agentId, mcp }) {
      expect(agentId).toBe(TEST_AGENT.id);
      expect(orgId).toBe(TEST_ORG.id);
      expect(issuer).toBe("https://local.admetos.invalid");
      return serveApp(app, {
        issuer, jwks, mcp,
        authorize: ({ principal }) => allowed && principal.kind === "agent" && principal.id === agentId &&
          principal.org.id === orgId ? { installationId: "one", revision: 1 } : null,
        handlers: {
          read: () => {
            seen.push("read");
            return { title: store.transaction(tx => tx.get("title")) ?? "empty" };
          },
          change: (_ctx, input) => {
            seen.push(input.title);
            store.transaction(tx => tx.put("title", input.title));
            return { version: 1 };
          },
          write: () => { throw new Error("private failure"); },
          private: () => { throw new Error("not for agents"); },
          remove: () => { throw new Error("not supported"); },
        },
      });
    },
  };
  return { options, seen, revoke: () => { allowed = false; } };
}

async function run(options: StdioAgentOptions, input: AsyncIterable<Uint8Array>) {
  const replies: string[] = [];
  await serveStdioAgent(options, { input, write(line) { replies.push(line); } });
  for (const line of replies) {
    expect(line).toMatch(/^[^\r\n]+\n$/);
    expect(line).not.toMatch(/Bearer |eyJ[A-Za-z0-9_-]+\.eyJ|private failure|local\.admetos\.invalid/);
  }
  return replies.map(line => JSON.parse(line));
}

describe("a local stdio agent process", () => {
  it("ignores notifications and replies and admits tools only after both initialization messages", async () => {
    const { options, seen } = fixture(true);
    const responses = await run(options, from(ready, save(2), frame("initialize", 3), init(), save(4),
      frame("notifications/initialized", undefined, "invalid"), save(5), ready,
      save(), '{"id":1,"jsonrpc":"2.0","result":{}}\n', init(6),
      frame("unrecognized", 7), save(8), save(8), read("8"), read(9, "private")));
    expect(responses.map(r => [r.id, r.error?.code ?? 0])).toEqual([
      [2,-32000], [3,-32602], [0,0], [4,-32000], [5,-32000], [6,-32600], [7,-32601],
      [8,0], [8,-32600], ["8",0], [9,-32602],
    ]);
    expect(responses[2].result.instructions).toBe("Local data only.");
    expect(responses[9].result.structuredContent.title).toBe(title);
    expect(seen).toEqual([title, "read"]);
  });

  it("uses a fresh store per session, checks access on each call and fixes scopes before dispatch", async () => {
    const { options, revoke, seen } = fixture();
    const input = (async function* () {
      yield bytes(begin + listing);
      // Changing the host configuration after opening cannot elevate the session.
      options.scopes = ["context:read", "context:write"];
      yield bytes(save(2) + read(3));
      revoke();
      yield bytes(read(4));
    })();
    const replies = await run(options, input);
    expect(replies[1].result.tools.map((t: { name: string }) => t.name)).toEqual(["read"]);
    expect(replies[2].error.code).toBe(-32602);
    expect(replies[3].result.structuredContent.title).toBe("empty");
    expect(replies[4].error.code).toBe(-32603);
    expect(seen).toEqual(["read"]);
    const writer = fixture(true);
    await run(writer.options, from(begin + save(1)));
    expect((await run(writer.options, from(begin + read(1))))[1].result.structuredContent.title).toBe("empty");
  });

  it.each(["2025-03-26", "2025-06-18", "2025-11-25", "future"])("negotiates %s", async version => {
    const { options } = fixture();
    const result = await run(options, from(init(0, version) + ready + listing));
    expect(result[0].result.protocolVersion).toBe(version === "future" ? "2025-06-18" : version);
    expect(result[1].result.tools).toHaveLength(1);
  });

  it("treats a Unicode stream the same in one chunk, single bytes and mixed packets", async () => {
    const body = bytes((begin + save(1) + read(2)).replaceAll("\n", "\r\n"));
    const reference = await run(fixture(true).options, from(body));
    expect(reference[2].result.structuredContent).toEqual({ title });
    for (const width of [1, 2, 3, 5, 7, 16, 43, 101, 257]) {
      const { options, seen } = fixture(true);
      async function* split() {
        for (let i = 0; i < body.length; i += width) yield body.subarray(i, i + width);
      }
      expect(await run(options, split())).toEqual(reference);
      expect(seen).toEqual([title, "read"]);
    }
  });

  it("skips oversized, undecodable and truncated records without releasing a hidden suffix", async () => {
    const { options, seen } = fixture(true);
    const limit = 256 * 1024;
    const padded = (id: number, size: number) => {
      const source = save(id).trimEnd();
      return source + " ".repeat(size - bytes(source).byteLength);
    };
    const exact = padded(1, limit) + "\r\n";
    expect(bytes(exact).byteLength).toBe(limit + 2);
    const replies = await run(options, from(
      begin, exact.slice(0, -1), "\n", padded(2, limit + 1), "\n",
      new Uint8Array(limit * 3), save(3), new Uint8Array([0xc3]), save(4),
      "{\n[]\n", '{"jsonrpc":"2.0","id":false,"method":"ping"}\n', read(5), save(6).trimEnd(),
    ));
    expect(replies.map(r => r.error?.code ?? 0)).toEqual([0,0,-32700,-32700,-32700,-32700,-32600,-32600,0]);
    expect(seen).toEqual([title, "read"]);
  });

  it("waits for output before consuming another frame and stops on a closed sink", async () => {
    const { options, seen } = fixture(true);
    let count = 0;
    const input = (async function* () {
      yield bytes(begin);
      expect(count).toBe(1);
      yield bytes(save(1) + save(2));
      throw new Error("unexpected read");
    })();
    await expect(serveStdioAgent(options, { input, async write() {
      await Promise.resolve();
      if (++count === 2) throw new Error("closed sink");
    } })).rejects.toThrow("closed sink");
    expect(count).toBe(2);
    expect(seen).toEqual([title]);
  });

  it("reports a lost or malformed reply without another dispatch or hidden output", async () => {
    for (const failure of [
      () => Response.json({ jsonrpc: "2.0", id: "wrong", result: {} }),
      () => Response.json({ jsonrpc: "2.0", id: 2, result: {}, error: {} }),
      () => Response.json({ jsonrpc: "2.0", id: 2, result: { value: "x".repeat(1024 * 1024) } }),
      () => { throw new Error("private failure"); },
      () => new Response("{"),
    ]) {
      const { options, seen } = fixture(true);
      const open = options.open;
      options.open = host => {
        const app = open(host);
        let requests = 0;
        return { async fetch(req) {
          const reply = await app.fetch(req);
          return ++requests === 2 ? failure() : reply;
        } };
      };
      const result = await run(options, from(begin + save(2) + read(3)));
      expect(result[1].error).toMatchObject({ code: -32603, message: expect.stringContaining("may have committed") });
      expect(result[2].result.structuredContent.title).toBe(title);
      expect(seen).toEqual([title, "read"]);
    }
  });

  it("caps tracked ids and refuses unconfigured scope or instruction data", async () => {
    const { options } = fixture();
    const invalid = [[], ["context:read", "context:read"], ["org:admin"]] as const;
    for (const scopes of invalid) await expect(run({ ...options, scopes }, from())).rejects.toThrow(/scopes/);
    await expect(run({ ...options, instructions: "π".repeat(2049) }, from())).rejects.toThrow(/instructions/);
    const body = Array.from({ length: 4096 }, (_, i) => read(i)).join("") + init(4096);
    const last = (await run(options, from(body))).at(-1);
    expect(last.error.message).toMatch(/session limit/);
  });
});

describe("per-request calls over stdio", () => {
  const _meta = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  const write = (id: number) => frame("tools/call", id, { ...change, _meta });
  const lookup = (id: number) => frame("tools/call", id, { name: "read", arguments: { urn }, _meta });
  const cancel = (requestId: number) => frame("notifications/cancelled", undefined, { requestId });
  const modern = () => {
    const ctx = fixture(true);
    ctx.options.mcp = mcp20260728;
    return ctx;
  };

  it("omits unreadable ids on the opted-in stream", async () => {
    const { options, seen } = modern();
    const replies = await run(options, from("{\nnull\n[]\n", frame("tools/call", 1.5, { ...change, _meta }), lookup(0)));
    expect(replies.map(r => r.error?.code)).toEqual([-32700, -32600, -32600, -32600, undefined]);
    for (const r of replies.slice(0, 4)) expect(r).not.toHaveProperty("id");
    expect(replies[4].id).toBe(0);
    expect(seen).toEqual(["read"]);
  });

  it("uses per-request metadata without changing legacy session state", async () => {
    const { options, seen } = modern();
    const results = await run(options, from(
      lookup(1), frame("server/discover", 2, { _meta }), read(3), init(4), ready, read(5), write(6),
    ));
    expect(results.map(r => r.id)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(results[0].result).toMatchObject({ resultType: "complete", structuredContent: { title: "empty" } });
    expect(results[1].result).toMatchObject({ resultType: "complete", ttlMs: 0, cacheScope: "private", instructions: options.instructions });
    expect(results[2].error.code).toBe(-32000);
    expect(results[3].result.protocolVersion).toBe("2025-11-25");
    expect(results[4].result).not.toHaveProperty("resultType");
    expect(results[5].result.resultType).toBe("complete");
    expect(seen).toEqual(["read", "read", title]);
  });

  it.each(["before", "after"])("cancels the active call %s commit and skips another queued call", async at => {
    const { options, seen } = modern();
    const open = options.open;
    let arrived!: () => void;
    const started = new Promise<void>(resolve => { arrived = resolve; });
    options.open = host => {
      const app = open(host);
      let first = true;
      return { async fetch(req) {
        if (!first) return app.fetch(req);
        first = false;
        const result = at === "after" ? await app.fetch(req) : undefined;
        const aborted = new Promise<void>(resolve => req.signal.addEventListener("abort", () => resolve(), { once: true }));
        arrived();
        await aborted;
        return result ?? new Response(null, { status: 504 });
      } };
    };
    async function* input() {
      yield bytes(write(1));
      await started;
      yield bytes(write(2) + cancel(2) + cancel(1) + lookup(3));
    }
    const results = await run(options, input());
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ id: 3, result: { structuredContent: { title: at === "after" ? title : "empty" } } });
    expect(seen).toEqual(at === "after" ? [title, "read"] : ["read"]);
  });

  it("keeps lookahead bounded and stops dispatch if stdout fails", async () => {
    const { options, seen } = modern();
    let pulled = 0;
    async function* input() {
      for (let i = 1; i <= 200; i++) { pulled++; yield bytes(write(i)); }
    }
    await expect(serveStdioAgent(options, {
      input: input(), write() { throw new Error("closed output"); },
    })).rejects.toThrow("closed output");
    expect(pulled).toBeLessThanOrEqual(9);
    expect(seen).toEqual([title]);
  });

  it("distinguishes a pending id from a completed one and requires a new envelope each time", async () => {
    const { options, seen } = modern();
    const twice = await run(options, from(write(3) + write(3)));
    expect(twice[0].result.structuredContent).toEqual({ version: 1 });
    expect(twice[1].error.code).toBe(-32600);
    expect(seen).toEqual([title]);
    let release!: () => void;
    const first = new Promise<void>(resolve => { release = resolve; });
    async function* serial() { yield bytes(lookup(4)); await first; yield bytes(lookup(4)); }
    const responses: string[] = [];
    await serveStdioAgent(options, { input: serial(), write(line) { responses.push(line); release(); } });
    expect(responses.map(s => JSON.parse(s).result.resultType)).toEqual(["complete", "complete"]);
    expect(seen).toEqual([title, "read", "read"]);
  });

  it("rejects unsupported revisions, missing capabilities and unknown methods before any tool dispatch", async () => {
    const { options, seen } = modern();
    const reports = await run(options, from(
      frame("tools/call", 1, { ...change, _meta: { ..._meta, "io.modelcontextprotocol/protocolVersion": "future" } }),
      frame("tools/call", 2, { ...change, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } }),
      frame("initialize", 3, { _meta }), frame("ping", 4, { _meta }),
    ));
    expect(reports.map(r => r.error.code)).toEqual([-32022, -32602, -32601, -32601]);
    expect(reports[0].error.data.supported).toContain("2026-07-28");
    expect(seen).toEqual([]);
  });
});
