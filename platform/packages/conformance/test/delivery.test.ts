import { describe, expect, it } from "vitest";
import {
  claimDelivery,
  DEFAULT_DELIVERY_POLICY,
  DELIVERY_RULES,
  checkDelivery,
  newDelivery,
  publishVerdict,
  redriveDelivery,
  retryDelayMs,
  settleDelivery,
  type DeliveryState,
  type FakePlatform,
  type PublisherUnderTest,
} from "../src/index.js";

/**
 * The executable form of ADR 0060: a reference outbox built only from the
 * contract's pure rules passes every delivery rule, and each common way a
 * product's publisher goes wrong fails the rule that names it.
 */

type Flaw = "fire-and-forget" | "fresh-id-per-attempt" | "retry-forever" | "no-deadline" | "silent" | "retry-refusals" | "hammer";

interface Row extends DeliveryState {
  envelope: Record<string, unknown>;
}

const hex = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");

function referencePublisher(flaws: Flaw[] = []): PublisherUnderTest {
  const has = (f: Flaw) => flaws.includes(f);
  const rows: Row[] = [];
  let seq = 0;

  const call = async (platform: FakePlatform, url: string, init: RequestInit) => {
    const traceId = hex(16);
    const signal = has("no-deadline") ? undefined : AbortSignal.timeout(DEFAULT_DELIVERY_POLICY.callTimeoutMs);
    const path = new URL(url).pathname;
    try {
      const res = await platform.fetch(url, { ...init, ...(signal ? { signal } : {}), headers: { ...(init.headers as Record<string, string>), traceparent: `00-${traceId}-${hex(8)}-01` } });
      if (!has("silent")) console.log(`admetos: ${init.method} ${path} trace=${traceId} -> ${res.status}`);
      return res;
    } catch (err) {
      if (!has("silent")) console.log(`admetos: ${init.method} ${path} trace=${traceId} -> failed`);
      throw err;
    }
  };

  const attempt = async (platform: FakePlatform, envelope: Record<string, unknown>): Promise<{ status: number | null; body?: unknown }> => {
    try {
      const tok = await call(platform, `${platform.issuer}/oauth2/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${btoa("desk:secret")}` },
        body: new URLSearchParams({ grant_type: "client_credentials", org: "org_test0001", scope: "events:publish" }).toString(),
      });
      if (!tok.ok) return { status: tok.status };
      const { access_token } = (await tok.json()) as { access_token: string };
      const sent = has("fresh-id-per-attempt") ? { ...envelope, id: `evt_${hex(8)}`, idempotencykey: `desk_${hex(8)}` } : envelope;
      const res = await call(platform, `${platform.eventsUrl}/v1/events`, {
        method: "POST",
        headers: { authorization: `Bearer ${access_token}`, "content-type": "application/json" },
        body: JSON.stringify({ events: [sent] }),
      });
      return { status: res.status, body: await res.json().catch(() => undefined) };
    } catch {
      return { status: null };
    }
  };

  const drain = async (platform: FakePlatform, now: number) => {
    for (const row of rows) {
      const claimId = hex(8);
      const claimed = has("hammer") && row.status === "pending" ? { ...row, claimId } : claimDelivery(row, now, claimId);
      if (!claimed) continue;
      Object.assign(row, claimed);
      const { status, body } = await attempt(platform, row.envelope);
      let verdict = publishVerdict(status, body);
      if (has("retry-refusals") && verdict === "dead") verdict = "retry";
      const policy = has("retry-forever") ? { ...DEFAULT_DELIVERY_POLICY, maxAttempts: Number.MAX_SAFE_INTEGER } : DEFAULT_DELIVERY_POLICY;
      const settled = settleDelivery(row, claimId, verdict, now, status === null ? "network" : `bus HTTP ${status}`, policy);
      if (settled) Object.assign(row, settled, has("hammer") && settled.status === "pending" ? { nextAttemptAt: now } : {});
    }
  };

  return {
    async change(platform) {
      const n = ++seq;
      const envelope = {
        specversion: "1.0",
        id: `evt_desk_${n.toString().padStart(4, "0")}`,
        source: "adm://desk",
        type: "com.admetos.desk.ticket.closed",
        subject: `urn:admetos:desk:ticket:t${n}`,
        time: new Date(0).toISOString(),
        datacontenttype: "application/json",
        data: { ticket: `t${n}` },
        orgid: "org_test0001",
        actortype: "system",
        actorid: "desk",
        idempotencykey: `desk_ticket_closed_t${n}`,
      };
      if (has("fire-and-forget")) {
        // Published after the commit from memory: nothing is kept to retry.
        await attempt(platform, envelope);
        return;
      }
      rows.push({ ...newDelivery(Date.now()), envelope });
      await drain(platform, Date.now());
    },
    recover: drain,
    async deadLetters() {
      return rows
        .filter((r) => r.status === "dead" || r.redrivenAt !== undefined)
        .map((r) => ({
          eventId: r.envelope.id as string,
          type: r.envelope.type as string,
          subject: r.envelope.subject as string,
          orgid: r.envelope.orgid as string,
          attempts: Math.max(1, r.attempts),
          error: r.lastError ?? "",
          failedAt: r.deadAt ?? 0,
          ...(r.redrivenAt !== undefined ? { redrivenAt: r.redrivenAt } : {}),
        }));
    },
    async redrive(eventId, now) {
      const row = rows.find((r) => r.envelope.id === eventId);
      const back = row && redriveDelivery(row, now);
      if (row && back) Object.assign(row, back);
    },
  };
}

const run = (flaws: Flaw[] = []) => checkDelivery({ app: "desk", fresh: () => referencePublisher(flaws), now: Date.now() + 60_000 });
const failing = async (flaws: Flaw[]) => (await run(flaws)).filter((r) => !r.ok).map((r) => r.id);

describe("delivery contract (ADR 0060)", () => {
  it("reads the bus's answers the same way everywhere", () => {
    expect(publishVerdict(202)).toBe("published");
    expect(publishVerdict(null)).toBe("retry");
    expect(publishVerdict(503)).toBe("retry");
    expect(publishVerdict(401)).toBe("retry");
    expect(publishVerdict(429)).toBe("retry");
    expect(publishVerdict(429, { code: "unlinked_budget" })).toBe("dead");
    expect(publishVerdict(422, { code: "cycle" })).toBe("dead");
    expect(publishVerdict(400)).toBe("dead");
    expect(publishVerdict(403)).toBe("dead");
  });

  it("backs off, bounds the attempts and keeps the last error", () => {
    expect([1, 2, 3, 8, 30].map((n) => retryDelayMs(n))).toEqual([30_000, 60_000, 120_000, 3_600_000, 3_600_000]);
    let row: DeliveryState = newDelivery(0);
    for (let i = 0; i < DEFAULT_DELIVERY_POLICY.maxAttempts; i++) {
      const claimed = claimDelivery(row, row.nextAttemptAt, "c");
      expect(claimed).not.toBeNull();
      expect(claimDelivery(claimed!, row.nextAttemptAt, "other")).toBeNull();
      row = settleDelivery(claimed!, "c", "retry", row.nextAttemptAt, "bus HTTP 503")!;
    }
    expect(row.status).toBe("dead");
    expect(row.lastError).toBe("bus HTTP 503");
    expect(settleDelivery(row, undefined, "published", 1)).toBeNull();
    const back = redriveDelivery(row, 5)!;
    expect(back).toMatchObject({ status: "pending", attempts: 0, nextAttemptAt: 5, redrivenAt: 5 });
  });

  it("a lapsed lease settles nothing", () => {
    const row = claimDelivery(newDelivery(0), 0, "first")!;
    const stolen = claimDelivery({ ...row, nextAttemptAt: 0 }, 1, "second")!;
    expect(settleDelivery(stolen, "first", "published", 2)).toBeNull();
    expect(settleDelivery(stolen, "second", "published", 2)!.status).toBe("sent");
  });

  it("a reference outbox built from the contract passes every rule", async () => {
    const results = await run();
    expect(results.map((r) => r.id)).toEqual([...DELIVERY_RULES]);
    expect(results.filter((r) => !r.ok)).toEqual([]);
  });

  it("publishing from memory after the commit loses the event", async () => {
    expect(await failing(["fire-and-forget"])).toContain("delivery.change-survives-crash");
  });

  it("a fresh id per attempt is caught", async () => {
    expect(await failing(["fresh-id-per-attempt"])).toContain("delivery.identity-stable");
  });

  it("retrying forever is caught, and so is the missing dead letter", async () => {
    expect(await failing(["retry-forever"])).toEqual(expect.arrayContaining(["delivery.attempts-bounded", "delivery.dead-letter-listed"]));
  });

  it("retrying a refusal is caught", async () => {
    expect(await failing(["retry-refusals"])).toContain("delivery.refusal-not-retried");
  });

  it("retrying at once is caught", async () => {
    expect(await failing(["hammer"])).toContain("delivery.backoff-respected");
  });

  it("a call without a deadline, or without a log line, is caught", async () => {
    expect(await failing(["no-deadline"])).toEqual(["delivery.calls-have-deadlines"]);
    expect(await failing(["silent"])).toEqual(["delivery.calls-logged"]);
  });

  it("a rule named not applicable needs a reason", async () => {
    const results = await checkDelivery({ app: "desk", fresh: () => referencePublisher(["silent"]), notApplicable: { "delivery.calls-logged": "logs go to a sink the test cannot read" } });
    expect(results.find((r) => r.id === "delivery.calls-logged")).toMatchObject({ ok: true, notApplicable: "logs go to a sink the test cannot read" });
    const empty = await checkDelivery({ app: "desk", fresh: () => referencePublisher(), notApplicable: { "delivery.calls-logged": " " } });
    expect(empty.find((r) => r.id === "delivery.calls-logged")!.ok).toBe(false);
  });
});
