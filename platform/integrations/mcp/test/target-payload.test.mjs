import assert from "node:assert/strict";
import { test } from "node:test";
import { readPayload } from "../target/payload.mjs";

test("a target payload accepts every byte boundary and counts wire bytes", async () => {
  const sample = { tool: "find", description: "δοκιμή 📖 café", schema: { data: ["中"] } };
  const bytes = Buffer.from(JSON.stringify(sample));
  for (let split = 0; split <= bytes.length; split++) {
    const chunks = [bytes.subarray(0, split), bytes.subarray(split)];
    assert.deepEqual(await readPayload(bytes.length, chunks), sample);
    await assert.rejects(readPayload(bytes.length - 1, chunks));
  }
  assert.deepEqual(await readPayload(bytes.length, Array.from(bytes, b => Uint8Array.of(b))), sample);
});

test("a target payload stops at its cap and never treats a valid prefix as completion", async () => {
  let pulled = 0;
  let closed = false;
  async function* oversized() {
    try {
      for (const body of ["{}", " ", " "]) {
        pulled++;
        yield Buffer.from(body);
      }
    } finally {
      closed = true;
    }
  }
  await assert.rejects(readPayload(2, oversized()));
  assert.equal(pulled, 2);
  assert.equal(closed, true);
  async function* broken() {
    yield Buffer.from("{}");
    throw Error("source interrupted");
  }
  await assert.rejects(readPayload(3, broken()), /source interrupted/);
  for (const limit of [0, -1, 1.1, Infinity, NaN]) await assert.rejects(readPayload(limit, [Buffer.from("{}")]));
  for (const chunks of [
    [], ["{}"], [Buffer.from("\ufeff{}")], [Buffer.from("{")], [Buffer.from("{}"), Buffer.from("{}")],
    [Buffer.from([34, 0xff, 34])], [Buffer.from([34, 0xc0]), Buffer.from([0xaf, 34])],
    [Buffer.from("{}"), Buffer.from([0xe2, 0x82])],
  ]) await assert.rejects(readPayload(64, chunks));
});
