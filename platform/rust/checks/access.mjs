// The control process may only name a local handle and one of two fixtures.
// All bearer tokens, subscription secrets and test keys remain inside Rust.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { exerciseChannel } from "./companion/index.mjs";
import { notes } from "./dist/contract.js";

for (const channel of ["person", "agent"]) {
  const child = spawn("/field-notes-host", ["--review-" + channel], { stdio: ["pipe", "pipe", "ignore"] });
  const stopped = once(child, "close");
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity, terminal: false });
  const replies = lines[Symbol.asyncIterator]();
  async function send(key) {
    assert.match(key, /^[a-z ]{1,96}$/);
    child.stdin.write(key + "\n");
    const next = await replies.next();
    assert(!next.done && next.value.length < 65536);
    return JSON.parse(next.value);
  }
  const scenario = {
    capability: "read-write", native: "absent",
    async open({ signal }) {
      const info = await send("info");
      signal.addEventListener("abort", () => child.kill("SIGKILL"), { once: true });
      return {
        ...info, original: "original", peer: "peer", native: null,
        records: () => send("records"),
        attempt: (id, scope) => send("attempt " + id + " " + scope),
        async available(status) {
          assert.equal(await send(status ? "available" : "unavailable"), null);
        },
        deliver: step => send("deliver " + step),
        reconnect: () => send("reconnect"),
        reinstall: () => send("reinstall"),
        issue: () => send("issue"),
        async close() {
          assert.equal(await send("close"), null);
          child.stdin.end();
          assert.deepEqual(await stopped, [0, null]);
        },
      };
    }
  };
  try {
    const result = await exerciseChannel(notes.manifest.id, channel, scenario, {
      environment: "isolated-test", timeoutMs: 240_000
    });
    const { observations, ...status } = result;
    console.log(JSON.stringify({ ...status, samples: observations.length, runtime: process.version }));
    assert.equal(result.scope, "channel");
    assert.equal(result.outcome, "passed");
    assert.equal(observations.length, 50);
    assert.equal(new Set(observations.map(row => row.phase)).size, 11);
    assert(observations.every(row => row.channel === channel && row.outcome === "matched"));
  } finally {
    lines.close();
    if (child.exitCode === null) child.kill("SIGKILL");
    await stopped;
  }
}
