import { describe, expect, it } from "vitest";
import { LedgerEntry, type EventEnvelope } from "@admetos/contracts";
import { drainOutbox } from "../src/outbox.js";
import { AGENT, OPERATOR, ORG_A, ORG_B, harness, token } from "./harness.js";

type H = ReturnType<typeof harness>;

const operatorToken = () => token({ role: "owner", scope: "org:admin wallet:read", sub: OPERATOR });
const reverse = async (h: H, entryId: string, body: Record<string, unknown>, tok?: string) =>
  h.call("POST", `/v1/operator/entries/${entryId}/reversals`, tok ?? (await operatorToken()), { reason: "duplicate charge", ...body });

async function charged(h: H, credits: number, orgId = ORG_A) {
  const r = await h.call("POST", "/v1/usage", await token({ orgId }), { idempotencyKey: `u-${crypto.randomUUID()}`, credits, meter: "web_search", agentId: AGENT });
  expect(r.status).toBe(201);
  return r.body.entry.id as string;
}

const lines = (h: H, kind: string) => h.raw.prepare("SELECT * FROM ledger WHERE kind = ? ORDER BY seq").all(kind) as Record<string, any>[];

describe("reversals", () => {
  it("gives a charge back to the wallet as a new line that names it, and records who did it", async () => {
    const h = harness();
    await h.fund(ORG_A, 100);
    const usage = await charged(h, 30);
    const r = await reverse(h, usage, { idempotencyKey: "rev-1", credits: 10 });
    expect(r.status).toBe(201);
    const entry = LedgerEntry.parse(r.body.entry);
    expect(entry).toMatchObject({ kind: "reversal", amountMicros: 10_000, heldMicros: 0, ref: usage, agentId: AGENT, meter: "web_search", description: "duplicate charge", balanceAfterMicros: 80_000 });
    expect(r.body).toMatchObject({ reversedMicros: 10_000, remainingMicros: 20_000 });
    // The original line is untouched; the workspace sees the reversal in its ledger.
    expect(h.raw.prepare("SELECT amount_micros FROM ledger WHERE id = ?").get(usage)).toEqual({ amount_micros: -30_000 });
    expect((await h.call("GET", "/v1/ledger", await token({}))).body.entries.at(-1).id).toBe(entry.id);
    expect(h.raw.prepare("SELECT actor, action, org_id, target FROM audit_log").all()).toEqual([{ actor: OPERATOR, action: "ledger.reversed", org_id: ORG_A, target: usage }]);
    const inv = h.invariants(ORG_A);
    expect(inv).toMatchObject({ balance: 80_000, cachedBalance: 80_000 });

    const published: EventEnvelope[] = [];
    await drainOutbox(h.d1, { publish: async (_o, e) => void published.push(...e) }, h.state.clock);
    const reversed = published.find((e) => e.type === "com.admetos.billing.entry.reversed")!;
    expect(reversed.data).toMatchObject({ kind: "reversal", amountMicros: 10_000 });
    expect((reversed.data as { links: unknown[] }).links).toContainEqual({ urn: `urn:admetos:billing:entry:${usage}`, rel: "about" });
  });

  it("never gives back more than the line moved, less earlier reversals", async () => {
    const h = harness();
    await h.fund(ORG_A, 100);
    const usage = await charged(h, 30);
    expect((await reverse(h, usage, { idempotencyKey: "a", credits: 31 })).body).toMatchObject({ error: "over_reversal", remainingMicros: 30_000 });
    expect((await reverse(h, usage, { idempotencyKey: "b", credits: 20 })).status).toBe(201);
    const over = await reverse(h, usage, { idempotencyKey: "c", credits: 11 });
    expect(over.status).toBe(409);
    expect(over.body).toMatchObject({ error: "over_reversal", remainingMicros: 10_000 });
    expect((await reverse(h, usage, { idempotencyKey: "d", micros: 10_000 })).body.remainingMicros).toBe(0);
    expect((await reverse(h, usage, { idempotencyKey: "e", micros: 1 })).body.error).toBe("over_reversal");
    expect(h.invariants(ORG_A).balance).toBe(100_000);
    expect(lines(h, "reversal")).toHaveLength(2);
  });

  it("never gives back more than the line moved when reversals race", async () => {
    const h = harness();
    await h.fund(ORG_A, 100);
    const usage = await charged(h, 30);
    const rs = await Promise.all(Array.from({ length: 6 }, (_, i) => reverse(h, usage, { idempotencyKey: `race-${i}`, credits: 20 })));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 409).every((r) => r.body.error === "over_reversal")).toBe(true);
    expect(h.invariants(ORG_A).balance).toBe(90_000);
  });

  it("is idempotent on the key: a retry answers the first reversal, a changed body is a conflict", async () => {
    const h = harness();
    await h.fund(ORG_A, 100);
    const usage = await charged(h, 30);
    const first = await reverse(h, usage, { idempotencyKey: "same", credits: 5 });
    const again = await reverse(h, usage, { idempotencyKey: "same", credits: 5 });
    expect(again.status).toBe(200);
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    expect(again.body.entry.id).toBe(first.body.entry.id);
    const twins = await Promise.all(Array.from({ length: 4 }, () => reverse(h, usage, { idempotencyKey: "twin", credits: 5 })));
    expect(new Set(twins.map((r) => r.body.entry.id)).size).toBe(1);
    expect((await reverse(h, usage, { idempotencyKey: "same", credits: 6 })).body.error).toBe("idempotency_conflict");
    expect(lines(h, "reversal")).toHaveLength(2);
    expect(h.invariants(ORG_A).balance).toBe(80_000);
  });

  it("takes back a credit only while the wallet still has it available", async () => {
    const h = harness();
    const imported = (await h.fund(ORG_A, 100)).body.entry.id as string;
    await charged(h, 70);
    const short = await reverse(h, imported, { idempotencyKey: "r1", credits: 50 });
    expect(short.status).toBe(409);
    expect(short.body.error).toBe("insufficient_funds");
    expect(lines(h, "reversal")).toHaveLength(0);
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM reversal_limits").get()).toEqual({ n: 0 });
    // The refused key is not used up.
    const ok = await reverse(h, imported, { idempotencyKey: "r1", credits: 30 });
    expect(ok.status).toBe(201);
    expect(ok.body.entry).toMatchObject({ amountMicros: -30_000, balanceAfterMicros: 0 });
    expect(h.invariants(ORG_A).balance).toBe(0);
  });

  it("refuses lines that move no money, and reversals of reversals", async () => {
    const h = harness();
    await h.fund(ORG_A, 100);
    const t = await token({});
    const hold = (await h.call("POST", "/v1/holds", t, { idempotencyKey: "h", credits: 10 })).body.hold;
    await h.call("POST", `/v1/holds/${hold.id}/release`, t);
    const usage = await charged(h, 5);
    const rev = (await reverse(h, usage, { idempotencyKey: "x", credits: 5 })).body.entry.id;
    for (const kind of ["hold", "release"]) {
      expect((await reverse(h, lines(h, kind)[0]!.id, { idempotencyKey: `k-${kind}`, credits: 1 })).body.error).toBe("not_reversible");
    }
    expect((await reverse(h, rev, { idempotencyKey: "k-rev", credits: 1 })).body.error).toBe("not_reversible");
    expect((await reverse(h, "led_doesnotexist000000000000", { idempotencyKey: "k-none", credits: 1 })).status).toBe(404);
  });

  it("reverses in the line's own workspace, whichever workspace the operator's token names", async () => {
    const h = harness();
    await h.fund(ORG_B, 100);
    const usage = await charged(h, 10, ORG_B);
    expect((await reverse(h, usage, { idempotencyKey: "cross", credits: 10 })).status).toBe(201);
    expect(h.invariants(ORG_B).balance).toBe(100_000);
    expect(h.invariants(ORG_A).lines).toBe(0);
  });

  it("is refused to everyone but a listed operator, and changes nothing", async () => {
    const h = harness();
    await h.fund(ORG_A, 100);
    const usage = await charged(h, 10);
    expect((await h.call("POST", `/v1/operator/entries/${usage}/reversals`, null, { idempotencyKey: "n", credits: 1, reason: "x" })).status).toBe(401);
    for (const t of [
      await token({ scope: "wallet:read wallet:charge org:admin" }),
      await token({ role: "owner", scope: "org:admin wallet:read" }),
      await token({ role: "admin", scope: "wallet:read", sub: OPERATOR }),
      await token({ role: "member", scope: "org:admin", sub: OPERATOR }),
    ]) {
      expect((await reverse(h, usage, { idempotencyKey: "n", credits: 1 }, t)).status).toBe(403);
    }
    expect((await reverse(h, usage, { idempotencyKey: "n", credits: 1, reason: "" })).status).toBe(400);
    expect((await reverse(h, usage, { idempotencyKey: "n", credits: 1.5 })).status).toBe(400);
    expect((await reverse(h, usage, { idempotencyKey: "n", micros: -1 })).status).toBe(400);
    expect(lines(h, "reversal")).toHaveLength(0);
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM audit_log").get()).toEqual({ n: 0 });
  });

  it("keeps reversals and the audit log append-only", async () => {
    const h = harness();
    await h.fund(ORG_A, 100);
    const usage = await charged(h, 10);
    await reverse(h, usage, { idempotencyKey: "ao", credits: 1 });
    expect(() => h.raw.prepare("UPDATE reversals SET amount_micros = 5").run()).toThrow(/append-only/);
    expect(() => h.raw.prepare("DELETE FROM reversals").run()).toThrow(/append-only/);
    expect(() => h.raw.prepare("UPDATE audit_log SET actor = 'someone'").run()).toThrow(/append-only/);
    expect(() => h.raw.prepare("DELETE FROM audit_log").run()).toThrow(/append-only/);
    expect(() => h.raw.prepare("UPDATE reversal_limits SET reversed_micros = 20000").run()).toThrow(/reversal_limit/);
  });
});

describe("reversals and budgets", () => {
  const admin = () => token({ role: "admin", scope: "org:admin wallet:read" });
  const budget = async (h: H, subject: Record<string, unknown>, window: string, limitCredits: number) =>
    expect((await h.call("PUT", "/v1/budgets", await admin(), { subject, window, limitCredits })).status).toBe(200);
  const used = async (h: H) =>
    Object.fromEntries(((await h.call("GET", "/v1/budgets", await token({}))).body.budgets as any[]).map((b) => [`${b.subject.kind}:${b.window}`, b.usedMicros]));

  it("gives a reversed charge back to the budgets it counted against, so the agent can spend again", async () => {
    const h = harness();
    await h.fund(ORG_A, 200);
    await budget(h, { kind: "agent", agentId: AGENT }, "day", 40);
    await budget(h, { kind: "org" }, "month", 100);
    const usage = await charged(h, 30);
    // At its daily cap: another 20 is refused.
    const twenty = async () => h.call("POST", "/v1/usage", await token({}), { idempotencyKey: `u-${crypto.randomUUID()}`, credits: 20, meter: "web_search", agentId: AGENT });
    expect((await twenty()).body.error).toBe("budget_exceeded");

    const r = await reverse(h, usage, { idempotencyKey: "rb-1", credits: 30 });
    expect(r.status).toBe(201);
    expect(await used(h)).toEqual({ "agent:day": 0, "org:month": 0 });
    expect(JSON.parse(h.raw.prepare("SELECT detail FROM audit_log WHERE action = 'ledger.reversed'").get()!.detail as string)).toMatchObject({ budgetsRestored: 2 });
    expect((await twenty()).status).toBe(201);
  });

  it("leaves a window that has closed as it was, and restores the ones still open", async () => {
    const h = harness();
    await h.fund(ORG_A, 200);
    await budget(h, { kind: "agent", agentId: AGENT }, "day", 100);
    await budget(h, { kind: "org" }, "month", 100);
    await budget(h, { kind: "app", app: "operate" }, "total", 100);
    const usage = await charged(h, 30);
    const day = (ws: string) => (h.raw.prepare("SELECT used_micros FROM budget_counters WHERE window_start = ?").get(ws) as { used_micros: number }).used_micros;

    h.state.clock += 24 * 3600 * 1000; // the next day, the same month
    expect((await reverse(h, usage, { idempotencyKey: "rb-2", credits: 10 })).status).toBe(201);
    expect(day("2026-12-07")).toBe(30_000); // yesterday is history
    expect(day("2026-12")).toBe(20_000);
    expect(day("total")).toBe(20_000);

    h.state.clock = Date.UTC(2027, 0, 2, 12); // next month: only the total is still open
    expect((await reverse(h, usage, { idempotencyKey: "rb-3", credits: 10 })).status).toBe(201);
    expect(day("2026-12")).toBe(20_000);
    expect(day("total")).toBe(10_000);
  });

  it("gives a reversed capture back to the budgets its hold reserved against", async () => {
    const h = harness();
    await h.fund(ORG_A, 200);
    await budget(h, { kind: "agent", agentId: AGENT }, "day", 100);
    const t = await token({});
    const hold = await h.call("POST", "/v1/holds", t, { idempotencyKey: "h-1", credits: 50, agentId: AGENT });
    const cap = await h.call("POST", `/v1/holds/${hold.body.hold.id}/capture`, t, { idempotencyKey: "c-1", credits: 40, final: true });
    expect(cap.status).toBe(201);
    expect(await used(h)).toEqual({ "agent:day": 40_000 });
    expect((await reverse(h, cap.body.entry.id, { idempotencyKey: "rb-4", credits: 15 })).status).toBe(201);
    expect(await used(h)).toEqual({ "agent:day": 25_000 });
  });

  it("restores only budgets the charge counted against, and none for a credit taken back", async () => {
    const h = harness();
    const funded = await h.fund(ORG_A, 200);
    const usage = await charged(h, 30); // no budget yet: it counted against none
    await budget(h, { kind: "org" }, "month", 100);
    await charged(h, 10);
    expect((await reverse(h, usage, { idempotencyKey: "rb-5", credits: 30 })).status).toBe(201);
    expect(await used(h)).toEqual({ "org:month": 10_000 });
    expect((await reverse(h, funded.body.entry.id, { idempotencyKey: "rb-6", credits: 50 })).status).toBe(201);
    expect(await used(h)).toEqual({ "org:month": 10_000 });
  });
});

