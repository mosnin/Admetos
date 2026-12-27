import { expect, it } from "vitest";
import { sql } from "kysely";
import { exportJWK, generateKeyPair } from "jose";
import { setup } from "./helpers.js";
import { readPrincipalState } from "../src/mcp-boundaries.js";
import { SigningKeyChanged, signingKeyHint } from "../src/mcp-public-key.js";

async function fixture(kid = "local") {
  const { publicKey } = await generateKeyPair("ES256");
  const { x, y } = await exportJWK(publicKey);
  const published = { kty: "EC", alg: "ES256", crv: "P-256", x: x!, y: y!, kid };
  return { published, raw: { kty: "EC", crv: "P-256", x: x!, y: y! } };
}

it("keeps a single public key, separate confirmations per call and no authority past the lifetime", async () => {
  const one = await fixture();
  const two = await fixture("next");
  let time = 10;
  const hints = signingKeyHint(() => time);
  for (const keys of [
    [], [one.published, one.published], [two.published],
    ...[{ extra: true }, { use: "sig" }, { alg: "other" }, { crv: "" }, { kty: "" }, { x: "" }, { y: "" }]
      .map(change => [{ ...one.published, ...change }]),
  ]) {
    hints.remember({ keys }, "local");
    expect(hints.next()).toBeUndefined();
  }
  hints.remember({ keys: [one.published, two.published] }, "local");
  const a = hints.next()!, b = hints.next()!;
  expect(a.kid).toBe("local");
  a.check.check(JSON.stringify(one.raw));
  expect(a.check.matched).toBe(true);
  expect(b.check.matched).toBe(false);
  for (const v of [undefined, "{", null, "null", "[]", " ".repeat(600) + JSON.stringify(one.raw)]) {
    expect(() => a.check.check(v)).toThrow(SigningKeyChanged);
    expect(a.check.matched).toBe(false);
  }
  hints.remember({ keys: [two.published] }, "next");
  a.discard();
  expect(hints.next()?.kid).toBe("next");
  time += 59_999;
  expect(hints.next()).toBeTruthy();
  time++;
  expect(hints.next()).toBeUndefined();
  hints.remember({ keys: [two.published] }, "next");
  hints.next()!.discard();
  expect(hints.next()).toBeUndefined();
});

it("accepts the exact current public projection only inside a unique principal snapshot", async () => {
  const { auth, sqlite } = await setup();
  try {
    const { published, raw } = await fixture();
    const another = await fixture("other");
    const hints = signingKeyHint();
    hints.remember({ keys: [published] }, published.kid);
    const install = sqlite.prepare(`insert into jwks (id,"publicKey","privateKey","createdAt","expiresAt",alg,crv)
      values (?,?,'unused',0,?,?,?)`);
    const axes = ["principal", "id", "active", "algorithm", "curve", "type", "publicCurve", "x", "y", "fields"];
    const outcomes = [];
    for (let mask = 0; mask < 2 ** axes.length; mask++) {
      const same = (i: number) => (mask & (1 << i)) !== 0;
      const key = {
        y: same(8) ? raw.y : another.raw.y, x: same(7) ? raw.x : another.raw.x,
        crv: same(6) ? raw.crv : "", kty: same(5) ? raw.kty : "",
        ...(same(9) ? {} : { extra: true }),
      };
      sqlite.exec("delete from jwks");
      install.run(same(1) ? published.kid : "other", JSON.stringify(key),
        same(2) ? null : 0, same(3) ? published.alg : "", same(4) ? published.crv : "");
      const { check } = hints.next()!;
      let confirmed = false;
      try {
        const query = sql<{ id: string }>`select 'actor' as id where ${same(0) ? 1 : 0}=1`;
        const result = await readPrincipalState(auth.security.db, query, "test", { kind: "agent", agentId: "test-agent" }, undefined, check);
        if (result) {
          expect(result.identity).not.toHaveProperty("mcpPublicKey");
          confirmed = check.matched;
        }
      } catch (error) {
        if (!(error instanceof SigningKeyChanged)) throw error;
      }
      outcomes.push(Number(confirmed));
    }
    expect(outcomes).toEqual([...Array(2 ** axes.length - 1).fill(0), 1]);
    if (process.env.MCP_EVIDENCE === "1") console.log("MCP_ISSUER_GUARD " + JSON.stringify({ axes, outcomes }));
  } finally { sqlite.close(); }
}, 30_000);
