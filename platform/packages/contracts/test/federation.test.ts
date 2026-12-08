import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  AGENT_HOLD_TYPES,
  EVENT_TYPE_PATTERN,
  ObjectCard,
  agentHoldNoticeId,
  buildRegistry,
  effectiveStatus,
  holdNoticeApplies,
  matchesFilter,
  AGENT_HOLD_FILTER,
  type AgentHold,
  type RegistryRecord,
} from "../src/index.js";

const NOW = Date.UTC(2026, 11, 8, 12);
const card = (title: string, extra: Record<string, unknown> = {}) => ObjectCard.parse({ is: "agent", title, ...extra }) as RegistryRecord["card"];
const rec = (urn: string, title: string, extra: Record<string, unknown> = {}, time = NOW): RegistryRecord => ({ urn, app: urn.split(":")[2]!, card: card(title, extra), time });
const hold = (urn: string, kind: "pause" | "stop", seq = 1): AgentHold => ({ urn, kind, reason: "admin", by: "usr_admin01", at: new Date(NOW).toISOString(), seq });

const OP = "urn:admetos:operate:agent:a1";
const POD = "urn:admetos:podium:agent:p1";
const GOV = "urn:admetos:govern:agent:agt_helper0001";
const EXT = "urn:admetos:agents:external_agent:openai.asst1";

describe("agent federation (ADR 0055)", () => {
  it("announces holds as bus notices sources can subscribe to", () => {
    for (const t of Object.values(AGENT_HOLD_TYPES)) {
      expect(EVENT_TYPE_PATTERN.test(t)).toBe(true);
      expect(matchesFilter(AGENT_HOLD_FILTER, t)).toBe(true);
    }
  });

  it("keeps the agent card backward compatible and refuses a float or a bad period for spend", () => {
    expect(ObjectCard.safeParse({ is: "agent", title: "Old" }).success).toBe(true);
    expect(ObjectCard.safeParse({ is: "agent", title: "A", spend: { period: "2026-12", micros: 1.5, currency: "USD" } }).success).toBe(false);
    expect(ObjectCard.safeParse({ is: "agent", title: "A", spend: { period: "2026-13", micros: 1, currency: "USD" } }).success).toBe(false);
    expect(ObjectCard.safeParse({ is: "agent", title: "A", spend: { period: "2026-12", micros: 1, currency: "credits" } }).success).toBe(true);
  });

  it("the more restrictive of source and hold wins, both ways", () => {
    expect(effectiveStatus("active", null)).toBe("active");
    expect(effectiveStatus("active", { kind: "pause" })).toBe("paused");
    expect(effectiveStatus("stopped", { kind: "pause" })).toBe("stopped");
    expect(effectiveStatus("paused", { kind: "stop" })).toBe("stopped");
    expect(effectiveStatus(undefined, null)).toBe("active");
  });

  it("applies a hold notice only when newer than what was applied", () => {
    expect(holdNoticeApplies(null, 1)).toBe(true);
    expect(holdNoticeApplies(2, 2)).toBe(false);
    expect(holdNoticeApplies(2, 1)).toBe(false);
    expect(holdNoticeApplies(2, 3)).toBe(true);
  });

  it("names a hold change the same way every time", async () => {
    expect(await agentHoldNoticeId("org_a", OP, 1)).toBe(await agentHoldNoticeId("org_a", OP, 1));
    expect(await agentHoldNoticeId("org_a", OP, 1)).not.toBe(await agentHoldNoticeId("org_a", OP, 2));
  });

  it("joins records that name the same Govern agent, names it by Govern, and sums this month's spend once per source", () => {
    const entries = buildRegistry({
      records: [
        rec(OP, "Helper in Operate", { status: "active", health: "ok", spend: { period: "2026-12", micros: 300, currency: "credits" }, lastActiveAt: "2026-12-08T10:00:00Z" }),
        rec(POD, "Helper in Podium", { status: "active", health: "degraded", spend: { period: "2026-12", micros: 200, currency: "credits" }, lastActiveAt: "2026-12-08T11:00:00Z" }),
        rec(EXT, "Assistant", { platform: "openai", spend: { period: "2026-11", micros: 999, currency: "USD" } }),
      ],
      links: [
        { from: OP, to: GOV },
        { from: POD, to: GOV },
      ],
      holds: [],
      honouring: new Set(["operate"]),
      now: NOW,
    });
    expect(entries).toHaveLength(2);
    const helper = entries.find((e) => e.id === GOV)!;
    expect(helper.records.map((r) => r.urn)).toEqual([OP, POD]);
    expect(helper.unresolved).toEqual([GOV]);
    expect(helper.spend).toEqual([{ currency: "credits", micros: 500 }]);
    expect(helper.health).toBe("degraded");
    expect(helper.lastActiveAt).toBe("2026-12-08T11:00:00Z");
    expect(helper.governance).toBe("honoured");
    const ext = entries.find((e) => e.id === EXT)!;
    expect(ext.spend).toEqual([]);
    expect(ext.governance).toBe("observed");
    expect(ext.health).toBe("unknown");
  });

  it("a hold stops the whole agent, and is pending until its source answers", () => {
    const records = [rec(OP, "Helper", { status: "active" }), rec(POD, "Helper", { status: "active" })];
    const links = [{ from: OP, to: POD }];
    let [e] = buildRegistry({ records, links, holds: [hold(POD, "stop")], honouring: new Set(), now: NOW });
    expect(e!.status).toBe("stopped");
    expect(e!.records.find((r) => r.urn === POD)).toMatchObject({ status: "stopped", holdPending: true, sourceStatus: "active" });
    [e] = buildRegistry({ records: [records[0]!, rec(POD, "Helper", { status: "stopped" })], links, holds: [hold(POD, "stop")], honouring: new Set(), now: NOW });
    expect(e!.records.find((r) => r.urn === POD)!.holdPending).toBe(false);
  });

  it("ignores identity claimed by a record that is not an agent", () => {
    const entries = buildRegistry({ records: [rec(OP, "A"), rec(POD, "B")], links: [{ from: "urn:admetos:operate:task:t1", to: POD }, { from: "urn:admetos:operate:task:t1", to: OP }], holds: [], honouring: new Set(), now: NOW });
    expect(entries).toHaveLength(2);
  });

  it("is the same whatever order records, links and holds arrive in (property)", () => {
    const urns = [OP, POD, GOV, EXT, "urn:admetos:scalar:agent:s1", "urn:admetos:symbolic:agent:y1"];
    const arb = fc.record({
      records: fc.uniqueArray(fc.constantFrom(...urns), { minLength: 1 }),
      links: fc.array(fc.tuple(fc.constantFrom(...urns), fc.constantFrom(...urns)), { maxLength: 8 }),
      holds: fc.array(fc.tuple(fc.constantFrom(...urns), fc.constantFrom("pause" as const, "stop" as const), fc.integer({ min: 1, max: 5 })), { maxLength: 4 }),
    });
    fc.assert(
      fc.property(arb, fc.integer(), ({ records, links, holds }, seed) => {
        const input = {
          records: records.map((u, i) => rec(u, `Agent ${i % 3}`, { status: i % 2 ? "paused" : "active", spend: { period: "2026-12", micros: i * 10, currency: "credits" } })),
          links: links.map(([from, to]) => ({ from, to })),
          holds: holds.map(([u, k, s]) => hold(u, k, s)),
          honouring: new Set(["operate"]),
          now: NOW,
        };
        const shuffle = <T>(xs: readonly T[]) => [...xs].map((x, i) => [x, (i * 7919 + seed) % 101] as const).sort((a, b) => a[1] - b[1]).map(([x]) => x);
        const a = buildRegistry(input);
        const b = buildRegistry({ ...input, records: shuffle(input.records), links: shuffle(input.links), holds: shuffle(input.holds) });
        expect(b).toEqual(a);
        // Every record appears in exactly one entry, and spend is never counted twice.
        const seen = a.flatMap((e) => e.records.map((r) => r.urn));
        expect(new Set(seen).size).toBe(seen.length);
        expect(seen.length).toBe(records.length);
        const total = a.reduce((n, e) => n + (e.spend[0]?.micros ?? 0), 0);
        expect(total).toBe(input.records.reduce((n, r) => n + (r.card.spend?.micros ?? 0), 0));
      }),
      { seed: 20261208, numRuns: 200 },
    );
  });
});
