import { mcpDigest } from "@admetos/contracts";
import { validLimits, type Limit, type RateDecision, type RateLimiter } from "@admetos/sdk/ratelimit";
import { readJson, record } from "@admetos/sdk/mcp-wire";

/** Exact theoretical arrival time, expressed as until - credit / rate
 * milliseconds. An integral deadline also makes expiry an indexed seek. */
export type Arrival = { until: number; credit: number; rate: number };
type Plan = { ok: true; next: Arrival[] } | Extract<RateDecision, { ok: false }>;
const MAX_WINDOW = 86_400_000;

/** Plan against one clock and one snapshot. Commit either every new
 * arrival or none. Each unit costs W ticks and each elapsed ms repays
 * max ticks. Avoid multiplying epoch time by the configured rate. */
export function planCharge(limits: readonly Limit[], units: number, now: number, prior: readonly (Arrival | undefined)[]): Plan {
  if (!validLimits(limits) || limits.length !== prior.length || new Set(limits.map(l => l.key)).size !== limits.length ||
      !Number.isInteger(units) || units < 1 || units > 8 || !Number.isSafeInteger(now) ||
      now < 0 || now > Number.MAX_SAFE_INTEGER - MAX_WINDOW) throw new Error("Invalid charge");
  const next: Arrival[] = [];
  let refused: { key: string; wait: number } | undefined;
  for (let i = 0; i < limits.length; i++) {
    const { max: rate, windowSeconds, key } = limits[i]!;
    const window = windowSeconds * 1000;
    const p = prior[i];
    let debt = 0;
    if (p) {
      if (!Number.isSafeInteger(p.until) || p.until < 0 || p.until - now > MAX_WINDOW ||
          !Number.isInteger(p.rate) || p.rate < 1 || p.rate > 1_000_000 ||
          !Number.isInteger(p.credit) || p.credit < 0 || p.credit >= p.rate) throw new Error("Invalid arrival");
      // On a rate change preserve the prior arrival, rounding forward
      // by less than one new tick. Expired debt costs nothing.
      if (p.until > now) debt = (p.until - now) * rate - Math.floor(p.credit * rate / p.rate);
    }
    const total = debt + units * window;
    const excess = total - window * rate;
    if (excess > 0) {
      const wait = Math.ceil(excess / rate);
      if (!refused || wait > refused.wait) refused = { key, wait };
    } else {
      const delay = Math.ceil(total / rate);
      next.push({ until: now + delay, credit: delay * rate - total, rate });
    }
  }
  if (refused) return { ok: false, key: refused.key, retryAfterSeconds: Math.ceil(refused.wait / 1000) };
  return { ok: true, next };
}

/** Local gateways use the same admission rule. Never evict active
 * debt to make room for a new key. Production requires RATE_LIMITER. */
export function memoryGatewayLimiter(now = Date.now, capacity = 50_000): RateLimiter {
  const balances = new Map<string, Arrival>();
  const takeUnits = async (_scope: string, limits: readonly Limit[], units: number): Promise<RateDecision> => {
    const at = now();
    const plan = planCharge(limits, units, at, limits.map(l => balances.get(l.key)));
    if (!plan.ok) return plan;
    if (balances.size + limits.length > capacity) {
      for (const [key, row] of balances) if (row.until <= at) balances.delete(key);
      if (balances.size + limits.filter(l => !balances.has(l.key)).length > capacity) throw new Error("Counter capacity reached");
    }
    plan.next.forEach((v, i) => balances.set(limits[i]!.key, v));
    return { ok: true };
  };
  return { take: (scope, limits) => takeUnits(scope, limits, 1), takeUnits };
}

interface Storage {
  sql: { exec(query: string, ...values: (string | number)[]): { toArray(): Record<string, unknown>[] } };
  transactionSync<T>(callback: () => T): T;
  getAlarm(): Promise<number | null>;
  setAlarm(at: number): Promise<void>;
}

const BATCH = 512;
const SWEEP_MS = 60_000;

/** One SQLite-backed object per workspace or address bucket. Same
 * binding and class as the original ephemeral counter. A rolling
 * upgrade still counts old /take requests in the same transaction. */
export class RateLimitCounter {
  private readonly storage: Storage;
  constructor(state: { storage: Storage }) {
    this.storage = state.storage;
    this.storage.sql.exec(`create table if not exists quota (
      digest text primary key, deadline integer not null,
      credit integer not null, rate integer not null)`);
    this.storage.sql.exec("create index if not exists quota_deadline on quota(deadline)");
  }

  async fetch(request: Request): Promise<Response> {
    const weighted = request.url === "https://ratelimit.invalid/take-units";
    if (request.method !== "POST" || (!weighted && request.url !== "https://ratelimit.invalid/take")) {
      return new Response(null, { status: 404 });
    }
    const body = await readJson(request, 16 * 1024, request.signal).catch(() => null);
    const invalid = () => new Response(null, { status: 400 });
    if (!record(body)) return invalid();
    const limits = weighted ? body.buckets : body.limits;
    const units = weighted ? body.units : 1;
    if (weighted ? body.version !== 1 || Object.keys(body).length !== 3 : Object.keys(body).length !== 1) return invalid();
    if (!validLimits(limits) || typeof units !== "number" || !Number.isInteger(units) || units < 1 || units > 8 ||
        new Set(limits.map(l => l.key)).size !== limits.length) return invalid();

    // This private protocol carries only gateway-generated limit keys.
    // An address object has just one bucket. Keep even the address
    // digest out of its database. Subject keys are pseudonymous.
    const keys = await Promise.all(limits.map(l =>
      mcpDigest(["quota", 1, l.key.startsWith("mcp:unauthenticated:ip:") ? "ip" : l.key])));
    if (new Set(keys).size !== keys.length) return invalid();
    if (await this.storage.getAlarm() === null) await this.storage.setAlarm(Date.now() + SWEEP_MS);
    const answer = this.storage.transactionSync((): RateDecision => {
      const now = Date.now();
      const rows = this.storage.sql.exec(
        `select digest, deadline, credit, rate from quota where digest in (${keys.map(() => "?").join(",")})`, ...keys,
      ).toArray();
      const stored = new Map(rows.map(row => [row.digest, {
        until: row.deadline as number, credit: row.credit as number, rate: row.rate as number,
      }]));
      const plan = planCharge(limits, units, now, keys.map(k => stored.get(k)));
      if (!plan.ok) return plan;
      this.storage.sql.exec(
        `insert into quota(digest, deadline, credit, rate) values ${keys.map(() => "(?,?,?,?)").join(",")}
         on conflict(digest) do update set deadline=excluded.deadline, credit=excluded.credit, rate=excluded.rate`,
        ...plan.next.flatMap((p, i) => [keys[i]!, p.until, p.credit, p.rate]),
      );
      return { ok: true };
    });
    return Response.json(weighted ? { ...answer, units } : answer);
  }

  async alarm() {
    const at = Date.now();
    this.storage.sql.exec(
      `delete from quota where rowid in (select rowid from quota where deadline<=? order by deadline limit ${BATCH})`, at,
    );
    const next = this.storage.sql.exec("select deadline from quota order by deadline limit 1").toArray()[0]?.deadline;
    if (typeof next === "number") await this.storage.setAlarm(next <= at ? at + 1000 : Math.min(at + SWEEP_MS, next + 10_000));
  }
}
