import { describe, expect, it } from "vitest";
import {
  SCRUBBED,
  containsMcpAccessKey,
  scrubMcpAccessKeys,
  scrubToolOutput,
  isMcpAccessKey,
  SCRUB_MAX_DEPTH,
  SCRUB_MAX_INPUT,
  SCRUB_MAX_NEEDLE_CHARS,
  SCRUB_MAX_SECRET_LENGTH,
  SCRUB_MAX_SECRETS,
  SCRUB_TRUNCATED,
  ToolPolicyDeclaration,
  declarationTightens,
  effectiveDeclaration,
  knownSecrets,
  returnsCredential,
  scrubJson,
  scrubText,
  secretForms,
} from "../src/index.js";

// Obviously fake values, never real credentials.
const SECRET = "fake-secret>>>value???0123&=";
const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

describe("scrubbing known values (ADR 0075)", () => {
  const known = knownSecrets([SECRET]);

  it("redacts the exact value", () => {
    const r = scrubText(`here it is: ${SECRET}, keep it safe`, known);
    expect(r.value).toBe(`here it is: ${SCRUBBED}, keep it safe`);
    expect(r.count).toBe(1);
  });

  it("redacts the base64 forms: padded, unpadded and URL-safe", () => {
    const padded = b64(SECRET);
    expect(padded).toMatch(/[+/]/);
    const bare = padded.replace(/=+$/, "");
    const urlSafe = bare.replace(/\+/g, "-").replace(/\//g, "_");
    for (const form of [padded, bare, urlSafe]) {
      const r = scrubText(`x ${form} y`, known);
      expect(r.value).toBe(`x ${SCRUBBED} y`);
      expect(r.count).toBe(1);
    }
    expect(secretForms(SECRET)).toEqual(expect.arrayContaining([SECRET, padded, bare, urlSafe, encodeURIComponent(SECRET)]));
  });

  it("redacts the URL-encoded form", () => {
    const r = scrubText(`https://example.com/cb?token=${encodeURIComponent(SECRET)}&x=1`, known);
    expect(r.value).toBe(`https://example.com/cb?token=${SCRUBBED}&x=1`);
  });

  it("redacts every occurrence, and counts them", () => {
    const r = scrubText(`${SECRET}${SECRET} and ${SECRET}`, known);
    expect(r.value).toBe(`${SCRUBBED}${SCRUBBED} and ${SCRUBBED}`);
    expect(r.count).toBe(3);
  });

  it("ignores a secret shorter than twelve characters", () => {
    const short = knownSecrets(["abc12345678"]);
    expect(short.size).toBe(0);
    expect(scrubText("the code abc12345678 is fine", short)).toEqual({ value: "the code abc12345678 is fine", count: 0 });
  });

  it("ignores missing values and keeps at most the cap", () => {
    const many = Array.from({ length: SCRUB_MAX_SECRETS + 10 }, (_, i) => `fake-secret-number-${String(i).padStart(4, "0")}`);
    const k = knownSecrets([undefined, null, ...many]);
    expect(k.size).toBe(SCRUB_MAX_SECRETS);
    expect(scrubText(many[0]!, k).value).toBe(SCRUBBED);
    expect(scrubText(many[SCRUB_MAX_SECRETS + 5]!, k).value).toBe(many[SCRUB_MAX_SECRETS + 5]);
  });

  it("leaves text without secrets untouched", () => {
    expect(scrubText("Ship the release on Friday; the build is green.", known)).toEqual({ value: "Ship the release on Friday; the build is green.", count: 0 });
  });
});

describe("scrubbing credential shapes", () => {
  it("removes all personal MCP keys, including all-letter bodies and embedded values", () => {
    for (const body of ["Z".repeat(40), "7".repeat(40), "aBc4".repeat(10)]) {
      const key = "amk_" + body;
      expect(isMcpAccessKey(key)).toBe(true);
      expect(containsMcpAccessKey("before" + key + "after")).toBe(true);
      expect(scrubText(key)).toEqual({ value: SCRUBBED, count: 1 });
      expect(scrubMcpAccessKeys(key + " and " + key)).toEqual({ value: SCRUBBED + " and " + SCRUBBED, count: 2 });
      const object = { nested: [key, { [key]: "private", keep: "ordinary" }] };
      for (const minted of [false, true]) {
        const result = scrubToolOutput(object, knownSecrets([]), minted);
        expect(result).toEqual({ value: { nested: [SCRUBBED, { keep: "ordinary" }] }, count: 2 });
      }
    }
    expect(containsMcpAccessKey("amk_documentation")).toBe(false);
    expect(scrubText("amk_documentation").value).toBe("amk_documentation");
  });
  it("redacts a value with a credential prefix and a random body", () => {
    const r = scrubText("use sk_fake_0000000000000000abc and xoxb-0000-fake-0000-token here");
    expect(r.value).toBe(`use ${SCRUBBED} and ${SCRUBBED} here`);
    expect(r.count).toBe(2);
  });

  it("matches a prefix in any letter case, and after punctuation", () => {
    expect(scrubText("key=ADM_live_agent_FAKE00000000000000000000000000000000;").value).toBe(`key=${SCRUBBED};`);
  });

  it("does not redact identifiers that merely start like a prefix", () => {
    for (const text of ["read ds_config_value_for_the_dock", "the at_least_once_delivery_mode flag", "dc_1", "task_sk_value"]) {
      expect(scrubText(text).value).toBe(text);
    }
  });

  it("redacts a JWT", () => {
    const jwt = "eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.ZmFrZS1zaWduYXR1cmU";
    expect(scrubText(`token ${jwt} end`)).toEqual({ value: `token ${SCRUBBED} end`, count: 1 });
  });

  it("redacts a Bearer or Basic credential but keeps the scheme", () => {
    expect(scrubText("Authorization: Bearer fake0token0value0123").value).toBe(`Authorization: Bearer ${SCRUBBED}`);
    expect(scrubText("authorization: basic ZmFrZTpmYWtlMTIz").value).toBe(`authorization: basic ${SCRUBBED}`);
    expect(scrubText("Basic configuration first").value).toBe("Basic configuration first");
    expect(scrubText("Bearer ZmFrZXRva2VuZmFrZXRva2Vu").value).toBe(`Bearer ${SCRUBBED}`);
  });

  it("leaves emails alone: a message may name one on purpose", () => {
    expect(scrubText("write to ada@example.com").value).toBe("write to ada@example.com");
  });
});

describe("JSON", () => {
  it("keeps an own __proto__ key as an own property when a sibling is scrubbed", () => {
    const value = JSON.parse('{"__proto__":{"isError":true},"token":"sk_live_0123456789012345"}') as Record<string, unknown>;
    const r = scrubJson(value);
    expect(r.count).toBe(1);
    expect(Object.getPrototypeOf(r.value)).toBe(Object.prototype);
    expect((r.value as { isError?: unknown }).isError).toBeUndefined();
    expect(JSON.stringify(r.value)).toBe('{"__proto__":{"isError":true},"token":"[redacted]"}');
  });
});

describe("bounds", () => {
  it("reads at most SCRUB_MAX_INPUT characters and drops what it did not read", () => {
    const text = "a".repeat(SCRUB_MAX_INPUT) + SECRET;
    const r = scrubText(text, knownSecrets([SECRET]));
    expect(r.value.endsWith(SCRUB_TRUNCATED)).toBe(true);
    expect(r.value).not.toContain(SECRET);
    expect(r.count).toBe(1);
  });

  it("replaces a known value that crosses the cut instead of keeping its start", () => {
    const secret = "opaque!value#with$symbols%24";
    const text = " ".repeat(SCRUB_MAX_INPUT - secret.length + 1) + secret;
    const r = scrubText(text, knownSecrets([secret]));
    expect(r.value.endsWith(`${SCRUBBED}${SCRUB_TRUNCATED}`)).toBe(true);
    expect(r.value).not.toContain(secret.slice(0, 8));
  });

  it("drops a credential shape cut short at the limit", () => {
    const token = "sk_live_0123456789abcdefghij";
    const text = " ".repeat(SCRUB_MAX_INPUT - 12) + token;
    const r = scrubText(text);
    expect(r.value).not.toContain("sk_live");
    expect(r.value.endsWith(SCRUB_TRUNCATED)).toBe(true);
  });

  it("shares the cut rule with JSON values", () => {
    const secret = "opaque!value#with$symbols%24";
    const value = { a: " ".repeat(SCRUB_MAX_INPUT - 5), b: secret };
    const r = scrubJson(value, knownSecrets([secret]));
    expect(JSON.stringify(r.value)).not.toContain(secret.slice(0, 5));
  });

  it("scans large input with many secrets in linear time", () => {
    const secrets = Array.from({ length: SCRUB_MAX_SECRETS }, (_, i) => `fake-secret-number-${String(i).padStart(4, "0")}`);
    const filler = "lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(30_000);
    const text = `${filler}${secrets[200]}${filler}`;
    const started = performance.now();
    const r = scrubText(text, knownSecrets(secrets));
    expect(performance.now() - started).toBeLessThan(3000);
    expect(r.count).toBe(1);
    expect(r.value).not.toContain(secrets[200]);
  });

  it("is not slowed by secrets that share a long prefix with the text", () => {
    // Each value shares 8,000 characters with the text; a matcher that compares every candidate from every
    // position does billions of comparisons here.
    const four = Array.from({ length: 4 }, (_, i) => `${"a".repeat(8_000)}${i}`);
    let started = performance.now();
    let r = scrubText("a".repeat(20_000), knownSecrets(four));
    expect(performance.now() - started).toBeLessThan(1000);
    expect(r.count).toBe(0);
    const many = Array.from({ length: 64 }, (_, i) => `${"a".repeat(7_000)}${String(i).padStart(2, "0")}`);
    started = performance.now();
    r = scrubText(`${"a".repeat(100_000)}${many[0]}`, knownSecrets(many));
    expect(performance.now() - started).toBeLessThan(2000);
    expect(r.count).toBe(1);
    expect(r.value.endsWith(SCRUBBED)).toBe(true);
    expect(r.value).not.toContain(many[0]);
  });

  it("ignores values once their forms pass SCRUB_MAX_NEEDLE_CHARS, keeping the ones before", () => {
    const big = Array.from({ length: 64 }, (_, i) => `${String(i).padStart(4, "0")}${"x".repeat(SCRUB_MAX_SECRET_LENGTH - 4)}`);
    const k = knownSecrets(big);
    expect(k.size).toBeGreaterThan(0);
    expect(k.size).toBeLessThan(64);
    expect(scrubText(big[0]!, k).value).toBe(SCRUBBED);
    expect(scrubText(big[63]!, k).value).toBe(big[63]);
    expect(SCRUB_MAX_NEEDLE_CHARS).toBeGreaterThan(SCRUB_MAX_SECRET_LENGTH * 5);
  });

  it("always has room for one value of the longest length, in any script", () => {
    const wide = "\u{1F511}".repeat(SCRUB_MAX_SECRET_LENGTH / 2);
    const k = knownSecrets([wide]);
    expect(k.size).toBe(1);
    expect(scrubText(`x ${wide} y`, k).value).toBe(`x ${SCRUBBED} y`);
  });

  it("keeps memory bounded while it builds the matcher for values with many distinct prefixes", () => {
    let seed = 7;
    const printable = () => String.fromCharCode(33 + ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 94));
    const values = Array.from({ length: 64 }, () => Array.from({ length: SCRUB_MAX_SECRET_LENGTH }, printable).join(""));
    // Typed arrays live outside the JS heap, so both are counted.
    const used = () => process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers;
    const before = used();
    const k = knownSecrets(values);
    const grew = used() - before;
    expect(k.size).toBeGreaterThan(0);
    expect(grew).toBeLessThan(48 * 1024 * 1024);
    expect(scrubText(values[0]!, k).value).toBe(SCRUBBED);
  });

  it("keeps memory bounded when a value matches at every position", () => {
    const k = knownSecrets(["a".repeat(12)]);
    const before = process.memoryUsage().heapUsed;
    const out = scrubText("a".repeat(SCRUB_MAX_INPUT), k);
    const grew = process.memoryUsage().heapUsed - before;
    expect(out.value).toBe(SCRUBBED);
    expect(out.count).toBe(1);
    expect(grew).toBeLessThan(64 * 1024 * 1024);
  });

  it("replaces overlapping values once, and a value inside another", () => {
    const outer = "fake-outer-0123-fake-inner-4567";
    const inner = "fake-inner-4567";
    const r = scrubText(`x ${outer} y ${inner} z`, knownSecrets([inner, outer]));
    expect(r.value).toBe(`x ${SCRUBBED} y ${SCRUBBED} z`);
    expect(r.count).toBe(2);
    const a = "fake-left-0123456";
    const b = "0123456-fake-right";
    const both = scrubText("fake-left-0123456-fake-right", knownSecrets([a, b]));
    expect(both.value).toBe(SCRUBBED);
    expect(both.count).toBe(1);
  });

  it("is not slowed by text built to make the patterns backtrack", () => {
    const hostile = `${"sk_".repeat(100_000)}${"eyJ".repeat(100_000)}${"Bearer ".repeat(50_000)}`;
    const started = performance.now();
    scrubText(hostile);
    expect(performance.now() - started).toBeLessThan(3000);
  });
});

describe("scrubbing JSON", () => {
  it("scrubs every string, keeps keys and other values, and returns the same value when nothing changed", () => {
    const clean = { a: [1, true, null, "ok"], b: { c: "fine" } };
    expect(scrubJson(clean).value).toBe(clean);
    const r = scrubJson({ content: [{ type: "text", text: `got ${SECRET}` }], structuredContent: { token: SECRET, n: 2 } }, knownSecrets([SECRET]));
    expect(r.value).toEqual({ content: [{ type: "text", text: `got ${SCRUBBED}` }], structuredContent: { token: SCRUBBED, n: 2 } });
    expect(r.count).toBe(2);
  });

  it("replaces what is nested deeper than it walks", () => {
    let deep: unknown = SECRET;
    for (let i = 0; i < SCRUB_MAX_DEPTH + 5; i++) deep = [deep];
    const r = scrubJson(deep, knownSecrets([SECRET]));
    expect(JSON.stringify(r.value)).not.toContain(SECRET);
    expect(r.count).toBe(1);
  });
});

describe("a tool declared to return a credential", () => {
  const base = ToolPolicyDeclaration.parse({ name: "pay", effect: "external", areas: ["billing"] });
  const declared = ToolPolicyDeclaration.parse({ ...base, credential: true });

  it("is exempt only when its declaration says so", () => {
    expect(returnsCredential(declared)).toBe(true);
    expect(returnsCredential(base)).toBe(false);
    expect(returnsCredential(undefined)).toBe(false);
    expect(ToolPolicyDeclaration.safeParse({ ...base, credential: false }).success).toBe(false);
  });

  it("starting to return one loosens a pinned tool, and the pin keeps scrubbing until it is approved", () => {
    expect(declarationTightens(base, declared)).toBe(false);
    expect(declarationTightens(declared, base)).toBe(true);
    expect(returnsCredential(effectiveDeclaration(base, declared))).toBe(false);
    expect(returnsCredential(effectiveDeclaration(declared, base))).toBe(false);
    expect(returnsCredential(effectiveDeclaration(declared, declared))).toBe(true);
  });
});
