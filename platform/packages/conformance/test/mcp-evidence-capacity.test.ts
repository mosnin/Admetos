import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { CompactSign, exportJWK, generateKeyPair } from "jose";
import { expect, it } from "vitest";
import { createMcpEvidencePlan, verifyMcpEvidence, type McpEvidenceJournal } from "../src/index.js";

// An independent producer at all four capacity limits. No application
// inputs, persistent keys, stored signatures or calls outside this test.
const n = 4096;
const hash = (value: unknown) => "sha256:" + createHash("sha256").update(JSON.stringify(value)).digest("hex");
const observation = "admetos-mcp-observation-v1+jws";
const checkpoint = "admetos-mcp-checkpoint-v1+jws";
const id = (index: number) => "r" + String(index).padStart(4, "0");
const elapsed = (start: number) => Math.round(performance.now() - start);
const encoder = new TextEncoder();

async function collect<T>(count: number, one: (i: number) => Promise<T>) {
  const data: T[] = [];
  for (let i = 0; i < count; i += 16) {
    data.push(...await Promise.all(Array.from({ length: Math.min(16, count - i) }, (_, offset) => one(i + offset))));
  }
  return data;
}

it.skipIf(process.env.MCP_EVIDENCE_CAPACITY !== "1")("verifies the largest bounded service and signature history", async () => {
  const keys = await collect(n + 1, async i => {
    const pair = await generateKeyPair("Ed25519");
    return { privateKey: pair.privateKey, source: { kid: id(i), x: (await exportJWK(pair.publicKey)).x! } };
  });
  const source = (i: number) => keys[i]!.source;
  const group = (start: number, quorum: number) => ({ quorum, reviewers: Array.from({ length: quorum }, (_, i) => source(i + start)) });
  const products = Array.from({ length: 2048 }, (_, i) => ({ app: id(i), releaseId: hash(["app", i]) }));
  const subject = { tier: "rehearsal", targetId: hash("target"), buildId: hash("build"), products };
  const policy = {
    maxAgeSeconds: 86400, maxSilenceSeconds: 3600, custodian: source(n), platform: group(0, 1), security: group(1, 1),
    products: products.map(({ app }, i) => ({ app, ...(i < 2 ? group(i + 2, 1) : group(i * 2, 2)) })),
  };
  const plan = await createMcpEvidencePlan(subject, policy);
  const { planId } = plan;
  const sign = (typ: string, i: number, fields: Record<string, unknown>) =>
    new CompactSign(encoder.encode(JSON.stringify(fields))).setProtectedHeader({ alg: "Ed25519", kid: id(i), typ })
      .sign(keys[i]!.privateKey);

  // All field names below are deliberately in canonical order. Use
  // ordinary JSON and JOSE, independently of the package's seal function.
  const journal: McpEvidenceJournal = { format: "admetos.mcp-evidence-journal/v1", entries: [] };
  let after: string | null = null;
  let anchor = "";
  const at = Math.floor(Date.now() / 1000);
  for (let entry = 0; entry < n; entry++) {
    const observations = entry < 4 ? await collect(n, i => sign(observation, i, {
      after, at, decision: "support", planId, recordId: hash(["receipt", entry, i]),
    })) : [];
    const setId = hash([observation, observations.slice().sort()]);
    const seal: string = await sign(checkpoint, n, { after, at, planId, setId });
    after = hash([checkpoint, seal]);
    if (entry === 3) anchor = after;
    journal.entries.push({ observations, seal });
  }
  const bytes = JSON.stringify(journal).length;
  expect(bytes).toBeLessThan(24 * 1024 * 1024);
  expect(JSON.stringify(plan).length).toBeLessThan(2 * 1024 * 1024);
  const check = { planId, head: after!, journal, anchor };
  const start = performance.now();
  const result = await verifyMcpEvidence(plan, check);
  const verifyMs = elapsed(start);
  if (result.state !== "current") throw Error("Maximum evidence history was not reproduced");
  expect(result.products).toHaveLength(2048);
  expect(result.products.reduce((total, row) => total + row.supporting, 2)).toBe(n);
  expect(result.observations).toBe(4 * n);
  expect(result.checkpoints).toBe(n);
  console.log("MCP_EVIDENCE_CAPACITY " + JSON.stringify({
    products: products.length, reviewers: n, observations: result.observations, checkpoints: result.checkpoints,
    journalBytes: bytes, verifyMs, approved: result.approved,
  }));
  journal.entries[4]!.observations.push(journal.entries[0]!.observations[0]!);
  expect((await verifyMcpEvidence(plan, check)).state).toBe("invalid");
}, 120_000);
