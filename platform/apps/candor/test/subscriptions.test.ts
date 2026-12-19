import { describe, expect, it } from "vitest";
import { recordingBus } from "@admetos/conformance";
import { EVENTS_AUDIENCE } from "@admetos/contracts";
import { appTokens } from "../src/outbox.js";
import { ensureSubscriptions, httpSubscriptionClient, sealSecret, secretKey, secretsFor, unsealSecret, type SubscriptionClient } from "../src/subscriptions.js";
import { testD1 } from "./d1.js";
import { manifest } from "./harness.js";

const T0 = Date.UTC(2026, 11, 19, 12, 0, 0);
const KEY = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => 255 - i)));

function fakeClient(fail: Set<string> = new Set()) {
  const made: { org: string; filter: string; endpoint: string }[] = [];
  const client: SubscriptionClient = {
    async create(org, filter, endpoint) {
      if (fail.has(filter)) throw new Error("bus answered 503");
      made.push({ org, filter, endpoint });
      return { id: `sub_${org}_${filter}`, secret: `whsec_${org}_${made.length}` };
    },
  };
  return { client, made };
}

describe("bus subscriptions (ADR 0078 decision 15)", () => {
  it("seals secrets to their row: another org or subscription id cannot open them", async () => {
    const key = await secretKey(KEY);
    const sealed = await sealSecret(key, "whsec_abc", "org_a", "sub_1");
    expect(sealed).toMatch(/^v1:/);
    expect(sealed).not.toContain("whsec_abc");
    expect(await unsealSecret(key, sealed, "org_a", "sub_1")).toBe("whsec_abc");
    await expect(unsealSecret(key, sealed, "org_b", "sub_1")).rejects.toThrow();
    await expect(unsealSecret(key, sealed, "org_a", "sub_2")).rejects.toThrow();
    await expect(secretKey(btoa("short"))).rejects.toThrow(/32 bytes/);
  });

  it("subscribes each live workspace to every manifest filter once, and retries what failed", async () => {
    const { d1, raw } = testD1();
    const key = await secretKey(KEY);
    raw.exec(`INSERT INTO members (org_id, account_sub, role, updated_at) VALUES ('org_a', 'usr_1', 'owner', 'x'), ('org_b', 'usr_2', 'owner', 'x'), ('org_gone', 'usr_3', 'owner', 'x');
      INSERT INTO ended_orgs (org_id, reason, ended_at) VALUES ('org_gone', 'organization_deleted', 'x');`);
    const subscribes = manifest.events.subscribes;
    const flaky = fakeClient(new Set([subscribes[0]!.filter]));
    expect(await ensureSubscriptions(d1, { client: flaky.client, key, subscribes, now: T0 })).toBe(2 * (subscribes.length - 1));
    expect(new Set(flaky.made.map((m) => m.org))).toEqual(new Set(["org_a", "org_b"]));
    const healthy = fakeClient();
    expect(await ensureSubscriptions(d1, { client: healthy.client, key, subscribes, now: T0 })).toBe(2);
    expect(await ensureSubscriptions(d1, { client: healthy.client, key, subscribes, now: T0 })).toBe(0);
    // The stored secrets verify deliveries of their own filter only, and only in their own org.
    const [one] = await secretsFor(d1, key, "org_a", subscribes[1]!.filter);
    expect(one).toMatch(/^whsec_org_a_/);
    expect(await secretsFor(d1, key, "org_a", "com.admetos.scalar.deal.won")).toEqual([]);
    expect(await secretsFor(d1, key, "org_gone", subscribes[1]!.filter)).toEqual([]);
    expect(JSON.stringify(raw.prepare("SELECT * FROM subscriptions").all())).not.toContain("whsec_");
  });

  it("asks the bus over HTTP with Candor's own token for the workspace, and keeps the secret the bus returns", async () => {
    const issuer = "https://accounts.admetos.org";
    const bus = recordingBus({ app: "candor", issuer });
    const tokens = appTokens({ issuer, clientId: "candor", clientSecret: "s3cret", fetch: bus.fetch });
    const client = httpSubscriptionClient({ eventsUrl: bus.eventsUrl, tokenFor: (org) => tokens(org, EVENTS_AUDIENCE, ["events:subscribe"]), fetch: bus.fetch });
    const { d1 } = testD1();
    const key = await secretKey(KEY);
    await d1.prepare("INSERT INTO members (org_id, account_sub, role, updated_at) VALUES ('org_a', 'usr_1', 'owner', 'x')").run();
    const subscribes = manifest.events.subscribes;
    expect(await ensureSubscriptions(d1, { client, key, subscribes, now: T0 })).toBe(subscribes.length);
    for (const s of subscribes) expect(await secretsFor(d1, key, "org_a", s.filter)).toEqual([bus.secretFor({ type: s.filter, orgid: "org_a" })]);
  });
});
