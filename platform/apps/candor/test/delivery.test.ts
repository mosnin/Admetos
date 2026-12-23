import { describe, expect, it } from "vitest";
import { checkDelivery, DELIVERY_RULES, formatResults, type FakePlatform } from "@admetos/conformance";
import { EVENTS_AUDIENCE } from "@admetos/contracts";
import { inTrace, tracedFetch } from "@admetos/sdk/trace";
import { appTokens, deadLetters, drainOutbox, httpBusPublisher, redrive } from "../src/outbox.js";
import { ADA, ORG_A, world } from "./harness.js";

/**
 * The conformance kit's delivery rules (ADR 0060) against Candor's real
 * outbox: a person adds evidence through the route, which commits the record
 * and its `evidence.created` event in one batch; the cron's drain, with the
 * same machine-token minting and bus client `src/index.ts` composes, then
 * publishes it through a platform that crashes, stays down or refuses.
 */
const START = Date.parse("2026-12-19T12:00:00.000Z");

describe("delivery conformance", () => {
  it("passes every delivery rule", async () => {
    const results = await checkDelivery({
      app: "candor",
      now: START,
      async fresh() {
        const w = await world();
        // The write path runs just before the scenario's clock starts, as a change commits before the cron that drains it.
        w.clock.offsetMs = START - 1_000 - Date.now();
        let busFor: ((platform: FakePlatform) => ReturnType<typeof httpBusPublisher>) | undefined;
        const bus = (platform: FakePlatform) => {
          busFor ??= (p) => {
            const outbound = tracedFetch((i, init) => p.fetch(i, init));
            const tokens = appTokens({ issuer: p.issuer, clientId: "candor", clientSecret: "candor-secret", fetch: outbound });
            return httpBusPublisher({ eventsUrl: p.eventsUrl, tokenFor: (org) => tokens(org, EVENTS_AUDIENCE, ["events:publish"]), fetch: outbound });
          };
          return busFor(platform);
        };
        return {
          async change() {
            const f = w.drive.add({ org: ORG_A });
            const r = await w.call("POST", "/v1/evidence", await w.personToken(ADA, "admin"), { driveUrn: w.drive.urn(f), title: "Pen test letter", tier: "nda" });
            expect(r.status, JSON.stringify(r.body)).toBe(201);
          },
          // As the scheduled handler runs it: inside the cron's trace.
          async recover(platform, now) {
            await inTrace("candor", () => drainOutbox(w.d1, bus(platform), now), undefined, { name: "candor.scheduled" });
          },
          deadLetters: () => deadLetters(w.d1),
          async redrive(eventId, now) {
            await redrive(w.d1, eventId, now);
          },
        };
      },
    });
    const failed = results.filter((r) => !r.ok);
    expect(failed, formatResults(failed)).toEqual([]);
    expect(results.filter((r) => r.ok && !r.notApplicable).map((r) => r.id)).toEqual([...DELIVERY_RULES]);
  });
});
