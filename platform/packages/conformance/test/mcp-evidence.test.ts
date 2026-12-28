import { link, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../src/run.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompactSign, base64url, exportJWK, generateKeyPair } from "jose";
import { canonicalJson, mcpDigest } from "@admetos/contracts";
import {
  createMcpEvidencePlan, signMcpObservation, sealMcpEvidence, verifyMcpEvidence,
  type McpEvidenceHistory, type McpObservationInput,
} from "../src/index.js";

const start = 1_798_000_000;
function ahead(seconds: number) { vi.setSystemTime((start + seconds) * 1000); }
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); ahead(0); });
afterEach(() => vi.useRealTimers());
const ids = ["platform", "security", "owner-a", "owner-b", "owner-c", "keeper"];
const keys = new Map(await Promise.all(ids.map(async id => [id, await generateKeyPair("Ed25519")] as const)));
const entries = await Promise.all(ids.map(async kid => ({ kid, x: (await exportJWK(keys.get(kid)!.publicKey)).x! })));
const key = (id: string) => keys.get(id)!.privateKey;
const subject = {
  targetId: await mcpDigest("fixture target"), tier: "rehearsal",
  buildId: await mcpDigest("fixture build"), products: [{ app: "notes", releaseId: await mcpDigest("fixture release") }],
};
const policy = {
  maxAgeSeconds: 60, maxSilenceSeconds: 30,
  custodian: entries[5]!,
  platform: { quorum: 1, reviewers: [entries[0]!] },
  security: { quorum: 1, reviewers: [entries[1]!] },
  products: [{ app: "notes", quorum: 2, reviewers: entries.slice(2, 5) }],
};
const plan = await createMcpEvidencePlan(subject, policy);
const { planId } = plan;
const observation = "admetos-mcp-observation-v1+jws";
const checkpoint = "admetos-mcp-checkpoint-v1+jws";
const decide = async (kid: string, seq: number, after: string | null = null,
  decision: McpObservationInput["decision"] = "support", recordId?: string) =>
  signMcpObservation(plan, { planId, kid, after, decision, recordId: recordId ?? await mcpDigest([kid, seq]) }, key(kid));
const seal = (observations: string[], previous: McpEvidenceHistory | null = null) =>
  sealMcpEvidence(plan, { planId, previous, observations }, key("keeper"));
const verify = (bundle: McpEvidenceHistory, anchor?: string) => verifyMcpEvidence(plan, { planId, ...bundle, anchor });
const support = async (count = 4) => Promise.all(ids.slice(0, count).map(kid => decide(kid, 1)));
const invalid = { ok: false, state: "invalid", approved: false, deployed: false, verifiedLive: false };

describe("offline release evidence", () => {
  it("requires separate keys and exact sorted coverage of the target", async () => {
    for (const wrong of [
      { ...policy, extra: true }, { ...policy, maxAgeSeconds: 0 }, { ...policy, maxAgeSeconds: 30 * 86400 + 1 },
      { ...policy, maxSilenceSeconds: 3601 }, { ...policy, products: [] },
      { ...policy, products: [{ ...policy.products[0], app: "drive" }] },
      { ...policy, products: [{ ...policy.products[0], reviewers: entries.slice(3, 4) }] },
      { ...policy, products: [{ ...policy.products[0], reviewers: entries.slice(2, 5).reverse() }] },
      { ...policy, custodian: { ...policy.custodian, kid: "security" } },
      { ...policy, custodian: { ...policy.custodian, x: entries[0]!.x } },
      { ...policy, custodian: { ...policy.custodian, x: entries[0]!.x + "=" } },
      { ...policy, custodian: { ...policy.custodian, d: "not-public" } },
    ]) await expect(createMcpEvidencePlan(subject, wrong)).rejects.toThrow("Invalid evidence");
    const unsigned = { kid: "security", planId, after: null, decision: "support", recordId: await mcpDigest("a") } as const;
    await expect(signMcpObservation(plan, unsigned, key("owner-a"))).rejects.toThrow("Cannot sign");
    await expect(signMcpObservation(plan, { ...unsigned, kid: "keeper" }, key("keeper"))).rejects.toThrow("Cannot sign");
    await expect(signMcpObservation(plan, unsigned, keys.get("security")!.publicKey)).rejects.toThrow("Cannot sign");
    await expect(sealMcpEvidence(plan, { planId, previous: null, observations: [] }, key("platform"))).rejects.toThrow();
  });

  it("collapses replicas and refuses contradictory or recycled records", async () => {
    const votes = await support(3);
    const one = await seal([...votes, ...votes]);
    const again = await seal(votes.slice().reverse());
    expect(one).toEqual(again);
    expect(one.journal.entries[0]!.observations).toHaveLength(3);
    const copy = structuredClone(one);
    copy.journal.entries[0]!.observations.push(...votes);
    expect(await verify(copy)).toMatchObject({
      ok: false, state: "incomplete", observations: 3, until: null,
      products: [{ app: "notes", supporting: 1, quorum: 2, missing: 2, until: null }],
    });
    await expect(seal([...votes, await decide("owner-a", 2, null, "hold")])).rejects.toThrow();
    await expect(seal([...votes, await decide("owner-b", 1, null, "support", await mcpDigest(["owner-a", 1]))])).rejects.toThrow();
    await expect(seal([await decide("owner-b", 2, one.head, "withdraw")], one)).rejects.toThrow();
    await expect(seal([await decide("owner-a", 1, one.head)], one)).rejects.toThrow();
    await expect(seal([votes[0]!], one)).rejects.toThrow();
  });

  it("removes just the signer's support and preserves a hold until that signer resolves it", async () => {
    const a = await seal(await support(5));
    expect(await verify(a)).toMatchObject({ ok: true, state: "current", until: start + 30,
      platform: { until: start + 60 }, approved: false, verifiedLive: false, deployed: false });
    ahead(1);
    const b = await seal([await decide("owner-a", 2, a.head, "withdraw")], a);
    expect(await verify(b, a.head)).toMatchObject({ state: "current", products: [{ supporting: 2, withdrawn: 1 }] });
    const c = await seal([await decide("owner-c", 2, b.head, "withdraw")], b);
    expect(await verify(c)).toMatchObject({ state: "incomplete", products: [{ supporting: 1, withdrawn: 2 }] });
    const d = await seal([await decide("owner-c", 3, c.head, "hold"), await decide("owner-a", 3, c.head)], c);
    expect(await verify(d)).toMatchObject({ state: "hold", until: null, products: [{ holds: 1, supporting: 2 }] });
    await expect(seal([await decide("owner-c", 4, d.head, "withdraw")], d)).rejects.toThrow();
    ahead(200);
    const e = await seal([await decide("owner-b", 9, d.head)], d);
    expect(await verify(e)).toMatchObject({ state: "hold", products: [{ holds: 1, expired: 1, supporting: 1 }] });
    const f = await seal(await Promise.all(["owner-c", "security", "platform"].map(kid => decide(kid, 10, e.head))), e);
    expect(await verify(f, c.head)).toMatchObject({ ok: true, state: "current", checkpoints: 6, products: [{ supporting: 2, holds: 0 }] });
    expect(await verify(c, f.head)).toMatchObject(invalid);
  });

  it("uses half-open time limits and counts the q-th latest current signer", async () => {
    const a = await seal(await support(3));
    ahead(9);
    const b = await seal([await decide("owner-b", 1, a.head)], a);
    ahead(19);
    const c = await seal([await decide("owner-c", 1, b.head), await decide("security", 2, b.head), await decide("platform", 2, b.head)], b);
    ahead(48);
    expect(await verify(c)).toMatchObject({ state: "current", until: start + 49, products: [{ until: start + 69 }] });
    ahead(49);
    expect(await verify(c)).toMatchObject({ state: "stale", ok: false, until: null });
    const pulse = await seal([], c);
    ahead(60);
    expect(await verify(pulse)).toMatchObject({ state: "current", until: start + 69, products: [{ expired: 1, supporting: 2 }] });
    ahead(69);
    expect(await verify(pulse)).toMatchObject({ state: "incomplete", until: null, products: [{ expired: 2, supporting: 1 }] });
    ahead(48);
    expect(await verify(pulse)).toMatchObject(invalid);
    const old = await decide("owner-a", 3, pulse.head);
    ahead(50);
    await expect(seal([old], pulse)).rejects.toThrow();
  });

  it("replays exactly the pinned history, with a separate prior anchor on advancement", async () => {
    const a = await seal(await support());
    const b = await seal([await decide("owner-a", 2, a.head, "hold")], a);
    const branch = await seal([], a);
    const c = await seal([], b);
    expect(await verify(c, b.head)).toMatchObject({ state: "hold" });
    expect(await verify(branch, b.head)).toMatchObject(invalid);
    expect(await verify({ ...branch, head: b.head })).toMatchObject(invalid);
    expect(await verify({ ...a, head: c.head })).toMatchObject(invalid);
    const other = await createMcpEvidencePlan({ ...subject, tier: "production" }, policy);
    expect(await verifyMcpEvidence(other, { planId, ...a })).toMatchObject(invalid);
    expect(await verifyMcpEvidence(other, { planId: other.planId, ...a })).toMatchObject(invalid);
    for (const altered of [
      { ...plan, subject: { ...subject, buildId: await mcpDigest("other") } },
      { ...plan, policy: { ...policy, maxAgeSeconds: 100 } }, { ...plan, extra: true },
    ]) expect(await verifyMcpEvidence(altered, { planId, ...a })).toMatchObject(invalid);
    for (const change of [
      (rows: typeof c.journal.entries) => rows.splice(1, 1),
      (rows: typeof c.journal.entries) => rows.reverse(),
      (rows: typeof c.journal.entries) => rows[1]!.observations.pop(),
      (rows: typeof c.journal.entries) => rows[0]!.observations.push("secret-value"),
      (rows: typeof c.journal.entries) => { rows[1]!.seal = rows[0]!.seal; },
      (rows: typeof c.journal.entries) => rows[0]!.observations.push(rows[1]!.observations[0]!),
    ]) {
      const altered = structuredClone(c);
      change(altered.journal.entries);
      expect(await verify(altered)).toEqual({ ...invalid, format: "admetos.mcp-evidence-result/v1" });
    }
  });
it("separates signing purposes and enforces the exact JOSE contract", async () => {
    async function signed(value: unknown, kid: string, typ: string, extras: Record<string, string> = {}) {
      return new CompactSign(new TextEncoder().encode(canonicalJson(value))).setProtectedHeader({
        alg: "Ed25519", kid, typ, ...extras,
      }).sign(key(kid));
    }
    const at = start, after = null;
    const statement = { planId, after, at, decision: "support", recordId: await mcpDigest(1) };
    const valid = await signed(statement, "security", observation);
    const wrong = [
      await signed(statement, "keeper", checkpoint),
      await signed(statement, "security", observation, { extra: "unsupported" }),
      await signed(statement, "security", observation, { alg: "EdDSA" }),
      await signed({ ...statement, extra: true }, "security", observation),
      await signed({ ...statement, at: at + 1 }, "security", observation),
      valid.split(".").map((v, i) => i === 1 ? base64url.encode("{}") : v).join("."), valid + "=",
    ];
    for (const raw of wrong) await expect(seal([raw])).rejects.toThrow();
    const setId = await mcpDigest([observation, [valid]]);
    const wrongSeal = await signed({ planId, after, at, setId }, "owner-b", observation);
    const head = await mcpDigest([checkpoint, wrongSeal]);
    const entries = [{ seal: wrongSeal, observations: [valid] }];
    expect(await verify({ head, journal: { format: "admetos.mcp-evidence-journal/v1", entries } })).toMatchObject(invalid);
  });
});
it("requires trusted plan and history pins at the offline CLI and omits raw evidence", async () => {
  const home = await mkdtemp(join(await realpath(tmpdir()), "evidence-"));
  const file = (name: string) => join(home, name + ".json");
  const run = async (argv: string[]) => {
    const lines: string[] = [];
    const append = (line: string) => lines.push(line);
    const code = await runCli(argv, { out: append, err: append, fetch: () => { throw Error("No network"); } });
    return { code, text: lines.join("\n") };
  };
  try {
    const save = (name: string, value: unknown) => writeFile(file(name), JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
    await save("subject", subject);
    await save("policy", policy);
    const prepared = await run(["--plan-mcp-evidence", file("subject"), "--policy", file("policy")]);
    expect(prepared.code).toBe(0);
    expect(JSON.parse(prepared.text)).toEqual(plan);
    await save("plan", plan);
    const a = await seal(await support());
    const b = await seal([], a);
    await save("journal", b.journal);
    const args = ["--check-mcp-evidence", file("plan"), "--expect", planId, "--journal", file("journal"), "--head", b.head];
    const checked = await run(args);
    expect(checked.code).toBe(0);
    expect(JSON.parse(checked.text)).toMatchObject({ ok: true, state: "current", approved: false, checkpoints: 2 });
    expect(checked.text).not.toContain(b.journal.entries[0]!.seal);
    expect(checked.text).not.toContain("owner-a");
    expect(checked.text).not.toContain(entries[1]!.x);
    expect((await run([...args, "--anchor", a.head])).code).toBe(0);
    expect((await run([...args, "--anchor", planId])).code).toBe(1);
    expect((await run([...args, "--head", b.head])).code).toBe(2);
    expect((await run([...args, "--help"])).code).toBe(2);
    expect((await run(args.slice(0, -2))).code).toBe(2);
    ahead(30);
    expect((await run(args)).code).toBe(1);
    await symlink(file("journal"), file("symlink"));
    await link(file("journal"), file("hardlink"));
    const tampered = (await readFile(file("journal"), "utf8")).replace("{", '{"entries":[],"private-name":"private-value",');
    await writeFile(file("duplicate"), tampered);
    for (const name of ["symlink", "hardlink", "journal", "duplicate", "missing"]) {
      const bad = await run(args.map(v => v === file("journal") ? file(name) : v));
      expect(bad.code).toBe(2);
      expect(bad.text).not.toContain("private-value");
      expect(bad.text).not.toContain(home);
    }
  } finally { await rm(home, { force: true, recursive: true }); }
});
