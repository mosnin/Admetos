import { describe, expect, it } from "vitest";
import type { EventEnvelope } from "@admetos/contracts";
import { inTrace } from "@admetos/sdk/trace";
import { drainOutbox, pruneOutbox } from "../src/outbox.js";
import { ORG, world } from "./harness.js";

describe("the outbox", () => {
  it("publishes as the vault, once, in order, and keeps a failing batch for the next run", async () => {
    const w = await world();
    await w.grant(await w.addCard());
    const sent: { org: string; events: EventEnvelope[] }[] = [];
    let fail = true;
    const bus = {
      async publish(org: string, events: EventEnvelope[]) {
        if (fail) throw new Error("bus down");
        sent.push({ org, events });
      },
    };
    expect(await drainOutbox(w.vault.db, bus, w.clock.t)).toBe(0);
    fail = false;
    expect(await drainOutbox(w.vault.db, bus, w.clock.t)).toBe(2);
    expect(await drainOutbox(w.vault.db, bus, w.clock.t)).toBe(0);
    const [e1, e2] = sent[0]!.events;
    expect(sent[0]!.org).toBe(ORG);
    expect(e1).toMatchObject({ source: "adm://cards", type: "com.admetos.cards.card.added", actortype: "system", actorid: "cards", orgid: ORG });
    expect(e1!.subject).toMatch(/^urn:admetos:cards:card:crd_/);
    expect(e2!.type).toBe("com.admetos.cards.grant.changed");
    w.clock.t += 8 * 24 * 3600_000;
    await pruneOutbox(w.vault.db, w.clock.t);
    expect(w.outbox()).toEqual([]);
  });

  it("carries the trace a change was made in", async () => {
    const w = await world();
    const cardId = await w.addCard();
    await inTrace("cards", () => w.grant(cardId));
    const sent: EventEnvelope[] = [];
    await drainOutbox(w.vault.db, { publish: async (_o, events) => void sent.push(...events) }, w.clock.t);
    expect(sent.find((e) => e.type === "com.admetos.cards.grant.changed")?.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/);
  });
});
