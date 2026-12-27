import { describe, expect, it } from "vitest";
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
    open({ store, issuer, jwks, orgId, agentId }) {
      expect(agentId).toBe(TEST_AGENT.id);
      expect(orgId).toBe(TEST_ORG.id);
      expect(issuer).toBe("https://local.admetos.invalid");
      return serveApp(app, {
        issuer, jwks,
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
