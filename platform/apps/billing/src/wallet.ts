import {
  CREDIT_MICROS,
  microsToCredits,
  type BillingError,
  type Budget,
  type BudgetRequest,
  type BudgetSubject,
  type BudgetWindow,
  type Hold,
  type LedgerEntry,
  type LedgerKind,
  type Wallet,
} from "@admetos/contracts";

/**
 * The wallet's ledger operations. Every write is one D1 batch (one SQLite
 * transaction): the ledger line, the cached totals, the budget counters, the
 * idempotency row and the outbox row commit together or not at all. Money is
 * guarded by the schema itself (`wallet_funds`, `budget_ceiling`), so two
 * requests racing for the last credit cannot both win, whatever order their
 * reads ran in. Holds are guarded by an optimistic version.
 */

export type Outcome<T> =
  | { ok: true; status: 200 | 201; value: T; replayed: boolean }
  | { ok: false; status: 402 | 403 | 404 | 409 | 503; error: BillingError | "not_found"; message: string; detail?: Record<string, unknown> };

/** Who is writing: the org every row is filtered by, and the app (manifest id) the token names. */
export interface Principal {
  orgId: string;
  app: string;
}

type Stmt = D1PreparedStatement;

const ID_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

export function newId(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  let out = "";
  for (const b of bytes) out += ID_ALPHABET[b % 62];
  return `${prefix}_${out}`;
}

/** The UTC window a budget counts in at `now`. */
export function windowStart(period: BudgetWindow, now: number): string {
  if (period === "total") return "total";
  const iso = new Date(now).toISOString();
  return period === "day" ? iso.slice(0, 10) : iso.slice(0, 7);
}

/** A stable fingerprint of a request body: same key, different body is a conflict. */
export function fingerprint(route: string, body: unknown): string {
  return JSON.stringify([route, canonical(body)]);
}

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .filter(([, x]) => x !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, x]) => [k, canonical(x)]),
    );
  }
  return v;
}

/** Which named constraint refused a batch. */
export function constraintOf(err: unknown): "funds" | "budget" | "duplicate_request" | "unique" | null {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes("wallet_funds") || msg.includes("wallet_held")) return "funds";
  if (msg.includes("budget_ceiling")) return "budget";
  if (/UNIQUE constraint failed: requests\./.test(msg)) return "duplicate_request";
  if (msg.includes("UNIQUE constraint failed")) return "unique";
  return null;
}

// ---- statements ------------------------------------------------------------

/** A condition every statement of a guarded batch repeats, so the whole batch is a no-op once it is false. */
export interface Guard {
  sql: string;
  binds: (string | number)[];
}

function where(guard: Guard | undefined): { sql: string; binds: (string | number)[] } {
  return guard ? { sql: ` AND ${guard.sql}`, binds: guard.binds } : { sql: "", binds: [] };
}

export function ensureWallet(db: D1Database, orgId: string, now: number): Stmt {
  return db
    .prepare("INSERT INTO wallets (org_id, currency, balance_micros, held_micros, created_at, updated_at) VALUES (?, 'USD', 0, 0, ?, ?) ON CONFLICT (org_id) DO NOTHING")
    .bind(orgId, now, now);
}

export function moveWallet(db: D1Database, orgId: string, balanceDelta: number, heldDelta: number, now: number, guard?: Guard): Stmt {
  const w = where(guard);
  return db
    .prepare(`UPDATE wallets SET balance_micros = balance_micros + ?, held_micros = held_micros + ?, updated_at = ? WHERE org_id = ?${w.sql}`)
    .bind(balanceDelta, heldDelta, now, orgId, ...w.binds);
}

export interface LedgerLine {
  id: string;
  orgId: string;
  kind: LedgerKind;
  amount: number;
  held: number;
  app?: string | null;
  agentId?: string | null;
  holdId?: string | null;
  meter?: string | null;
  quantity?: string | null;
  description?: string | null;
  ref?: string | null;
}

/** The ledger line with the wallet's totals as they stand after the preceding update in the same batch, plus its outbox row. */
export function appendLine(db: D1Database, line: LedgerLine, now: number, guard?: Guard): Stmt[] {
  const w = where(guard);
  return [
    db
      .prepare(
        `INSERT INTO ledger (id, org_id, kind, amount_micros, held_delta_micros, balance_after, held_after,
                             app, agent_id, hold_id, meter, quantity, description, ref, created_at)
         SELECT ?, org_id, ?, ?, ?, balance_micros, held_micros, ?, ?, ?, ?, ?, ?, ?, ? FROM wallets WHERE org_id = ?${w.sql}`,
      )
      .bind(
        line.id,
        line.kind,
        line.amount,
        line.held,
        line.app ?? null,
        line.agentId ?? null,
        line.holdId ?? null,
        line.meter ?? null,
        line.quantity ?? null,
        line.description ?? null,
        line.ref ?? null,
        now,
        line.orgId,
        ...w.binds,
      ),
    db
      .prepare("INSERT INTO outbox (ledger_id, org_id, created_at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM ledger WHERE id = ?)")
      .bind(line.id, line.orgId, now, line.id),
  ];
}

function recordRequest(db: D1Database, p: Principal, key: string, route: string, fp: string, resultId: string, now: number, guard?: Guard): Stmt {
  const w = where(guard);
  return db
    .prepare(
      `INSERT INTO requests (org_id, app, idem_key, route, fingerprint, result_id, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ? WHERE 1 = 1${w.sql}`,
    )
    .bind(p.orgId, p.app, key, route, fp, resultId, now, ...w.binds);
}

interface CounterRef {
  budgetId: string;
  windowStart: string;
  limit: number | null;
}

/** Spending or holding more: checked against the budget's current limit by `budget_ceiling`. */
function counterUp(db: D1Database, orgId: string, c: CounterRef, used: number, held: number): Stmt {
  return db
    .prepare(
      `INSERT INTO budget_counters (org_id, budget_id, window_start, used_micros, held_micros, ceiling_micros)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (budget_id, window_start) DO UPDATE SET
         used_micros = used_micros + excluded.used_micros,
         held_micros = held_micros + excluded.held_micros,
         ceiling_micros = excluded.ceiling_micros`,
    )
    .bind(orgId, c.budgetId, c.windowStart, used, held, c.limit);
}

/** Moving held to spent, or releasing: never more in total, so never refused by a lowered limit. */
function counterSettle(db: D1Database, budgetId: string, ws: string, usedDelta: number, heldDelta: number, guard: Guard): Stmt {
  return db
    .prepare(
      `UPDATE budget_counters SET used_micros = used_micros + ?, held_micros = held_micros + ?, ceiling_micros = NULL
       WHERE budget_id = ? AND window_start = ? AND ${guard.sql}`,
    )
    .bind(usedDelta, heldDelta, budgetId, ws, ...guard.binds);
}

/**
 * Giving back spending a reversed charge counted (ADR 0022, update): never
 * below zero, and never refused by a lowered limit, since it only lowers the
 * total.
 */
export function counterRestore(db: D1Database, budgetId: string, ws: string, micros: number): Stmt {
  return db
    .prepare("UPDATE budget_counters SET used_micros = MAX(0, used_micros - ?), ceiling_micros = NULL WHERE budget_id = ? AND window_start = ?")
    .bind(micros, budgetId, ws);
}

/** Whether a counter's window (`2026-12-07`, `2026-12` or `total`) is still the one its budget counts in at `now`. */
export function windowOpen(ws: string, now: number): boolean {
  return ws === "total" || ws === windowStart("day", now) || ws === windowStart("month", now);
}

// ---- reads -----------------------------------------------------------------

interface WalletRow {
  balance_micros: number;
  held_micros: number;
}

export async function readWallet(db: D1Database, orgId: string): Promise<Wallet> {
  const row = await db.prepare("SELECT balance_micros, held_micros FROM wallets WHERE org_id = ?").bind(orgId).first<WalletRow>();
  const balance = row?.balance_micros ?? 0;
  const held = row?.held_micros ?? 0;
  return { orgId, currency: "USD", balanceMicros: balance, heldMicros: held, availableMicros: balance - held, availableCredits: microsToCredits(balance - held) };
}

interface LedgerRow {
  id: string;
  org_id: string;
  seq: number;
  kind: LedgerKind;
  amount_micros: number;
  held_delta_micros: number;
  balance_after: number;
  held_after: number;
  app: string | null;
  agent_id: string | null;
  hold_id: string | null;
  meter: string | null;
  quantity: string | null;
  description: string | null;
  ref: string | null;
  created_at: number;
}

export function toEntry(r: LedgerRow): LedgerEntry {
  return {
    id: r.id,
    kind: r.kind,
    amountMicros: r.amount_micros,
    heldMicros: r.held_delta_micros,
    balanceAfterMicros: r.balance_after,
    heldAfterMicros: r.held_after,
    app: r.app,
    agentId: r.agent_id,
    holdId: r.hold_id,
    meter: r.meter,
    quantity: r.quantity,
    description: r.description,
    ref: r.ref,
    at: new Date(r.created_at).toISOString(),
  };
}

export async function readEntry(db: D1Database, orgId: string, id: string): Promise<LedgerRow | null> {
  return db.prepare("SELECT * FROM ledger WHERE org_id = ? AND id = ?").bind(orgId, id).first<LedgerRow>();
}

export async function listLedger(db: D1Database, orgId: string, after: string | undefined, limit: number): Promise<{ entries: LedgerEntry[]; next: string | null } | null> {
  let afterSeq = 0;
  if (after) {
    const row = await readEntry(db, orgId, after);
    if (!row) return null;
    afterSeq = row.seq;
  }
  const { results } = await db
    .prepare("SELECT * FROM ledger WHERE org_id = ? AND seq > ? ORDER BY seq LIMIT ?")
    .bind(orgId, afterSeq, limit)
    .all<LedgerRow>();
  return { entries: results.map(toEntry), next: results.length === limit ? results[results.length - 1]!.id : null };
}

interface HoldRow {
  id: string;
  org_id: string;
  app: string;
  agent_id: string | null;
  meter: string | null;
  description: string | null;
  amount_micros: number;
  captured_micros: number;
  state: Hold["state"];
  counters: string;
  version: number;
  expires_at: number;
}

export function toHold(r: HoldRow): Hold {
  const open = r.state === "open";
  return {
    id: r.id,
    state: r.state,
    amountMicros: r.amount_micros,
    capturedMicros: r.captured_micros,
    remainingMicros: open ? r.amount_micros - r.captured_micros : 0,
    agentId: r.agent_id,
    meter: r.meter,
    expiresAt: new Date(r.expires_at).toISOString(),
  };
}

export async function readHold(db: D1Database, p: Principal, id: string): Promise<HoldRow | null> {
  return db.prepare("SELECT * FROM holds WHERE id = ? AND org_id = ? AND app = ?").bind(id, p.orgId, p.app).first<HoldRow>();
}

interface BudgetRow {
  id: string;
  subject_kind: BudgetSubject["kind"];
  subject_id: string;
  period: BudgetWindow;
  limit_micros: number | null;
  per_action_micros: number | null;
}

function subjectOf(r: BudgetRow): BudgetSubject {
  if (r.subject_kind === "app") return { kind: "app", app: r.subject_id };
  if (r.subject_kind === "agent") return { kind: "agent", agentId: r.subject_id };
  return { kind: "org" };
}

function subjectKey(s: BudgetSubject): [BudgetSubject["kind"], string] {
  return s.kind === "app" ? ["app", s.app] : s.kind === "agent" ? ["agent", s.agentId] : ["org", ""];
}

export async function listBudgets(db: D1Database, orgId: string, now: number): Promise<Budget[]> {
  const { results } = await db.prepare("SELECT * FROM budgets WHERE org_id = ? ORDER BY subject_kind, subject_id, period").bind(orgId).all<BudgetRow>();
  return Promise.all(results.map((r) => budgetView(db, r, now)));
}

async function budgetView(db: D1Database, r: BudgetRow, now: number): Promise<Budget> {
  const c = await db
    .prepare("SELECT used_micros, held_micros FROM budget_counters WHERE budget_id = ? AND window_start = ?")
    .bind(r.id, windowStart(r.period, now))
    .first<{ used_micros: number; held_micros: number }>();
  return {
    id: r.id,
    subject: subjectOf(r),
    window: r.period,
    limitCredits: r.limit_micros === null ? null : r.limit_micros / CREDIT_MICROS,
    perActionCredits: r.per_action_micros === null ? null : r.per_action_micros / CREDIT_MICROS,
    usedMicros: c?.used_micros ?? 0,
    heldMicros: c?.held_micros ?? 0,
  };
}

/** The budgets that bound a write: the org's, the app's and, when an agent spends, the agent's. */
async function applicableBudgets(db: D1Database, p: Principal, agentId: string | null | undefined): Promise<BudgetRow[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM budgets WHERE org_id = ?
         AND (subject_kind = 'org' OR (subject_kind = 'app' AND subject_id = ?) OR (subject_kind = 'agent' AND subject_id = ?))`,
    )
    .bind(p.orgId, p.app, agentId ?? "\u0000")
    .all<BudgetRow>();
  return results;
}

function perActionRefusal(budgets: BudgetRow[], micros: number): Outcome<never> | null {
  const over = budgets.filter((b) => b.per_action_micros !== null && micros > b.per_action_micros);
  if (!over.length) return null;
  return {
    ok: false,
    status: 403,
    error: "over_per_action_cap",
    message: "a single charge or hold may not exceed its per-action cap",
    detail: { budgets: over.map((b) => ({ id: b.id, subject: subjectOf(b), window: b.period, perActionCredits: b.per_action_micros! / CREDIT_MICROS })) },
  };
}

async function budgetRefusal(db: D1Database, budgets: BudgetRow[], micros: number, now: number): Promise<Outcome<never>> {
  const over: Budget[] = [];
  for (const b of budgets) {
    if (b.limit_micros === null) continue;
    const view = await budgetView(db, b, now);
    if (view.usedMicros + view.heldMicros + micros > b.limit_micros) over.push(view);
  }
  return { ok: false, status: 403, error: "budget_exceeded", message: "this would exceed a budget", detail: { budgets: over } };
}

function counterRefs(budgets: BudgetRow[], now: number): CounterRef[] {
  return budgets.map((b) => ({ budgetId: b.id, windowStart: windowStart(b.period, now), limit: b.limit_micros }));
}

async function shortfall(db: D1Database, orgId: string, micros: number): Promise<number> {
  const w = await readWallet(db, orgId);
  return Math.max(micros - w.availableMicros, 1);
}

function insufficient(short: number): Outcome<never> {
  return { ok: false, status: 402, error: "insufficient_funds", message: "the workspace wallet cannot cover this", detail: { shortfallMicros: short } };
}

// ---- idempotency -----------------------------------------------------------

type Prior = { kind: "none" } | { kind: "replay"; resultId: string } | { kind: "conflict" };

export async function prior(db: D1Database, p: Principal, key: string, route: string, fp: string): Promise<Prior> {
  const row = await db
    .prepare("SELECT route, fingerprint, result_id FROM requests WHERE org_id = ? AND app = ? AND idem_key = ?")
    .bind(p.orgId, p.app, key)
    .first<{ route: string; fingerprint: string; result_id: string }>();
  if (!row) return { kind: "none" };
  if (row.route !== route || row.fingerprint !== fp) return { kind: "conflict" };
  return { kind: "replay", resultId: row.result_id };
}

const CONFLICT: Outcome<never> = {
  ok: false,
  status: 409,
  error: "idempotency_conflict",
  message: "this idempotency key was used for a different request",
};

// ---- usage -----------------------------------------------------------------

export interface ChargeInput {
  idempotencyKey: string;
  micros: number;
  agentId?: string | undefined;
  meter: string;
  quantity?: string | undefined;
  description?: string | undefined;
  /** The parsed body, fingerprinted for the idempotency check. */
  body: unknown;
}

/** Charge the wallet now. Exactly once per idempotency key. */
export async function charge(db: D1Database, p: Principal, input: ChargeInput, now: number): Promise<Outcome<LedgerEntry>> {
  const route = "usage";
  const fp = fingerprint(route, input.body);
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = await prior(db, p, input.idempotencyKey, route, fp);
    if (before.kind === "conflict") return CONFLICT;
    if (before.kind === "replay") return replayEntry(db, p, before.resultId);

    const budgets = await applicableBudgets(db, p, input.agentId);
    const cap = perActionRefusal(budgets, input.micros);
    if (cap) return cap;

    const id = newId("led");
    const refs = counterRefs(budgets, now);
    const stmts: Stmt[] = [
      ensureWallet(db, p.orgId, now),
      recordRequest(db, p, input.idempotencyKey, route, fp, id, now),
      moveWallet(db, p.orgId, -input.micros, 0, now),
      ...refs.map((c) => counterUp(db, p.orgId, c, input.micros, 0)),
      ...appendLine(db, { id, orgId: p.orgId, kind: "usage", amount: -input.micros, held: 0, app: p.app, agentId: input.agentId, meter: input.meter, quantity: input.quantity, description: input.description }, now),
    ];
    // Which budgets this charge counted against, as a hold records its own: a reversal gives the amount back to them (reversals.ts).
    if (refs.length) {
      stmts.push(
        db.prepare("INSERT INTO charge_counters (ledger_id, org_id, counters) VALUES (?, ?, ?)").bind(id, p.orgId, JSON.stringify(refs.map((r) => [r.budgetId, r.windowStart]))),
      );
    }
    try {
      await db.batch(stmts);
    } catch (err) {
      const c = constraintOf(err);
      if (c === "duplicate_request") continue; // a concurrent twin won; answer its result
      if (c === "funds") {
        if (attempt === 0 && (await sweepExpired(db, now, p.orgId)) > 0) continue;
        return insufficient(await shortfall(db, p.orgId, input.micros));
      }
      if (c === "budget") return budgetRefusal(db, budgets, input.micros, now);
      throw err;
    }
    const row = await readEntry(db, p.orgId, id);
    return { ok: true, status: 201, value: toEntry(row!), replayed: false };
  }
  const after = await prior(db, p, input.idempotencyKey, route, fp);
  if (after.kind === "replay") return replayEntry(db, p, after.resultId);
  if (after.kind === "conflict") return CONFLICT;
  return insufficient(await shortfall(db, p.orgId, input.micros));
}

async function replayEntry(db: D1Database, p: Principal, id: string): Promise<Outcome<LedgerEntry>> {
  const row = await readEntry(db, p.orgId, id);
  if (!row) throw new Error(`idempotency row points at a missing ledger entry ${id}`);
  return { ok: true, status: 200, value: toEntry(row), replayed: true };
}

// ---- holds -----------------------------------------------------------------

export interface HoldInput {
  idempotencyKey: string;
  micros: number;
  agentId?: string | undefined;
  meter?: string | undefined;
  description?: string | undefined;
  ttlSeconds: number;
  body: unknown;
}

/** Reserve the most a job may cost. Counts against the wallet and every applicable budget until captured or released. */
export async function placeHold(db: D1Database, p: Principal, input: HoldInput, now: number): Promise<Outcome<Hold>> {
  const route = "hold";
  const fp = fingerprint(route, input.body);
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = await prior(db, p, input.idempotencyKey, route, fp);
    if (before.kind === "conflict") return CONFLICT;
    if (before.kind === "replay") return replayHold(db, p, before.resultId);

    const budgets = await applicableBudgets(db, p, input.agentId);
    const cap = perActionRefusal(budgets, input.micros);
    if (cap) return cap;

    const id = newId("hld");
    const refs = counterRefs(budgets, now);
    const stmts: Stmt[] = [
      ensureWallet(db, p.orgId, now),
      recordRequest(db, p, input.idempotencyKey, route, fp, id, now),
      db
        .prepare(
          `INSERT INTO holds (id, org_id, app, agent_id, meter, description, amount_micros, captured_micros, state, counters, version, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'open', ?, 0, ?, ?)`,
        )
        .bind(id, p.orgId, p.app, input.agentId ?? null, input.meter ?? null, input.description ?? null, input.micros, JSON.stringify(refs.map((r) => [r.budgetId, r.windowStart])), now + input.ttlSeconds * 1000, now),
      moveWallet(db, p.orgId, 0, input.micros, now),
      ...refs.map((c) => counterUp(db, p.orgId, c, 0, input.micros)),
      ...appendLine(db, { id: newId("led"), orgId: p.orgId, kind: "hold", amount: 0, held: input.micros, app: p.app, agentId: input.agentId, holdId: id, meter: input.meter, description: input.description }, now),
    ];
    try {
      await db.batch(stmts);
    } catch (err) {
      const c = constraintOf(err);
      if (c === "duplicate_request") continue;
      if (c === "funds") {
        if (attempt === 0 && (await sweepExpired(db, now, p.orgId)) > 0) continue;
        return insufficient(await shortfall(db, p.orgId, input.micros));
      }
      if (c === "budget") return budgetRefusal(db, budgets, input.micros, now);
      throw err;
    }
    const row = await readHold(db, p, id);
    return { ok: true, status: 201, value: toHold(row!), replayed: false };
  }
  const after = await prior(db, p, input.idempotencyKey, route, fp);
  if (after.kind === "replay") return replayHold(db, p, after.resultId);
  if (after.kind === "conflict") return CONFLICT;
  return insufficient(await shortfall(db, p.orgId, input.micros));
}

async function replayHold(db: D1Database, p: Principal, id: string): Promise<Outcome<Hold>> {
  const row = await readHold(db, p, id);
  if (!row) throw new Error(`idempotency row points at a missing hold ${id}`);
  return { ok: true, status: 200, value: toHold(row), replayed: true };
}

const NOT_FOUND: Outcome<never> = { ok: false, status: 404, error: "not_found", message: "no such hold in this workspace for this app" };
/** How often a hold write re-reads after losing an optimistic race before giving up. */
const MAX_HOLD_RACES = 8;

export interface CaptureInput {
  idempotencyKey: string;
  micros: number;
  meter?: string | undefined;
  quantity?: string | undefined;
  description?: string | undefined;
  final: boolean;
  body: unknown;
}

export interface CaptureResult {
  hold: Hold;
  entry: LedgerEntry;
}

/** Charge part or all of a hold. Never more than the hold, never twice for one key. */
export async function capture(db: D1Database, p: Principal, holdId: string, input: CaptureInput, now: number): Promise<Outcome<CaptureResult>> {
  const route = `capture:${holdId}`;
  const fp = fingerprint(route, input.body);
  for (let race = 0; race < MAX_HOLD_RACES; race++) {
    const before = await prior(db, p, input.idempotencyKey, route, fp);
    if (before.kind === "conflict") return CONFLICT;
    if (before.kind === "replay") {
      const entry = await readEntry(db, p.orgId, before.resultId);
      const hold = await readHold(db, p, holdId);
      return { ok: true, status: 200, value: { hold: toHold(hold!), entry: toEntry(entry!) }, replayed: true };
    }

    const h = await readHold(db, p, holdId);
    if (!h) return NOT_FOUND;
    if (h.state !== "open") return { ok: false, status: 409, error: "hold_not_open", message: `the hold is ${h.state}` };
    if (h.expires_at <= now) return { ok: false, status: 409, error: "hold_expired", message: "the hold expired; its reservation is being released" };
    if (h.captured_micros + input.micros > h.amount_micros) {
      return { ok: false, status: 409, error: "over_hold", message: "a capture may not exceed what the hold has left", detail: { remainingMicros: h.amount_micros - h.captured_micros } };
    }
    const done = input.final || h.captured_micros + input.micros === h.amount_micros;
    const rest = done ? h.amount_micros - h.captured_micros - input.micros : 0;
    const guard: Guard = { sql: "EXISTS (SELECT 1 FROM holds WHERE id = ? AND version = ?)", binds: [h.id, h.version] };
    const counters = JSON.parse(h.counters) as [string, string][];
    const captureId = newId("led");
    const stmts: Stmt[] = [
      recordRequest(db, p, input.idempotencyKey, route, fp, captureId, now, guard),
      moveWallet(db, p.orgId, -input.micros, -input.micros, now, guard),
      ...counters.map(([b, ws]) => counterSettle(db, b, ws, input.micros, -input.micros, guard)),
      ...appendLine(
        db,
        { id: captureId, orgId: p.orgId, kind: "capture", amount: -input.micros, held: -input.micros, app: p.app, agentId: h.agent_id, holdId: h.id, meter: input.meter ?? h.meter, quantity: input.quantity, description: input.description },
        now,
        guard,
      ),
    ];
    if (rest > 0) {
      stmts.push(
        moveWallet(db, p.orgId, 0, -rest, now, guard),
        ...counters.map(([b, ws]) => counterSettle(db, b, ws, 0, -rest, guard)),
        ...appendLine(db, { id: newId("led"), orgId: p.orgId, kind: "release", amount: 0, held: -rest, app: p.app, agentId: h.agent_id, holdId: h.id, meter: h.meter }, now, guard),
      );
    }
    stmts.push(
      db
        .prepare(
          `UPDATE holds SET captured_micros = captured_micros + ?, state = ?, version = version + 1, settled_at = ?
           WHERE id = ? AND version = ?`,
        )
        .bind(input.micros, done ? "captured" : "open", done ? now : null, h.id, h.version),
    );
    let results: D1Result[];
    try {
      results = await db.batch(stmts);
    } catch (err) {
      if (constraintOf(err) === "duplicate_request") continue;
      throw err;
    }
    if ((results[results.length - 1]?.meta.changes ?? 0) === 0) continue; // another write moved the hold first; re-read
    const entry = await readEntry(db, p.orgId, captureId);
    const hold = await readHold(db, p, holdId);
    return { ok: true, status: 201, value: { hold: toHold(hold!), entry: toEntry(entry!) }, replayed: false };
  }
  return { ok: false, status: 409, error: "hold_not_open", message: "the hold kept changing; retry" };
}

/** Release what a hold has left. Releasing a settled hold answers it as it is. */
export async function release(db: D1Database, p: Principal, holdId: string, now: number): Promise<Outcome<Hold>> {
  for (let race = 0; race < MAX_HOLD_RACES; race++) {
    const h = await readHold(db, p, holdId);
    if (!h) return NOT_FOUND;
    if (h.state !== "open") return { ok: true, status: 200, value: toHold(h), replayed: true };
    if (await settleRest(db, h, "released", now)) {
      const after = await readHold(db, p, holdId);
      return { ok: true, status: 200, value: toHold(after!), replayed: false };
    }
  }
  return { ok: false, status: 409, error: "hold_not_open", message: "the hold kept changing; retry" };
}

/** Close an open hold, returning what it has left to the wallet and its budgets. False when another write got there first. */
async function settleRest(db: D1Database, h: HoldRow, state: "released" | "expired", now: number): Promise<boolean> {
  const rest = h.amount_micros - h.captured_micros;
  const guard: Guard = { sql: "EXISTS (SELECT 1 FROM holds WHERE id = ? AND version = ?)", binds: [h.id, h.version] };
  const counters = JSON.parse(h.counters) as [string, string][];
  const stmts: Stmt[] = [];
  if (rest > 0) {
    stmts.push(
      moveWallet(db, h.org_id, 0, -rest, now, guard),
      ...counters.map(([b, ws]) => counterSettle(db, b, ws, 0, -rest, guard)),
      ...appendLine(
        db,
        { id: newId("led"), orgId: h.org_id, kind: "release", amount: 0, held: -rest, app: h.app, agentId: h.agent_id, holdId: h.id, meter: h.meter, description: state === "expired" ? "hold expired" : null },
        now,
        guard,
      ),
    );
  }
  stmts.push(
    db.prepare("UPDATE holds SET state = ?, version = version + 1, settled_at = ? WHERE id = ? AND version = ?").bind(state, now, h.id, h.version),
  );
  const results = await db.batch(stmts);
  return (results[results.length - 1]?.meta.changes ?? 0) > 0;
}

/** Release holds past their expiry (the cron; and a refused write, once, before it answers 402). Returns how many it closed. */
export async function sweepExpired(db: D1Database, now: number, orgId?: string, limit = 200): Promise<number> {
  const q = orgId
    ? db.prepare("SELECT * FROM holds WHERE state = 'open' AND expires_at <= ? AND org_id = ? ORDER BY expires_at LIMIT ?").bind(now, orgId, limit)
    : db.prepare("SELECT * FROM holds WHERE state = 'open' AND expires_at <= ? ORDER BY expires_at LIMIT ?").bind(now, limit);
  const { results } = await q.all<HoldRow>();
  let closed = 0;
  for (const h of results) if (await settleRest(db, h, "expired", now)) closed++;
  return closed;
}

// ---- credits in ------------------------------------------------------------

/**
 * Statements that add money to a wallet: a ledger `topup` or `import` line
 * with its outbox row. The caller adds the rows that make the credit
 * happen at most once (a payment, an import record) to the same batch.
 */
export function creditStatements(db: D1Database, line: Omit<LedgerLine, "held">, now: number, guard?: Guard): Stmt[] {
  if (line.amount <= 0) throw new Error("a credit must be positive");
  return [ensureWallet(db, line.orgId, now), moveWallet(db, line.orgId, line.amount, 0, now, guard), ...appendLine(db, { ...line, held: 0 }, now, guard)];
}

// ---- budgets ---------------------------------------------------------------

export async function putBudget(db: D1Database, orgId: string, req: BudgetRequest, setBy: string, now: number): Promise<Budget> {
  const [kind, subjectId] = subjectKey(req.subject);
  const limit = req.limitCredits === null ? null : req.limitCredits * CREDIT_MICROS;
  const per = req.perActionCredits === null ? null : req.perActionCredits * CREDIT_MICROS;
  await db
    .prepare(
      `INSERT INTO budgets (id, org_id, subject_kind, subject_id, period, limit_micros, per_action_micros, set_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (org_id, subject_kind, subject_id, period) DO UPDATE SET
         limit_micros = excluded.limit_micros, per_action_micros = excluded.per_action_micros,
         set_by = excluded.set_by, updated_at = excluded.updated_at`,
    )
    .bind(newId("bdg"), orgId, kind, subjectId, req.window, limit, per, setBy, now)
    .run();
  const row = await db
    .prepare("SELECT * FROM budgets WHERE org_id = ? AND subject_kind = ? AND subject_id = ? AND period = ?")
    .bind(orgId, kind, subjectId, req.window)
    .first<BudgetRow>();
  return budgetView(db, row!, now);
}

/** Remove a budget. Its counters stay, so holds placed under it still settle. */
export async function deleteBudget(db: D1Database, orgId: string, id: string): Promise<boolean> {
  const r = await db.prepare("DELETE FROM budgets WHERE org_id = ? AND id = ?").bind(orgId, id).run();
  return (r.meta.changes ?? 0) > 0;
}
