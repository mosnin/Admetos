// Adapted from Atrium (Apache-2.0), mosnin/agentic-dataroom@aec71af — modified for Candor
/**
 * The ported core's own tests. Cases for modules Candor does not take
 * (forms, policy, analytics, the tool registry, the planner, passwords) are
 * dropped; link-access cases become grant cases; the audit-chain case runs
 * on Candor's entry shape. Atrium's defects are tested in log.test.ts and
 * crypto.test.ts.
 */
import { describe, expect, it } from "vitest";
import { checkGrant, domainRulesSchema, grantExpiry, grantPatchSchema, DAY_MS, type GrantTerms } from "../src/core/access.js";
import { GENESIS, chainEntry, verifySegment, type ChainedEntry } from "../src/core/audit.js";
import { applies, diff, summarizeDiff } from "../src/core/changeset.js";
import { b64url, generateDek, hmacKey, importKek, openText, randomBytes, sealText, signToken, unwrapDek, verifyToken, wrapDek } from "../src/core/crypto.js";
import { evaluate, parseExpr } from "../src/core/expr.js";
import { defaultFlow, emptyState, resolveCurrent, validateFlow } from "../src/core/flows.js";
import { themeSchema, themeToCss, themeWarnings } from "../src/core/theme.js";

describe("expression language", () => {
  it("evaluates nested logic without eval", () => {
    const e = parseExpr({ op: "and", args: [{ op: "gte", path: "score", value: 50 }, { op: "in", path: "role", values: ["partner", "principal"] }] });
    expect(evaluate(e, { score: 60, role: "partner" })).toBe(true);
    expect(evaluate(e, { score: 40, role: "partner" })).toBe(false);
  });
  it("blocks prototype paths and rejects unknown operators", () => {
    expect(evaluate({ op: "exists", path: "constructor" }, {})).toBe(false);
    expect(evaluate({ op: "eq", path: "a.__proto__", value: null }, { a: {} })).toBe(false);
    expect(() => parseExpr({ op: "eval", code: "1" })).toThrow();
    expect(() => parseExpr({ op: "eq", path: "a;process", value: 1 })).toThrow();
  });
  it("enforces the depth limit", () => {
    let e: unknown = { op: "true" };
    for (let i = 0; i < 20; i++) e = { op: "not", arg: e };
    expect(() => parseExpr(e)).toThrow();
  });
});

describe("flows", () => {
  const flow = {
    id: "f",
    start: "request",
    nodes: [
      { id: "request", type: "request_access" },
      { id: "verify", type: "verify_email" },
      { id: "nda", type: "agreement" },
      { id: "approval", type: "await_approval" },
      { id: "grant", type: "grant" },
    ],
    edges: [
      { from: "request", to: "verify" },
      { from: "verify", to: "nda" },
      { from: "nda", to: "approval", when: { op: "eq", path: "tier", value: "approval" } },
      { from: "nda", to: "grant" },
      { from: "approval", to: "grant" },
    ],
  };
  it("validates structure", () => {
    expect(validateFlow(flow).ok).toBe(true);
    expect(validateFlow({ ...flow, edges: flow.edges.slice(0, 2) }).ok).toBe(false); // nda has no exit, grant unreachable
    expect(validateFlow({ ...flow, edges: [...flow.edges, { from: "grant", to: "request" }] }).ok).toBe(false);
    const cyc = { id: "c", start: "a", nodes: [{ id: "a", type: "request_access" }, { id: "b", type: "agreement" }], edges: [{ from: "a", to: "b" }, { from: "b", to: "a" }] };
    expect(validateFlow(cyc).ok).toBe(false);
  });
  it("refuses node types outside the closed set", () => {
    for (const type of ["form", "room", "redirect", "message"]) {
      expect(validateFlow({ id: "x", start: "a", nodes: [{ id: "a", type }], edges: [] }).ok).toBe(false);
    }
    expect(validateFlow({ id: "x", start: "a", nodes: [{ id: "a", type: "end", url: "https://evil.example" }], edges: [] }).ok).toBe(false);
  });
  it("refuses a flow that grants without verifying the address", () => {
    const skip = { ...flow, edges: [{ from: "request", to: "grant", when: { op: "eq", path: "tier", value: "public" } }, ...flow.edges] };
    const v = validateFlow(skip);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.issues.join()).toMatch(/without verify_email/);
  });
  it("routes by tier", () => {
    const v = validateFlow(flow);
    if (!v.ok) throw new Error(v.issues.join());
    const s = emptyState(2);
    expect(resolveCurrent(v.flow, s).node.id).toBe("request");
    s.requested = true;
    expect(resolveCurrent(v.flow, s).node.id).toBe("verify");
    s.emailVerified = true;
    s.ndaAccepted = 1; // an older revision does not pass
    expect(resolveCurrent(v.flow, s).node.id).toBe("nda");
    s.ndaAccepted = 2;
    expect(resolveCurrent(v.flow, s).node.id).toBe("grant");
    s.tier = "approval";
    expect(resolveCurrent(v.flow, s).node.id).toBe("approval");
    s.approved = true;
    expect(resolveCurrent(v.flow, s).path).toEqual(["request", "verify", "nda", "approval", "grant"]);
  });
  it("the default flow is valid", () => {
    expect(validateFlow(defaultFlow()).ok).toBe(true);
  });
});

describe("grant gate", () => {
  const rules = domainRulesSchema.parse({ allowDomains: ["acme.com"], denyEmails: ["bad@acme.com"] });
  const now = 1_000_000;
  const g: GrantTerms = { state: "active", email: "a@acme.com", evidenceIds: ["ev_1"], expiresAt: now + 1000, maxViews: 3, allowDownload: false, ndaRevision: 1 };
  const ok = { now, evidenceId: "ev_1", verifiedEmail: "a@acme.com", ndaAccepted: 1, views: 0, download: false };
  it("needs a verified address, then the NDA revision", () => {
    expect(checkGrant(rules, g, { ...ok, verifiedEmail: undefined })).toEqual({ status: "needs", requirement: "email_verification" });
    expect(checkGrant(rules, g, { ...ok, ndaAccepted: 0 })).toEqual({ status: "needs", requirement: "agreement" });
    expect(checkGrant(rules, g, ok)).toEqual({ status: "granted" });
    expect(checkGrant(rules, g, { ...ok, verifiedEmail: " A@ACME.com " })).toEqual({ status: "granted" });
  });
  it("enforces allow and deny lists, expiry, view caps, coverage, state and download", () => {
    expect(checkGrant(rules, { ...g, email: "x@other.com" }, { ...ok, verifiedEmail: "x@other.com" })).toEqual({ status: "denied", reason: "email_not_allowed" });
    expect(checkGrant(rules, { ...g, email: "bad@acme.com" }, { ...ok, verifiedEmail: "bad@acme.com" })).toEqual({ status: "denied", reason: "email_not_allowed" });
    expect(checkGrant(rules, { ...g, email: "a@notacme.com" }, { ...ok, verifiedEmail: "a@notacme.com" }).status).toBe("denied"); // suffix spoof
    expect(checkGrant(rules, { ...g, email: "a@eu.acme.com" }, { ...ok, verifiedEmail: "a@eu.acme.com" })).toEqual({ status: "granted" });
    expect(checkGrant(rules, g, { ...ok, verifiedEmail: "b@acme.com" })).toEqual({ status: "denied", reason: "email_not_allowed" }); // someone else's grant
    expect(checkGrant(rules, g, { ...ok, now: now + 1000 })).toEqual({ status: "denied", reason: "expired" });
    expect(checkGrant(rules, g, { ...ok, views: 3 })).toEqual({ status: "denied", reason: "max_views" });
    expect(checkGrant(rules, g, { ...ok, evidenceId: "ev_2" })).toEqual({ status: "denied", reason: "not_covered" });
    expect(checkGrant(rules, { ...g, state: "revoked" }, ok)).toEqual({ status: "denied", reason: "revoked" });
    expect(checkGrant(rules, { ...g, state: "suspended" }, ok)).toEqual({ status: "denied", reason: "suspended" });
    expect(checkGrant(rules, g, { ...ok, download: true })).toEqual({ status: "denied", reason: "download_off" });
    expect(checkGrant(rules, { ...g, allowDownload: true }, { ...ok, download: true })).toEqual({ status: "granted" });
  });
  it("caps expiry at 90 days and defaults to 30", () => {
    expect(grantExpiry(now)).toBe(now + 30 * DAY_MS);
    expect(grantExpiry(now, now + 365 * DAY_MS)).toBe(now + 90 * DAY_MS);
    expect(() => grantExpiry(now, now - 1)).toThrow();
  });
  it("patches never inject defaults", () => {
    expect(grantPatchSchema.parse({ watermark: false })).toEqual({ watermark: false });
    expect(() => grantPatchSchema.parse({ bogus: 1 })).toThrow();
    expect(() => grantPatchSchema.parse({ password: "x" })).toThrow();
  });
});

describe("theme", () => {
  it("only accepts tokens; compiles CSS variables", () => {
    expect(() => themeSchema.parse({ colors: { primary: "red;}body{display:none" } })).toThrow();
    expect(() => themeSchema.parse({ css: "body{}" })).toThrow();
    expect(() => themeSchema.parse({ logoDriveUrn: "https://evil.example/logo.png" })).toThrow();
    expect(themeSchema.parse({ logoDriveUrn: "urn:admetos:drive:file:fil_0123456789abcdef" }).logoDriveUrn).toBe("urn:admetos:drive:file:fil_0123456789abcdef");
    const css = themeToCss(themeSchema.parse({ colors: { primary: "#112233" } }));
    expect(css).toContain("--cnd-primary:#112233");
    expect(css).not.toContain("--atr-");
    expect(themeWarnings(themeSchema.parse({ colors: { text: "#eeeeee", background: "#ffffff" } })).length).toBeGreaterThan(0);
  });
});

describe("crypto", () => {
  it("signed tokens expire, resist tampering and are bound to a purpose", async () => {
    const key = await hmacKey(b64url(randomBytes(32)));
    const other = await hmacKey(b64url(randomBytes(32)));
    const t = await signToken(key, "bytes", { v: "rnd_1" }, 60, 0);
    expect(await verifyToken(key, "bytes", t, 1000)).toMatchObject({ v: "rnd_1" });
    expect(await verifyToken(key, "bytes", t, 120_000)).toBeNull();
    expect(await verifyToken(other, "bytes", t, 1000)).toBeNull();
    expect(await verifyToken(key, "session", t, 1000)).toBeNull();
    expect(await verifyToken(key, "bytes", t.replace(/^./, "x"), 1000)).toBeNull();
  });
  it("refuses short HMAC keys", async () => {
    await expect(hmacKey(b64url(randomBytes(16)))).rejects.toThrow();
  });
  it("envelope encryption binds ciphertext to its row", async () => {
    const kek = await importKek("k1", b64url(randomBytes(32)));
    const dek = generateDek();
    const w = await wrapDek(dek, kek, "vwr_1");
    const sealed = await sealText(await unwrapDek(w, kek, "vwr_1"), "reviewer@customer.example", "vwr_1");
    expect(await openText(dek, sealed, "vwr_1")).toBe("reviewer@customer.example");
    await expect(openText(dek, sealed, "vwr_2")).rejects.toThrow();
    await expect(unwrapDek(w, kek, "vwr_2")).rejects.toThrow();
  });
});

describe("audit chain", () => {
  it("verifies and detects tampering", async () => {
    const entries: ChainedEntry[] = [];
    let prev = GENESIS;
    for (let i = 1; i <= 5; i++) {
      const e = await chainEntry(prev, { seq: i, at: `2026-12-19T00:00:0${i}.000Z`, action: "evidence.viewed", actor: { type: "system", id: "candor" }, subject: "ev_1", data: { i } });
      entries.push(e);
      prev = e.hash;
    }
    expect(await verifySegment({ seq: 0, hash: GENESIS }, entries)).toMatchObject({ ok: true, head: { seq: 5, hash: prev } });
    const tampered = structuredClone(entries);
    tampered[2]!.entry.data = { i: 99 };
    expect(await verifySegment({ seq: 0, hash: GENESIS }, tampered)).toMatchObject({ ok: false, firstBad: 3 });
    expect((await verifySegment({ seq: 0, hash: GENESIS }, [entries[0]!, entries[2]!])).ok).toBe(false);
  });
});

describe("changesets", () => {
  it("diffs by key and by id, and applies only to its base version", () => {
    const before = { title: "Security", sections: [{ id: "a", body: "x" }, { id: "b", body: "y" }] };
    const after = { title: "Security at Acme", sections: [{ id: "b", body: "y" }, { id: "c", body: "z" }] };
    const lines = diff(before, after);
    expect(lines).toContainEqual({ kind: "change", path: "title", before: "Security", after: "Security at Acme" });
    expect(lines).toContainEqual({ kind: "add", path: "sections[c]", after: { id: "c", body: "z" } });
    expect(lines).toContainEqual({ kind: "remove", path: "sections[a]", before: { id: "a", body: "x" } });
    expect(summarizeDiff(lines)).toBe("1 added, 1 changed, 1 removed");
    expect(diff(before, structuredClone(before))).toEqual([]);
    expect(applies({ kind: "trust_page", targetId: "tp_1", baseVersion: 3, after }, 3)).toBe(true);
    expect(applies({ kind: "trust_page", targetId: "tp_1", baseVersion: 3, after }, 4)).toBe(false);
  });
  it("bounds a hostile diff", () => {
    const big = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`k${i}`, i]));
    expect(diff({}, big).length).toBe(2000);
    let deep: unknown = 1;
    for (let i = 0; i < 100; i++) deep = { d: deep };
    expect(diff({ d: 0 }, deep).length).toBeGreaterThan(0);
  });
});
