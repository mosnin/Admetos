// Compile the one protocol example against the selected installed consumer.
import assert from "node:assert/strict";
import { runBlocks } from "./sdk-guide-blocks.mjs";
await runBlocks("protocol", 1, async (output, library) => {
  const { admitStatus } = await output(0);
  const { memoryLimiter } = await library("@admetos/sdk/ratelimit");
  let now = 0;
  const limiter = memoryLimiter({ now: () => now });
  const agent = { orgId: "org_example", kind: "agent", id: "shared" };
  const person = { ...agent, kind: "person" };
  async function attempt(who, expected = 0) {
    const result = await admitStatus(limiter, who);
    if (!expected) return assert.equal(result, null);
    assert.equal(result.status, 429);
    assert.equal(result.headers.get("retry-after"), String(expected));
    assert.equal(result.headers.get("cache-control"), "no-store");
    assert.deepEqual(await result.json(), { error: "rate_limited", retryAfter: expected });
  }
  for (let i = 0; i < 17; i++) await attempt(agent);
  await attempt(agent, 4);
  for (let i = 0; i < 3; i++) await attempt(person);
  await attempt(person, 3);
  await attempt({ ...agent, orgId: "org_next" });
  now = 3000;
  await attempt(agent, 1);
  await attempt(person);
  await assert.rejects(
    admitStatus(
      {
        async take() {
          throw Error("unavailable");
        },
      },
      person
    ),
    /unavailable/
  );
  console.log(
    "Admitted 17 agent reads and three person reads before the shared wait. Verified refill and a second workspace."
  );
});
