import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signWebhook, verifyWebhook } from "../src/webhooks.js";

const key = "whsec_fixture_only";
const body = '{ "txt": "cafe\u0301 🌊", "value": 13 }\n';
const now = 1_800_000_000;

describe("Events v1 delivery proof", () => {
  it("interoperates over the exact original UTF-8, including combining marks, whitespace and astral characters", async () => {
    for (const t of [0, now, Number.MAX_SAFE_INTEGER]) {
      const hex = createHmac("sha256", key).update(`${t}.${body}`, "utf8").digest("hex");
      const header = `t=${t},v1=${hex}`;
      expect(await signWebhook(key, body, t)).toBe(header);
      await expect(verifyWebhook(key, body, header, { nowSeconds: t, toleranceSeconds: 0 })).resolves.toBeUndefined();
      for (const changed of [body.normalize("NFC"), body.trimEnd(), "\uFEFF" + body, JSON.stringify(JSON.parse(body))]) {
        await expect(verifyWebhook(key, changed, header, { nowSeconds: t })).rejects.toThrow("bad signature");
      }
    }
  });

  it("enforces the symmetric window, including strict receiver clocks and both exact edges", async () => {
    for (const toleranceSeconds of [0, 1, 30, 300]) {
      for (const direction of [-1, 1]) {
        const edge = now + direction * toleranceSeconds;
        const options = { nowSeconds: now, toleranceSeconds };
        await expect(verifyWebhook(key, body, await signWebhook(key, body, edge), options)).resolves.toBeUndefined();
        await expect(verifyWebhook(key, body, await signWebhook(key, body, edge + direction), options)).rejects.toThrow("stale");
      }
    }
    await expect(verifyWebhook(key, body, await signWebhook(key, body, now + 301), { nowSeconds: now })).rejects.toThrow("stale");
  });

  it("accepts one canonical header and refuses ambiguous or imprecise fields", async () => {
    const header = await signWebhook(key, body, now);
    const tag = header.split(",")[1]!;
    for (const value of [undefined, null, "", " " + header, header + " ", header + "\n", header + "\r\n",
      `${header},${header}`, `${header},t=${now}`, `t=${now},${header}`, `${header},${tag}`,
      `${tag},t=${now}`, `ignored=1,${header}`, `${header},v2=unknown`, header + "=extra",
      `t=0${now},${tag}`, `t=+${now},${tag}`, `t=${now}.0,${tag}`, `t=18e8,${tag}`,
      `t=9007199254740992,${tag}`, `t=-1,${tag}`, header.slice(0, -1), header + "0",
      header.slice(0, -1) + "x", header.slice(0, -1) + "A", "a".repeat(8192)]) {
      await expect(verifyWebhook(key, body, value, { nowSeconds: now })).rejects.toThrow(/signature|time/);
    }
  });

  it("fails closed for invalid times or untrusted window values", async () => {
    const header = await signWebhook(key, body, now);
    for (const n of [NaN, Infinity, -Infinity, -1, 0.1, 2 ** 53, null, false, "300"] as number[]) {
      await expect(signWebhook(key, body, n)).rejects.toThrow("time");
      await expect(verifyWebhook(key, body, header, { nowSeconds: n })).rejects.toThrow("time");
      await expect(verifyWebhook(key, body, header, { nowSeconds: now, toleranceSeconds: n })).rejects.toThrow("time");
    }
    await expect(verifyWebhook(key, body, header, { nowSeconds: now, toleranceSeconds: 301 })).rejects.toThrow("tolerance");
  });

  it("does not silently replace invalid Unicode or accept blank key material", async () => {
    const valid = await signWebhook(key, "\uFFFD", now);
    await expect(verifyWebhook(key, "\uFFFD", valid, { nowSeconds: now })).resolves.toBeUndefined();
    for (const raw of ["\uD800", "\uDFFF", "a\uDBFFb", null, 7, {}] as string[]) {
      await expect(signWebhook(key, raw, now)).rejects.toThrow("invalid webhook text");
      await expect(verifyWebhook(key, raw, valid, { nowSeconds: now })).rejects.toThrow("invalid webhook text");
    }
    for (const secret of ["", "   ", "\uD800", null] as string[]) {
      await expect(signWebhook(secret, body, now)).rejects.toThrow("invalid webhook text");
      await expect(verifyWebhook(secret, body, valid, { nowSeconds: now })).rejects.toThrow("invalid webhook text");
    }
  });
});
