import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { generateKeyPair, exportJWK } from "jose";
import { expect, it } from "vitest";
import { mcpDigest } from "@admetos/contracts";
import { createMcpEvidencePlan, signMcpObservation, sealMcpEvidence, verifyMcpEvidence } from "@admetos/conformance";

const fixture = process.env.MCP_TARGET_MATERIALS === "1" && process.env.MCP_TARGET_REHEARSAL;

// Exercise actual release IDs and target-specific inventory bytes.
// Only synthetic profiles, ephemeral reviewers and fixture decisions.
it.skipIf(!fixture)("requires the measured Workers and every active owner, and stops on retraction", async () => {
  if (!fixture) throw Error();
  const load = (path: string) => JSON.parse(readFileSync(join(fixture, path), "utf8"));
  const subject = load("subject.json");
  const full = load("full/target-review.json");
  const paused = load("paused/target-review.json");
  type Product = { app: string; releaseId: string; enabled: boolean };
  const products = (rows: Product[]) => rows.filter(r => r.enabled)
    .map(({ app, releaseId }) => ({ app, releaseId })).sort((a, b) => a.app < b.app ? -1 : 1);
  expect(subject).toEqual({ tier: "rehearsal", targetId: full.id, products: products(full.releases),
    buildId: "sha256:" + createHash("sha256").update(readFileSync(join(fixture, "inventory.json"))).digest("hex") });
  const names = ["keeper", "security", "platform", ...products(full.releases).map(p => "owner-" + p.app)];
  const keys = new Map(await Promise.all(names.map(async kid => {
    const pair = await generateKeyPair("Ed25519");
    return [kid, { privateKey: pair.privateKey, reviewer: { kid, x: (await exportJWK(pair.publicKey)).x! } }] as const;
  })));
  const reviewer = (name: string) => keys.get(name)!.reviewer;
  const group = (name: string) => ({ quorum: 1, reviewers: [reviewer(name)] });
  const policy = {
    maxAgeSeconds: 3600, maxSilenceSeconds: 180, custodian: reviewer("keeper"), platform: group("platform"),
    security: group("security"), products: products(full.releases).map(({ app }) => ({ app, ...group("owner-" + app) })),
  };
  const plan = await createMcpEvidencePlan(subject, policy);
  const { planId } = plan;
  const sign = async (kid: string, after: string | null) => signMcpObservation(plan, {
    planId, after, kid, decision: after ? "withdraw" : "support", recordId: await mcpDigest(["synthetic", kid, after]),
  }, keys.get(kid)!.privateKey);
  const keeper = keys.get("keeper")!.privateKey;
  const initial = await sealMcpEvidence(plan, {
    planId, previous: null, observations: await Promise.all(names.slice(1).map(kid => sign(kid, null))),
  }, keeper);
  expect(await verifyMcpEvidence(plan, { planId, ...initial })).toMatchObject({
    state: "current", observations: names.length - 1, approved: false, verifiedLive: false, deployed: false,
  });
  const member = full.recordServices ? "lab-l" : full.ownerServices ? "projects" : "drive";
  const withdrawn = await sealMcpEvidence(plan, {
    planId, previous: initial, observations: [await sign("owner-" + member, initial.head)],
  }, keeper);
  const next = await verifyMcpEvidence(plan, { planId, ...withdrawn, anchor: initial.head });
  if (next.state !== "incomplete") throw Error("Withdrawal did not suspend coverage");
  expect(next.products.filter(p => p.until === null).map(p => p.app)).toEqual([member]);
  expect(next.ok).toBe(false);
  const smaller = { ...subject, targetId: paused.id, products: products(paused.releases) };
  await expect(createMcpEvidencePlan(smaller, policy)).rejects.toThrow();
  const retained = new Set(products(paused.releases).map(r => r.app));
  const alternative = await createMcpEvidencePlan(smaller, { ...policy, products: policy.products.filter(p => retained.has(p.app)) });
  expect(await verifyMcpEvidence(alternative, { planId: alternative.planId, ...initial })).toMatchObject({ state: "invalid" });
  expect(await verifyMcpEvidence(plan, { planId, journal: initial.journal, head: withdrawn.head })).toMatchObject({ state: "invalid" });
}, 15_000);
