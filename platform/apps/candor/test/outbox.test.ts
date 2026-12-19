import { describe, expect, it } from "vitest";
import { DEFAULT_DELIVERY_POLICY, type EventEnvelope } from "@admetos/contracts";
import { createEvent } from "@admetos/sdk/events";
import { deadLetters, drainOutbox, enqueue, pruneOutbox, redrive, type BusPublisher } from "../src/outbox.js";
import { pruneExpired } from "../src/retention.js";
import { testD1 } from "./d1.js";

const T0 = Date.UTC(2026, 11, 19, 12, 0, 0);
const ORG = "org_acme0001";

const event = (n: number) =>
  createEvent({ source: "adm://candor", type: "com.admetos.candor.evidence.added", subject: `urn:admetos:candor:evidence:ev_${n}`, orgid: ORG, actortype: "system", actorid: "candor", data: { org: ORG, evidenceId: `ev_${n}` } }) as EventEnvelope;

/** A bus that answers from a script and records every envelope it was given. */
function scriptedBus(...answers: (number | null)[]) {
  const got: EventEnvelope[] = [];
  const bus: BusPublisher = {
    async publish(_org, e) {
      got.push(e);
      const status = answers.length ? answers.shift()! : 202;
      if (status === null) throw new Error("network down");
      return { status, body: status === 422 ? { code: "cycle" } : {} };
    },
  };
  return { bus, got };
}

describe("the outbox (ADR 0060)", () => {
  it("publishes once, keeping the envelope id and idempotency key across retries", async () => {
    const { d1, raw } = testD1();
    const e = event(1);
    await d1.batch([enqueue(d1, e, T0)]);
    const { bus, got } = scriptedBus(503, null, 202);
    expect(await drainOutbox(d1, bus, T0)).toBe(0);
    // Backing off: nothing is attempted again at the same instant.
    expect(await drainOutbox(d1, bus, T0)).toBe(0);
    expect(got).toHaveLength(1);
    expect(await drainOutbox(d1, bus, T0 + DEFAULT_DELIVERY_POLICY.baseDelayMs)).toBe(0);
    expect(await drainOutbox(d1, bus, T0 + 10 * 60_000)).toBe(1);
    expect(new Set(got.map((g) => `${g.id}|${g.idempotencykey ?? ""}`)).size).toBe(1);
    expect(raw.prepare("SELECT status, attempts FROM outbox").all()).toEqual([{ status: "sent", attempts: 3 }]);
  });

  it("turns a refusal into a dead letter at once, lists it without its data, and redrives it", async () => {
    const { d1 } = testD1();
    await d1.batch([enqueue(d1, event(2), T0)]);
    const { bus } = scriptedBus(422);
    await drainOutbox(d1, bus, T0);
    const dead = await deadLetters(d1, ORG);
    expect(dead).toEqual([{ eventId: expect.any(String), type: "com.admetos.candor.evidence.added", subject: "urn:admetos:candor:evidence:ev_2", orgid: ORG, attempts: 1, error: "bus answered 422", failedAt: T0 }]);
    expect(JSON.stringify(dead)).not.toContain("evidenceId");
    expect(await redrive(d1, dead[0]!.eventId, T0 + 1000)).toBe(true);
    expect(await drainOutbox(d1, bus, T0 + 1000)).toBe(1);
    expect(await deadLetters(d1, ORG)).toEqual([]);
  });

  it("stops after the policy's attempts in a long outage", async () => {
    const { d1, raw } = testD1();
    await d1.batch([enqueue(d1, event(3), T0)]);
    const { bus, got } = scriptedBus(...Array(50).fill(503));
    for (let h = 0; h < 96; h++) await drainOutbox(d1, bus, T0 + h * 3600_000);
    expect(got).toHaveLength(DEFAULT_DELIVERY_POLICY.maxAttempts);
    expect(raw.prepare("SELECT status FROM outbox").all()).toEqual([{ status: "dead" }]);
  });

  it("is written in the same batch as the change: a failing change queues nothing", async () => {
    const { d1, raw } = testD1();
    await expect(d1.batch([enqueue(d1, event(4), T0), d1.prepare("INSERT INTO nowhere VALUES (1)")])).rejects.toThrow();
    expect(raw.prepare("SELECT count(*) AS n FROM outbox").all()).toEqual([{ n: 0 }]);
  });

  it("prunes sent rows after 7 days and keeps dead letters", async () => {
    const { d1, raw } = testD1();
    await d1.batch([enqueue(d1, event(5), T0), enqueue(d1, event(6), T0)]);
    await drainOutbox(d1, scriptedBus(202, 400).bus, T0);
    expect(await pruneOutbox(d1, T0 + 8 * 24 * 3600_000)).toBe(1);
    expect(raw.prepare("SELECT status FROM outbox").all()).toEqual([{ status: "dead" }]);
  });
});

describe("retention of short-lived rows", () => {
  it("prunes expired sessions and codes, and dedupe rows after 7 days", async () => {
    const { d1, raw } = testD1();
    const iso = (ms: number) => new Date(ms).toISOString();
    raw.exec(`
      INSERT INTO member_sessions (org_id, id_hash, account_sub, expires_at, created_at) VALUES ('${ORG}', 'old', 'usr_a', '${iso(T0 - 1)}', '${iso(T0 - 9)}'), ('${ORG}', 'live', 'usr_a', '${iso(T0 + 60_000)}', '${iso(T0)}');
      INSERT INTO otp_codes (org_id, email_hmac, code_hash, expires_at, created_at) VALUES ('${ORG}', 'e1', 'c1', '${iso(T0 - 1)}', '${iso(T0 - 9)}');
      INSERT INTO received_events (org_id, event_id, type, received_at) VALUES ('${ORG}', 'ev_old', 't', '${iso(T0 - 8 * 24 * 3600_000)}'), ('${ORG}', 'ev_new', 't', '${iso(T0)}');
    `);
    expect(await pruneExpired(d1, T0)).toBe(3);
    expect(raw.prepare("SELECT id_hash FROM member_sessions").all()).toEqual([{ id_hash: "live" }]);
    expect(raw.prepare("SELECT event_id FROM received_events").all()).toEqual([{ event_id: "ev_new" }]);
  });
});
