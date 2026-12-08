import { describe, expect, it } from "vitest";
import { AppManifest, EVENT_TYPE_PATTERN, MAX_QUIET_SECONDS, MIN_QUIET_SECONDS, QUIET_TYPE, QuietNotice, QuietWatch, manifestProblems, matchesQuiet, quietNoticeId } from "../src/index.js";

describe("quiet watches (ADR 0039)", () => {
  it("is an event type the bus can publish", () => {
    expect(EVENT_TYPE_PATTERN.test(QUIET_TYPE)).toBe(true);
    expect(QUIET_TYPE.startsWith("com.admetos.events.")).toBe(true);
  });

  it("takes a window of one minute to thirty days and a match of subject and correlation id only", () => {
    expect(QuietWatch.parse({ after_seconds: 600 })).toEqual({ after_seconds: 600, match: {} });
    expect(QuietWatch.safeParse({ after_seconds: MIN_QUIET_SECONDS - 1 }).success).toBe(false);
    expect(QuietWatch.safeParse({ after_seconds: MAX_QUIET_SECONDS + 1 }).success).toBe(false);
    expect(QuietWatch.safeParse({ after_seconds: 90.5 }).success).toBe(false);
    expect(QuietWatch.safeParse({ after_seconds: 600, match: { data: { title: "x" } } }).success).toBe(false);
    expect(QuietWatch.safeParse({ after_seconds: 600, extra: 1 }).success).toBe(false);
  });

  it("matches on every field given, and never on a quiet notice", () => {
    const e = { type: "com.admetos.operate.task.created", subject: "urn:admetos:operate:task:t1", correlationid: "evt_origin01" };
    expect(matchesQuiet({}, e)).toBe(true);
    expect(matchesQuiet({ subject: "urn:admetos:operate:task:t1" }, e)).toBe(true);
    expect(matchesQuiet({ subject: "urn:admetos:operate:task:t2" }, e)).toBe(false);
    expect(matchesQuiet({ subject: e.subject, correlationid: "evt_other001" }, e)).toBe(false);
    expect(matchesQuiet({}, { ...e, type: QUIET_TYPE })).toBe(false);
  });

  it("names a notice by its window, the same each time", () => {
    expect(quietNoticeId("sub_a", 1_800_000_000_000)).toBe(quietNoticeId("sub_a", 1_800_000_000_000));
    expect(quietNoticeId("sub_a", 1_800_000_000_000)).not.toBe(quietNoticeId("sub_a", 1_800_000_000_001));
    expect(quietNoticeId("sub_a", 1_800_000_000_000).length).toBeGreaterThanOrEqual(8);
  });

  it("carries the subscription and the window, and nothing else", () => {
    const n = {
      subscriptionId: "sub_a",
      app: "operate",
      window: { from: "2027-01-15T08:00:00.000Z", to: "2027-01-15T08:10:00.000Z", afterSeconds: 600 },
      match: {},
    };
    expect(QuietNotice.parse(n)).toEqual(n);
    expect(QuietNotice.safeParse({ ...n, last: { title: "x" } }).success).toBe(false);
  });

  it("needs a subscription that receives the notice when a manifest declares a watch", () => {
    const base = {
      manifestVersion: 1,
      id: "operate",
      name: "Operate",
      description: "Work management for people and agents.",
      homepage: "https://operate.to",
      publisher: { name: "Admetos", url: "https://admetos.org", firstParty: true },
      auth: { redirectUris: ["https://operate.to/api/auth/callback/admetos"], scopes: ["openid", "events:subscribe"] },
    };
    const watch = { filter: "com.admetos.podium.*", endpoint: "https://operate.to/admetos/events", quiet: { after_seconds: 3600 } };
    const without = AppManifest.parse({ ...base, events: { subscribes: [watch] } });
    expect(manifestProblems(without)).toContain(`events.subscribes: a quiet watch needs a subscription that receives ${QUIET_TYPE}`);
    const withIt = AppManifest.parse({ ...base, events: { subscribes: [watch, { filter: QUIET_TYPE, endpoint: watch.endpoint }] } });
    expect(manifestProblems(withIt).filter((p) => p.includes("quiet"))).toEqual([]);
  });
});
