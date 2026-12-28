import { Sha256Ref, canonicalJson, mcpDigest } from "@admetos/contracts";
import { parseJson, record } from "@admetos/sdk/mcp-wire";
import { CompactSign, base64url, compactVerify } from "jose";
import { z } from "zod";
import {
  EvidenceKey, assess, check, pinnedPlan, replaceObservation,
  type EvidenceDecision, type EvidenceView, type McpEvidencePlan,
} from "./mcp-evidence-policy.js";

export { createMcpEvidencePlan, type McpEvidencePlan } from "./mcp-evidence-policy.js";

const observation = "admetos-mcp-observation-v1+jws";
const checkpoint = "admetos-mcp-checkpoint-v1+jws";
const journalVersion = "admetos.mcp-evidence-journal/v1";
const limits = { entries: 4096, observations: 16384, batch: 4096, compact: 1024 };
const algorithm = "Ed25519";
const flags = { approved: false, deployed: false, verifiedLive: false } as const;
const compact = z.string().min(128).max(limits.compact);
const batch = z.array(compact).max(limits.batch);
const Journal = z.strictObject({
  format: z.literal(journalVersion),
  entries: z.array(z.strictObject({ seal: compact, observations: batch })).min(1).max(limits.entries),
});
const Context = { at: z.int().positive().max(253402300799), planId: Sha256Ref, after: Sha256Ref.nullable() };
const Observation = z.strictObject({
  ...Context, recordId: Sha256Ref, decision: z.enum(["support", "hold", "withdraw"]),
});
const Checkpoint = z.strictObject({ ...Context, setId: Sha256Ref });

export type McpEvidenceJournal = z.infer<typeof Journal>;
export type McpEvidenceHistory = { journal: McpEvidenceJournal; head: string };
export interface McpObservationInput {
  planId: string;
  /** Trusted current journal head, or null only at genesis. */
  after: string | null;
  kid: string;
  /** Digest of the distinct review, objection or retraction record. */
  recordId: string;
  decision: EvidenceDecision;
}
export interface McpEvidenceCheck {
  /** Supply both pins from independent, authenticated change control. */
  planId: string;
  head: string;
  journal: unknown;
  /** When advancing, also require the previously trusted checkpoint on this branch. */
  anchor?: string;
}

type Source = z.infer<typeof EvidenceKey>;
type Authority = { kid: string; typ: string; key: () => Promise<CryptoKey> };
const second = () => Math.floor(Date.now() / 1000);
const utf8 = new TextEncoder();
const header = (kid: string, typ: string) => ({ alg: algorithm, kid, typ });
const protectedValue = (source: Source, typ: string) => base64url.encode(utf8.encode(canonicalJson(header(source.kid, typ))));
const headOf = (seal: string) => mcpDigest([checkpoint, seal]);
const setOf = (values: string[]) => mcpDigest([observation, values]);

// Exact protected bytes select one locally pinned verifier. No headers,
// public keys, algorithms or key URLs from submitted evidence are trusted.
function authorities(plan: McpEvidencePlan) {
  const { policy } = plan;
  const keys = new Map<string, Authority>();
  function add(source: Source, typ: string) {
    let key: Promise<CryptoKey> | undefined;
    keys.set(protectedValue(source, typ), {
      kid: source.kid, typ,
      key: () => key ??= crypto.subtle.importKey("jwk", { kty: "OKP", crv: algorithm, x: source.x },
        algorithm, false, ["verify"]),
    });
  }
  add(policy.custodian, checkpoint);
  for (const group of [policy.security, policy.platform, ...policy.products]) {
    for (const source of group.reviewers) add(source, observation);
  }
  return keys;
}

async function open<T>(keys: Map<string, Authority>, signed: string, purpose: string, type: z.ZodType<T>) {
  const parts = signed.split(".");
  const signer = keys.get(parts[0]!);
  check(parts.length === 3 && signer?.typ === purpose && parts[2]!.length === 86 && base64url.encode(base64url.decode(parts[2]!)) === parts[2]);
  const { payload } = await compactVerify(signed, await signer.key(), { algorithms: [algorithm] });
  const value = type.parse(parseJson(new TextDecoder("utf-8", { fatal: true }).decode(payload)));
  check(base64url.encode(utf8.encode(canonicalJson(value))) === parts[1]);
  return { kid: signer.kid, value };
}

async function sign<T>(keys: Map<string, Authority>, kid: string, typ: string, value: T,
  type: z.ZodType<T>, key: CryptoKey) {
  const fields = header(kid, typ);
  check(keys.has(base64url.encode(utf8.encode(canonicalJson(fields)))) && key instanceof CryptoKey &&
    key.type === "private" && key.algorithm.name === algorithm);
  const signed = await new CompactSign(utf8.encode(canonicalJson(value))).setProtectedHeader(fields).sign(key);
  await open(keys, compact.parse(signed), typ, type);
  return signed;
}

/** The signer has to obtain the plan id, previous head and decision
 * independently. Signing does not append anything or confer access. */
export async function signMcpObservation(input: unknown, options: McpObservationInput, privateKey: CryptoKey) {
  try {
    const { kid, ...update } = options;
    const value = Observation.parse({ ...update, at: second() });
    const plan = await pinnedPlan(input, value.planId);
    return await sign(authorities(plan), EvidenceKey.shape.kid.parse(kid), observation, value, Observation, privateKey);
  } catch { throw new TypeError("Cannot sign the MCP evidence observation"); }
}

function snapshot(input: unknown) {
  check(record(input) && Array.isArray(input.entries) && input.entries.length <= limits.entries);
  let left = limits.observations;
  for (const row of input.entries) {
    check(record(row) && Array.isArray(row.observations) && row.observations.length <= limits.batch);
    left -= row.observations.length;
    check(left >= 0);
  }
  return Journal.parse(input);
}

function ledger(plan: McpEvidencePlan) {
  const keys = authorities(plan);
  const view: EvidenceView = new Map();
  const records = new Set<string>();
  const pins = new Set<string>();
  let head: string | null = null, at = 0;
  async function apply(values: string[], end: number) {
    const changed = new Set<string>();
    // Copies in a single checkpoint add no authority. Bound work before
    // deduplication. Verify each distinct signature once with bounded fanout.
    for (let i = 0; i < values.length; i += 8) {
      const updates = await Promise.all(values.slice(i, i + 8).map(raw => open(keys, raw, observation, Observation)));
      for (const { kid, value } of updates) {
        check(value.planId === plan.planId && value.after === head && value.at >= at && value.at <= end &&
          !changed.has(kid) && !records.has(value.recordId));
        changed.add(kid);
        records.add(value.recordId);
        replaceObservation(view, kid, { at: value.at, decision: value.decision });
      }
    }
  }
  async function replay(journal: McpEvidenceJournal, expected: string, now: number, anchor?: string) {
    check(await headOf(journal.entries.at(-1)!.seal) === expected);
    for (const row of journal.entries) {
      const distinct = [...new Set(row.observations)].sort();
      const { value } = await open(keys, row.seal, checkpoint, Checkpoint);
      check(value.planId === plan.planId && value.after === head && value.at >= at && value.at <= now &&
        value.setId === await setOf(distinct));
      await apply(distinct, value.at);
      at = value.at;
      head = await headOf(row.seal);
      pins.add(head);
    }
    check(head === expected && (anchor === undefined || pins.has(anchor)));
    return { view, at, observations: records.size };
  }
  async function seal(changes: string[], privateKey: CryptoKey) {
    const values = [...new Set(changes)].sort();
    const now = second();
    check(now >= at);
    await apply(values, now);
    const value = Checkpoint.parse({ planId: plan.planId, after: head, at: now, setId: await setOf(values) });
    const signed = await sign(keys, plan.policy.custodian.kid, checkpoint, value, Checkpoint, privateKey);
    return { entry: { seal: signed, observations: values }, head: await headOf(signed) };
  }
  return { replay, seal };
}

/** Custodian operation. Reproduce the authenticated history before sealing
 * a batch. Persist with a compare-and-set on the old head outside this API. */
export async function sealMcpEvidence(input: unknown, options: {
  planId: string; previous: McpEvidenceHistory | null; observations: readonly string[];
}, privateKey: CryptoKey): Promise<McpEvidenceHistory> {
  try {
    const { planId, previous, observations } = options;
    const head = previous === null ? null : Sha256Ref.parse(previous.head);
    const journal: McpEvidenceJournal = previous === null ? { format: journalVersion, entries: [] } : snapshot(previous.journal);
    check(Array.isArray(observations) && observations.length <= limits.batch);
    const changes = batch.parse(observations);
    check(journal.entries.length < limits.entries &&
      journal.entries.reduce((n, row) => n + row.observations.length, changes.length) <= limits.observations);
    const plan = await pinnedPlan(input, planId);
    const state = ledger(plan);
    if (head !== null) await state.replay(journal, head, second());
    const result = await state.seal(changes, privateKey);
    journal.entries.push(result.entry);
    return { journal, head: result.head };
  } catch { throw new TypeError("Cannot seal this MCP evidence checkpoint"); }
}

/** Offline evidence coverage only. Always compare against the current
 * authenticated head. A fresh, internally consistent fork alone is insufficient. */
export async function verifyMcpEvidence(input: unknown, options: McpEvidenceCheck) {
  try {
    const started = second();
    const { planId, head, anchor, journal } = options;
    const copy = snapshot(journal);
    const plan = await pinnedPlan(input, planId);
    const { view, at, observations } = await ledger(plan).replay(copy, head, started, anchor);
    const now = second();
    check(now >= started);
    return {
      format: "admetos.mcp-evidence-result/v1" as const, planId, head, checkpoints: copy.entries.length, observations,
      ...assess(plan, view, at, now), ...flags,
    };
  } catch {
    return { format: "admetos.mcp-evidence-result/v1" as const, ok: false as const, state: "invalid" as const, ...flags };
  }
}
