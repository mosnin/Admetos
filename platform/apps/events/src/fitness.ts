import {
  AgentId,
  BILLING_APP,
  BILLING_CURRENCY,
  BILLING_EVENT_TYPES,
  Claim,
  FITNESS_VERSION,
  ObjectUrn,
  Verdict,
  capabilityKey,
  compareFitness,
  costPerHeld,
  fitnessOf,
  parseClaimEventType,
  parseUrn,
  scoreOf,
  spendPeriod,
  verdictProblems,
  zeroCounts,
  type AgentFitness,
  type FitnessNiche,
  type ObjectCard,
  type OutcomeCounts,
  type VerdictOutcome,
} from "@admetos/contracts";
import { canonical, identities, liveRecords, readNode, type NodeRecord } from "./node.js";
import { hiddenAmong, readableArgs, readableSql, type Reader } from "./audience.js";

/**
 * The fitness ledger (ADR 0068): each agent's track record, read from events
 * the bus already holds. Nothing is written: every number is derived on read
 * from the log, so a correction published today changes the ledger at once and
 * nothing can drift from what products said.
 *
 * Three kinds of evidence, each taken only from the product that owns it:
 *
 * - **Claims and verdicts** (`com.admetos.<app>.claim.made` / `.graded`, ADR
 *   0030): counted only when the app that published the event owns the claim
 *   (its URN, the event's subject and the type all name that app), the claim
 *   parses, and a verdict passes `verdictProblems` (nobody grades their own
 *   claim). The latest verdict per claim counts. A person's correction is a
 *   refuted verdict (ADR 0056) and counts the same way.
 * - **Verification gates** (`com.admetos.<app>.verification.passed` /
 *   `.failed`, Poggle): a run counts for an agent when what it verified is one
 *   of the agent's own records, or a record the agent made a claim about in
 *   the window.
 * - **Spend**: billing's ledger lines that charge an agent (usage, captures,
 *   less reversals), published by billing; and the month's spend each source
 *   reports on the agent's card (ADR 0055), per currency.
 *
 * Every query names one org and takes the events that org's own installations
 * published (`publisher_org` is the org), so consent to publish into another
 * org cannot write an agent's record there.
 */

const DAY_MS = 86_400_000;
/** Most evidence rows one read takes, newest first. Past this the counts are a floor and say so (`truncated`). */
export const MAX_EVIDENCE_ROWS = 5000;
/** Most agents the ranked list returns. */
export const MAX_RANKED = 100;

/**
 * The events that are evidence. The migration's partial index
 * (`0011_fitness_evidence.sql`) is built on exactly this expression, and every
 * evidence query repeats it word for word, which is how SQLite knows the index
 * covers the query. Change both together; a test holds them equal.
 */
export const EVIDENCE_TYPES_SQL =
  "(type LIKE 'com.admetos.%.claim.made' OR type LIKE 'com.admetos.%.claim.graded' OR type LIKE 'com.admetos.%.verification.passed' OR type LIKE 'com.admetos.%.verification.failed' OR type IN ('com.admetos.billing.usage.recorded', 'com.admetos.billing.hold.captured', 'com.admetos.billing.entry.reversed'))";

const SPEND_TYPES = new Set<string>([BILLING_EVENT_TYPES.usage, BILLING_EVENT_TYPES.capture, BILLING_EVENT_TYPES.reversal]);
const VERIFICATION_TYPE = /^com\.admetos\.([a-z][a-z0-9-]*)\.verification\.(passed|failed)$/;

export interface Window {
  from: number;
  to: number;
}

export function fitnessWindow(now: number, days: number): Window {
  return { from: now - days * DAY_MS, to: now };
}

// ---- evidence -------------------------------------------------------------

export interface ClaimFact {
  kind: "made" | "graded";
  seq: number;
  claim: string;
  agent: string;
  capability: string;
  /** The record the claim is about. */
  subject: string;
  outcome?: VerdictOutcome;
}

export interface SpendFact {
  kind: "spend";
  agent: string;
  /** Net micros charged: a charge is positive, a reversal of one negative. */
  micros: number;
}

export interface VerificationFact {
  /** The verification run's own URN. */
  run: string;
  seq: number;
  passed: boolean;
  /** What was verified. */
  about: string;
  suite: string | null;
}

interface ClaimRow {
  seq: number;
  type: string;
  publisher_app: string;
  subject: string | null;
  claim: string | null;
  verdict: string | null;
  agent_id: string | null;
  amount: number | null;
}

function json(raw: string | null): unknown {
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** One claim or billing row as evidence, or null when it is not evidence the publisher may give. Pure. */
export function claimOrSpendFact(r: ClaimRow): ClaimFact | SpendFact | null {
  if (SPEND_TYPES.has(r.type)) {
    if (r.publisher_app !== BILLING_APP || typeof r.agent_id !== "string" || !AgentId.safeParse(r.agent_id).success) return null;
    if (typeof r.amount !== "number" || !Number.isSafeInteger(r.amount)) return null;
    // A ledger line's amount is the change to the balance: a charge is negative.
    return { kind: "spend", agent: r.agent_id, micros: -r.amount };
  }
  const kind = parseClaimEventType(r.type);
  if (!kind || kind.app !== r.publisher_app) return null;
  const claim = Claim.safeParse(json(r.claim));
  if (!claim.success) return null;
  const c = claim.data;
  if (r.subject !== c.id || parseUrn(c.id)?.app !== kind.app) return null;
  const base = {
    seq: r.seq,
    claim: c.id,
    agent: c.claimant.id,
    capability: c.capability ? capabilityKey(c.capability) : kind.app,
    subject: c.subject,
  };
  if (kind.verb === "made") return { kind: "made", ...base };
  const verdict = Verdict.safeParse(json(r.verdict));
  if (!verdict.success || verdictProblems(c, verdict.data).length) return null;
  return { kind: "graded", ...base, outcome: verdict.data.outcome };
}

interface VerificationRow {
  seq: number;
  type: string;
  publisher_app: string;
  subject: string | null;
  about: string | null;
  links: string | null;
  suite: string | null;
}

/** One verification row as evidence, or null. The run is the publisher's own record; what it verified is `subjectUrn`, else its first `about` link. Pure. */
export function verificationFact(r: VerificationRow): VerificationFact | null {
  const m = VERIFICATION_TYPE.exec(r.type);
  if (!m || m[1] !== r.publisher_app || !r.subject) return null;
  const run = parseUrn(r.subject);
  if (!run || run.app !== r.publisher_app) return null;
  let about = typeof r.about === "string" && ObjectUrn.safeParse(r.about).success ? r.about : null;
  if (!about) {
    const links = json(r.links);
    if (Array.isArray(links)) {
      const l = links.find((x) => x && typeof x === "object" && (x as { rel?: unknown }).rel === "about" && ObjectUrn.safeParse((x as { urn?: unknown }).urn).success);
      about = l ? (l as { urn: string }).urn : null;
    }
  }
  if (!about) return null;
  const suite = typeof r.suite === "string" && r.suite.length <= 128 ? r.suite : null;
  return { run: r.subject, seq: r.seq, passed: m[2] === "passed", about, suite };
}

/**
 * Claims and billing lines in the window, newest first, at most
 * `MAX_EVIDENCE_ROWS`; only those naming `agentIds` when given.
 */
export async function readClaimsAndSpend(db: D1Database, orgid: string, w: Window, agentIds: readonly string[] | null, reader: Reader) {
  const only = agentIds
    ? `AND (json_extract(envelope, '$.data.claim.claimant.id') IN (SELECT value FROM json_each(?4))
            OR json_extract(envelope, '$.data.agentId') IN (SELECT value FROM json_each(?4)))`
    : "";
  const { results } = await db
    .prepare(
      `SELECT seq, type, publisher_app, subject,
              json_extract(envelope, '$.data.claim') AS claim,
              json_extract(envelope, '$.data.verdict') AS verdict,
              json_extract(envelope, '$.data.agentId') AS agent_id,
              json_extract(envelope, '$.data.amountMicros') AS amount
       FROM events ${EVIDENCE_RECORD_JOIN}
       WHERE events.orgid = ?1 AND received_at >= ?2 AND received_at <= ?3 AND ${EVIDENCE_TYPES_SQL}
         AND publisher_org = ?1 AND type NOT LIKE 'com.admetos.%.verification.%' ${only} AND ${readableSql(6)}
       ORDER BY received_at DESC, seq DESC LIMIT ?5`,
    )
    .bind(orgid, w.from, w.to, JSON.stringify(agentIds ?? []), MAX_EVIDENCE_ROWS + 1, ...readableArgs(reader))
    .all<ClaimRow>();
  const facts: (ClaimFact | SpendFact)[] = [];
  for (const r of results.slice(0, MAX_EVIDENCE_ROWS)) {
    const f = claimOrSpendFact(r);
    if (f) facts.push(f);
  }
  return { facts, truncated: results.length > MAX_EVIDENCE_ROWS };
}

/**
 * The record an evidence event is about (a claim, a run), for the reader's audience check: evidence about a
 * record the reader may not read is left out of the ledger, as the record is left out of the graph.
 */
const EVIDENCE_RECORD_JOIN = "LEFT JOIN objects o ON o.orgid = events.orgid AND o.urn = events.subject";

/** Verification runs in the window, newest first, at most `MAX_EVIDENCE_ROWS`; only those about `subjects` when given. */
export async function readVerifications(db: D1Database, orgid: string, w: Window, subjects: readonly string[] | null, reader: Reader) {
  const only = subjects
    ? `AND (json_extract(envelope, '$.data.subjectUrn') IN (SELECT value FROM json_each(?4))
            OR EXISTS (SELECT 1 FROM json_each(envelope, '$.data.links') AS l
                       WHERE l.type = 'object' AND json_extract(l.value, '$.rel') = 'about' AND json_extract(l.value, '$.urn') IN (SELECT value FROM json_each(?4))))`
    : "";
  const { results } = await db
    .prepare(
      `SELECT seq, type, publisher_app, subject,
              json_extract(envelope, '$.data.subjectUrn') AS about,
              json_extract(envelope, '$.data.links') AS links,
              json_extract(envelope, '$.data.suite') AS suite
       FROM events ${EVIDENCE_RECORD_JOIN}
       WHERE events.orgid = ?1 AND received_at >= ?2 AND received_at <= ?3 AND ${EVIDENCE_TYPES_SQL}
         AND publisher_org = ?1 AND (type LIKE 'com.admetos.%.verification.passed' OR type LIKE 'com.admetos.%.verification.failed') ${only} AND ${readableSql(6)}
       ORDER BY received_at DESC, seq DESC LIMIT ?5`,
    )
    .bind(orgid, w.from, w.to, JSON.stringify(subjects ?? []), MAX_EVIDENCE_ROWS + 1, ...readableArgs(reader))
    .all<VerificationRow>();
  const facts: VerificationFact[] = [];
  for (const r of results.slice(0, MAX_EVIDENCE_ROWS)) {
    const f = verificationFact(r);
    if (f) facts.push(f);
  }
  return { facts, truncated: results.length > MAX_EVIDENCE_ROWS };
}

// ---- the ledger -----------------------------------------------------------

interface ClaimState {
  agent: string;
  capability: string;
  subject: string;
  made: boolean;
  outcome?: VerdictOutcome;
  gradedSeq: number;
}

/** One state per claim: made in the window, and its latest verdict. */
export function claimStates(facts: readonly (ClaimFact | SpendFact)[]): Map<string, ClaimState> {
  const out = new Map<string, ClaimState>();
  for (const f of facts) {
    if (f.kind === "spend") continue;
    const s = out.get(f.claim) ?? { agent: f.agent, capability: f.capability, subject: f.subject, made: false, gradedSeq: -1 };
    if (f.kind === "made") s.made = true;
    else if (f.seq > s.gradedSeq) {
      s.outcome = f.outcome!;
      s.gradedSeq = f.seq;
    }
    out.set(f.claim, s);
  }
  return out;
}

/** The ids an identity claims and spends as: every `agt_...` its URNs name. */
export function agentIdsOf(urns: readonly string[]): string[] {
  const ids = new Set<string>();
  for (const u of urns) {
    const id = parseUrn(u)?.id;
    if (id && AgentId.safeParse(id).success) ids.add(id);
  }
  return [...ids].sort();
}

export interface LedgerInput {
  id: string;
  urns: string[];
  records: NodeRecord[];
  claims: Map<string, ClaimState>;
  spend: readonly (ClaimFact | SpendFact)[];
  verifications: readonly VerificationFact[];
  window: Window;
  truncated: boolean;
}

/** One agent's entry from its identity and the window's evidence. Pure. */
export function ledgerEntry(input: LedgerInput): AgentFitness {
  const agentIds = agentIdsOf(input.urns);
  const mine = new Set(agentIds);
  const counts = zeroCounts();
  let made = 0;
  let open = 0;
  const niches = new Map<string, { made: number; open: number; counts: OutcomeCounts }>();
  const claimedAbout = new Set<string>();
  for (const s of input.claims.values()) {
    if (!mine.has(s.agent)) continue;
    claimedAbout.add(s.subject);
    const n = niches.get(s.capability) ?? { made: 0, open: 0, counts: zeroCounts() };
    if (s.made) {
      made++;
      n.made++;
      if (!s.outcome) {
        open++;
        n.open++;
      }
    }
    if (s.outcome) {
      counts[s.outcome]++;
      n.counts[s.outcome]++;
    }
    niches.set(s.capability, n);
  }

  const own = new Set(input.urns);
  const runs = new Map<string, VerificationFact>();
  for (const v of input.verifications) {
    if (!own.has(v.about) && !claimedAbout.has(v.about)) continue;
    const seen = runs.get(v.run);
    if (!seen || v.seq > seen.seq) runs.set(v.run, v);
  }
  let passed = 0;
  let failed = 0;
  const suites = new Map<string, { passed: number; failed: number }>();
  for (const v of runs.values()) {
    if (v.passed) passed++;
    else failed++;
    if (v.suite) {
      const s = suites.get(v.suite) ?? { passed: 0, failed: 0 };
      if (v.passed) s.passed++;
      else s.failed++;
      suites.set(v.suite, s);
    }
  }

  let windowMicros = 0;
  for (const f of input.spend) if (f.kind === "spend" && mine.has(f.agent)) windowMicros += f.micros;
  windowMicros = Math.max(0, windowMicros);

  const period = spendPeriod(input.window.to);
  const month = new Map<string, number>();
  for (const r of input.records) {
    const card = r.card as ObjectCard;
    if (card.is !== "agent" || !card.spend || card.spend.period !== period) continue;
    month.set(card.spend.currency, (month.get(card.spend.currency) ?? 0) + card.spend.micros);
  }

  const verification = { passed, failed };
  const fitness = fitnessOf(counts, verification);
  const named = input.records.find((r) => r.urn === input.id) ?? input.records.find((r) => r.card.is === "agent");
  const nicheList: FitnessNiche[] = [...niches.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([capability, n]) => ({ capability, made: n.made, open: n.open, counts: n.counts, calibration: scoreOf(n.counts) }));
  return {
    version: FITNESS_VERSION,
    id: input.id,
    title: named?.card.title ?? null,
    urns: input.urns,
    agentIds,
    window: { from: new Date(input.window.from).toISOString(), to: new Date(input.window.to).toISOString() },
    claims: { made, open, counts },
    calibration: scoreOf(counts),
    verification: { passed, failed, rate: scoreOf({ met: passed, missed: failed, refuted: 0, unevaluable: 0 }) },
    spend: {
      window: { currency: BILLING_CURRENCY, micros: windowMicros },
      month: { period, amounts: [...month.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([currency, micros]) => ({ currency, micros })) },
    },
    costPerHeld: costPerHeld(windowMicros, counts.met + passed),
    fitness,
    niches: nicheList,
    suites: [...suites.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([suite, s]) => ({ suite, ...s })),
    truncated: input.truncated,
  };
}

function isAgentNode(urns: readonly string[], records: readonly NodeRecord[]): boolean {
  return agentIdsOf(urns).length > 0 || records.some((r) => r.card.is === "agent");
}

/** One agent's ledger entry, by any URN it is known under. Null when the URN's node is not an agent, or not the reader's to read. */
export async function readAgentFitness(db: D1Database, orgid: string, urn: string, days: number, now: number, reader: Reader): Promise<AgentFitness | null> {
  const node = await readNode(db, orgid, urn, reader);
  if (!node || !isAgentNode(node.urns, node.records)) return null;
  const w = fitnessWindow(now, days);
  const ids = agentIdsOf(node.urns);
  const cs = ids.length ? await readClaimsAndSpend(db, orgid, w, ids, reader) : { facts: [], truncated: false };
  const claims = claimStates(cs.facts);
  const subjects = new Set(node.urns);
  for (const s of claims.values()) subjects.add(s.subject);
  const vs = await readVerifications(db, orgid, w, [...subjects], reader);
  return ledgerEntry({
    id: node.id,
    urns: node.urns,
    records: node.records,
    claims,
    spend: cs.facts,
    verifications: vs.facts,
    window: w,
    truncated: cs.truncated || vs.truncated || node.truncated === true,
  });
}

/**
 * Every agent with evidence in the window, ranked by `compareFitness`, at most
 * `limit`. Agents are found from what names them (claimants, billed agents,
 * verified agent records) and grouped by `same_as` in one walk.
 */
export async function readFitnessRanking(db: D1Database, orgid: string, days: number, limit: number, now: number, reader: Reader): Promise<{ agents: AgentFitness[]; truncated: boolean }> {
  const w = fitnessWindow(now, days);
  const [cs, vs] = await Promise.all([readClaimsAndSpend(db, orgid, w, null, reader), readVerifications(db, orgid, w, null, reader)]);
  const claims = claimStates(cs.facts);
  const seeds = new Set<string>();
  const named = new Set<string>();
  for (const s of claims.values()) named.add(s.agent);
  for (const f of cs.facts) if (f.kind === "spend") named.add(f.agent);
  // An Admetos agent id is Govern's record (ADR 0055): the same name products link `same_as` to.
  for (const id of named) seeds.add(`urn:admetos:govern:agent:${id}`);
  for (const v of vs.facts) if (parseUrn(v.about)?.kind === "agent") seeds.add(v.about);
  if (!seeds.size) return { agents: [], truncated: cs.truncated || vs.truncated };

  const { groups: all, truncated: cut } = await identities(db, orgid, [...seeds], reader);
  // A record the reader may not read is left out of the entry, its URN included, as `readNode` leaves it out.
  const hidden = await hiddenAmong(db, orgid, all.flat(), reader);
  const groups = all.filter((g) => g.some((u) => seeds.has(u))).map((g) => g.filter((u) => !hidden.has(u))).filter((g) => g.length > 0);
  const records = await liveRecords(db, orgid, groups.flat(), reader);
  const recordsByUrn = new Map(records.map((r) => [r.urn, r]));
  const truncated = cs.truncated || vs.truncated || cut;
  const agents: AgentFitness[] = [];
  for (const urns of groups) {
    const mine = urns.map((u) => recordsByUrn.get(u)).filter((r): r is NodeRecord => r !== undefined);
    agents.push(ledgerEntry({ id: canonical(urns), urns, records: mine, claims, spend: cs.facts, verifications: vs.facts, window: w, truncated }));
  }
  agents.sort(compareFitness);
  return { agents: agents.slice(0, Math.max(1, Math.min(MAX_RANKED, limit))), truncated };
}
