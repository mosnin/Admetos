import { describe, expect, it, vi } from "vitest";
import { ACCOUNTS_EVENT_TYPES as types, accountsUrn, type EventEnvelope } from "@admetos/contracts";
import { createEvent, signWebhook } from "@admetos/sdk";
import { ownerAlarms } from "@admetos/sdk/alarms";
import { lifecycle } from "@admetos/sdk/lifecycle";
import { eventReader, webhookInbox } from "@admetos/sdk/inbox";
import { memoryStore } from "@admetos/sdk/storage";
import { webhookLookup, type WebhookKey } from "@admetos/sdk/subscriptions";
import { type AccessRequest } from "@admetos/sdk/app";
import { app, urn } from "./sdk-fixture.js";

const orgId = "org_test0001", accountsId = "ins_demo", userId = "usr_test0001", agent = "agt_test0001";
const endpoint = "https://demo.example/hook", secret = "test-subscription-only";
const filter = "com.admetos.demo.profile.*";
const grant = { installationId: "lifetime", revision: 1 };
const event = (id = "test-event") => createEvent({
  id, subject: urn, type: "com.admetos.demo.profile.changed", orgid: orgId,
  source: "adm://demo", actortype: "system", actorid: "demo", data: { version: 1 },
});

async function signed(e: EventEnvelope, key = secret, now?: number) {
  const body = JSON.stringify(e);
  return new Request(endpoint, {
    method: "POST", body, headers: {
      "content-type": "application/cloudevents+json",
      "admetos-signature": await signWebhook(key, body, now),
    },
  });
}

describe("signed transactional inbox", () => {
  it("binds each authenticated event to its workspace, filter, source, lifetime, exact body and deduplication entry", async () => {
    const store = memoryStore();
    let granted = grant, activeFilter = filter;
    const inbox = webhookInbox({
      store, manifest: app.manifest, endpoint,
      lookup: () => ({ installationId: grant.installationId, filter: activeFilter, secret, orgId }),
      current: () => granted,
      apply: (tx) => tx.put("app/count", String(Number(tx.get("app/count") ?? 0) + 1)),
    });
    const item = event();
    for (const [req, status] of [
      [await signed(item, "different"), 401],
      [await signed(item, secret, Math.floor(Date.now() / 1000) - 310), 401],
      [await signed({ ...item, orgid: "org_otherxxx" }), 401],
      [await signed({ ...item, source: "adm://other" }), 400],
      [await signed({ ...item, type: "com.admetos.demo.task.changed" }), 401],
    ] as const) expect((await inbox.fetch(req)).status).toBe(status);
    const original = await signed(item);
    expect((await inbox.fetch(new Request(endpoint, { method: "POST", headers: original.headers, body: (await original.text()) + " " }))).status).toBe(401);
    activeFilter = "com.admetos.*";
    expect((await inbox.fetch(await signed(item))).status).toBe(401);
    activeFilter = filter;
    granted = { ...grant, installationId: "another" };
    expect((await inbox.fetch(await signed(item))).status).toBe(403);
    granted = grant;
    const responses = await Promise.all(Array.from({ length: 10 }, async () => inbox.fetch(await signed(item))));
    expect(responses.every((r) => r.status === 204)).toBe(true);
    expect((await inbox.fetch(await signed({ ...item, data: { version: 2 } }))).status).toBe(409);
    expect(store.transaction((tx) => tx.get("app/count"))).toBe("1");
  });

  it("declines malformed or stale signatures before vault access", async () => {
    const lookup = vi.fn(() => null);
    const apply = vi.fn();
    const inbox = webhookInbox({ store: memoryStore(), manifest: app.manifest, endpoint, lookup, current: () => grant, apply });
    const req = await signed(event());
    req.headers.append("admetos-signature", req.headers.get("admetos-signature")!);
    expect((await inbox.fetch(req)).status).toBe(401);
    expect((await inbox.fetch(await signed(event(), secret, Math.floor(Date.now() / 1000) - 600))).status).toBe(401);
    expect(lookup).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  });

  it("chooses one of two overlapping keys at a shared URL and verifies the envelope before opening a transaction", async () => {
    const store = memoryStore(), item = event(), manifest = structuredClone(app.manifest);
    manifest.events.subscribes.push({ filter: item.type, endpoint });
    const entries: WebhookKey[] = [filter, item.type].map((selected, n) => ({
      binding: {
        webhookVersion: 1, orgId, appId: manifest.id, id: "sub_" + String(n + 1).repeat(32),
        endpoint, filter: selected, installation: { id: accountsId, generation: 1 }, createdAt: 1,
      },
      grant, secret: "whsec_" + String(n + 1).repeat(64),
    }));
    const [a, b] = entries as [WebhookKey, WebhookKey];
    let reads = 0, transactions = 0, admissions = 0, applied = 0;
    const lookup = webhookLookup({ manifest, endpoint, vault: {
      read(ref) {
        reads++;
        expect(Object.keys(ref).sort()).toEqual(["appId", "id", "orgId"]);
        return entries.find(e => e.binding.orgId === ref.orgId && e.binding.appId === ref.appId && e.binding.id === ref.id) ?? null;
      },
    } });
    const receive = webhookInbox({
      store: { transaction(operation) { transactions++; return store.transaction(operation); } }, manifest, endpoint, lookup,
      current() { admissions++; return grant; },
      apply() { applied++; },
    });
    async function send(who: WebhookKey, hint?: string, value = item) {
      const request = await signed(value, who.secret);
      if (hint) request.headers.set("admetos-subscription", hint);
      return (await receive.fetch(request)).status;
    }
    expect(await send(a)).toBe(401);
    expect(await send(a, "/not-an-id")).toBe(401);
    expect(await send(a, a.binding.id + "," + b.binding.id)).toBe(401);
    expect(await send(a, a.binding.id, { ...item, type: "com.admetos.demo.task.changed" })).toBe(401);
    expect(reads).toBe(0);
    expect(await send(a, b.binding.id)).toBe(401);
    expect(await send(a, a.binding.id, { ...item, orgid: "org_other001" })).toBe(401);
    expect(await send(b, "sub_" + "3".repeat(32))).toBe(401);
    expect([reads, transactions]).toEqual([3, 0]);
    expect(await send(a, a.binding.id)).toBe(204);
    expect(await send(b, b.binding.id)).toBe(204);
    // A duplicate checks its existing digest inside a transaction. Only
    // new work checks authority and enters the product reducer.
    expect([reads, transactions, admissions, applied]).toEqual([5, 2, 1, 1]);
    const returned = await lookup({ orgId, type: item.type, subscriptionId: a.binding.id, signal: new AbortController().signal });
    const req = await signed(item, a.secret);
    expect(returned?.appId).toBe(manifest.id);
    for (const key of [returned, { ...returned!, endpoint: endpoint + "/elsewhere" }, { ...returned!, appId: "other" }]) {
      const strict = webhookInbox({ store, manifest, endpoint, lookup: () => key, current: () => grant, apply: vi.fn() });
      expect((await strict.fetch(req.clone())).status).toBe(401);
      const withId = req.clone();
      withId.headers.set("admetos-subscription", b.binding.id);
      expect((await strict.fetch(withId)).status).toBe(401);
      if (key !== returned) {
        const sameId = req.clone();
        sameId.headers.set("admetos-subscription", a.binding.id);
        expect((await strict.fetch(sameId)).status).toBe(401);
      }
    }
  });

  it("arms only authenticated producers, redelivers safely and can finish local work without a caller", async () => {
    const store = memoryStore();
    let timer: number | null = null, available = false, attempts = 0;
    const alarms = ownerAlarms({
      appId: app.manifest.id, store, now: () => 50, recoveryMs: 100, yieldMs: 5,
      additional: (tx) => tx.due("app/work", 9999, 1)[0]?.at,
      timer: {
        async getAlarm() { return timer; },
        async setAlarm(at) { attempts++; if (!available) throw new Error("unavailable"); timer = at; },
        async deleteAlarm() { timer = null; },
      },
    });
    let applied = 0;
    const inbox = webhookInbox({
      store, alarms, manifest: app.manifest, endpoint,
      lookup: () => ({ installationId: grant.installationId, filter, secret, orgId }),
      current: () => grant,
      apply(tx) {
        expect(timer).toBe(150);
        tx.put("app/task", "work", { queue: "app/work", at: 50 });
        applied++;
        available = false; // lose the final adjustment after the transaction
      },
    });
    const item = event();
    expect((await inbox.fetch(await signed(item, "wrong"))).status).toBe(401);
    expect(attempts).toBe(0);
    expect((await inbox.fetch(await signed(item))).status).toBe(503);
    expect(applied).toBe(0);
    available = true;
    expect((await inbox.fetch(await signed(item))).status).toBe(503);
    expect(applied).toBe(1);
    expect(timer).toBe(150);
    available = true;
    expect((await inbox.fetch(await signed(item))).status).toBe(204);
    expect(applied).toBe(1);
    expect(timer).toBe(55);
    timer = null;
    await alarms.wake(() => store.transaction((tx) => tx.delete("app/task")));
    expect(timer).toBeNull();
    expect(alarms.next()).toBeUndefined();
  });

  it("retries a failed reducer and rolls back changes from a mistakenly async reducer", async () => {
    const store = memoryStore(), item = event();
    for (const mode of ["throw", "async", "ok"]) {
      const inbox = webhookInbox({
        store, manifest: app.manifest, endpoint, lookup: () => ({ installationId: grant.installationId, filter, secret, orgId }),
        current: () => grant,
        apply(tx) {
          tx.put("app/result", mode);
          if (mode === "throw") throw new Error("abort");
          if (mode === "async") return Promise.resolve();
        },
      });
      const res = await inbox.fetch(await signed(item));
      expect(res.status).toBe(mode === "ok" ? 204 : 503);
      expect(store.transaction((tx) => tx.get("app/result"))).toBe(mode === "ok" ? mode : undefined);
    }
  });
});

describe("event log reads", () => {
  it("continues through a filtered page and stops on an unchanged cursor", async () => {
    const seen: (string | null)[] = [];
    const reader = eventReader({
      token: "token", orgId, fetch: async (input) => {
        const query = new URL(String(input)).searchParams;
        seen.push(query.get("after"));
        expect(query.get("type")).toBe(filter);
        if (seen.length === 1) return Response.json({ events: [], next: "hidden-id" });
        return Response.json({ events: seen.length === 2 ? [event()] : [], next: "test-event" });
      },
    });
    const pages = [];
    for await (const page of reader.pages({ filter })) pages.push(page);
    expect(seen).toEqual([null, "hidden-id", "test-event"]);
    expect(pages.map((p) => p.events.length)).toEqual([0, 1]);
  });

  it("never yields a page from a different grant and rejects duplicate cursors", async () => {
    const reader = eventReader({ token: "token", orgId, fetch: async () => Response.json({ events: [{ ...event(), orgid: "other" }], next: "x" }) });
    await expect(reader.page()).rejects.toMatchObject({ code: "invalid_response" });
    const cursors = ["a", "b", "a"];
    const cycle = eventReader({ token: "token", orgId, fetch: async () => Response.json({ events: [], next: cursors.shift() }) }).pages();
    await cycle.next(); await cycle.next();
    await expect(cycle.next()).rejects.toMatchObject({ code: "invalid_response" });
  });
});

const request = (agentCall = false): AccessRequest => ({
  principal: {
    ...(agentCall ? { id: agent, kind: "agent" as const, role: "agent" as const } :
      { id: userId, kind: "person" as const, role: "admin" as const, membershipVersion: 2 }),
    scopes: ["context:read"], delegation: [], org: { id: orgId, slug: "acme" },
    keyId: "k1", issuedAt: Math.floor(Date.now() / 1000), expiresAt: Math.floor(Date.now() / 1000) + 300,
  },
  appId: "demo", signal: new AbortController().signal,
});

describe("owner lifecycle", () => {
  const registry = lifecycle(app);
  const bind = { orgId, accountsId, scopes: app.manifest.auth.scopes, expectedRevision: 0 };
  const who = { orgId, userId, role: "admin" as const, membershipVersion: 2 };
  function notice(type: string, subject: string, data: object) {
    return createEvent({ type, subject, source: "adm://accounts", actortype: "system", actorid: "accounts", orgid: orgId, data: { org: orgId, by: "usr_owner001", ...data } });
  }
  it("recognizes a missed removal on the same Accounts row and ignores an older notice", () => {
    const authority = memoryStore(), local = memoryStore();
    function sync() {
      const snapshot = authority.transaction(tx => registry.snapshot(tx, orgId, 30_000))!;
      expect(local.transaction(tx => registry.applySnapshot(tx, orgId, snapshot))).toBe(true);
      return snapshot;
    }
    const removal = (generation: number) => notice(types.installationRemoved, accountsUrn("installation", accountsId), {
      installationId: accountsId, appId: "demo", generation,
    });
    const update = (expectedRevision: number, accountsGeneration?: number) =>
      authority.transaction(tx => registry.install(tx, { ...bind, expectedRevision, accountsGeneration }));
    expect(authority.transaction(tx => registry.webhookAuthority(tx, orgId))).toBeNull();
    const first = update(0, 1);
    expect(authority.transaction(tx => registry.webhookAuthority(tx, orgId))).toEqual({
      grant: first, installation: { id: accountsId, generation: 1 },
    });
    const old = sync();
    expect(update(1, 1).installationId).toBe(first.installationId);
    authority.transaction(tx => registry.enroll(tx, who));
    const next = update(2, 2);
    expect(next.installationId).not.toBe(first.installationId);
    expect(authority.transaction(tx => registry.member(tx, orgId, userId))).toBeNull();
    const current = sync();
    expect(current.installation.accountsGeneration).toBe(2);
    expect(local.transaction(tx => registry.applySnapshot(tx, orgId, {
      ...old, observedAt: current.observedAt, expiresAt: current.expiresAt,
      installation: { ...old.installation, grant: { ...first, revision: 4 } },
    }))).toBe(false);
    expect(() => update(3, 1)).toThrow(/generation/);
    expect(() => update(3)).toThrow(/generation/);
    for (const store of [authority, local]) {
      store.transaction(tx => {
        registry.apply(tx, removal(1));
        expect(registry.grant(tx, orgId)).toEqual(next);
        registry.apply(tx, removal(2));
        expect(registry.grant(tx, orgId)).toBeNull();
      });
    }
    expect(() => update(4, 2)).toThrow(/generation/);
    expect(update(4, 3).installationId).not.toBe(next.installationId);
  });

  it("requires an explicitly enrolled principal and refuses replay across a reused Accounts row", () => {
    const store = memoryStore();
    const req = request();
    store.transaction((tx) => {
      expect(registry.authorize(tx, req)).toBeNull();
      const old = registry.install(tx, bind);
      expect(registry.authorize(tx, req)).toBeNull();
      expect(registry.enroll(tx, who)).toBe(true);
      expect(registry.authorize(tx, req)).toEqual(old);
      const remove = notice(types.installationRemoved, accountsUrn("installation", accountsId), { installationId: accountsId, appId: "demo" });
      registry.apply(tx, remove);
      expect(registry.authorize(tx, req)).toBeNull();
      expect(() => registry.install(tx, bind)).toThrow(/revision/);
      const next = registry.install(tx, { ...bind, expectedRevision: 2 });
      expect(next.installationId).not.toBe(old.installationId);
      expect(registry.member(tx, orgId, userId)).toBeNull();
      expect(registry.enroll(tx, who)).toBe(true);
      expect(registry.authorize(tx, req)).toBeNull();
      registry.apply(tx, notice(types.organizationDeleted, accountsUrn("organization", orgId), {}));
      expect(() => registry.install(tx, { ...bind, expectedRevision: 4 })).toThrow(/closed/);
    });
  });

  it("shares one expiring installation across owners without creating any person or agent access", () => {
    vi.useFakeTimers();
    const source = memoryStore();
    const copies = [memoryStore(), memoryStore()];
    try {
      source.transaction((tx) => registry.install(tx, bind));
      const project = () => source.transaction((tx) => registry.snapshot(tx, orgId, 5000)!);
      const first = project();
      const old = request();
      for (const store of copies) store.transaction((tx) => {
        expect(registry.applySnapshot(tx, "org_other001", first)).toBe(false);
        expect(registry.applySnapshot(tx, orgId, { ...first, appId: "other" })).toBe(false);
        expect(registry.applySnapshot(tx, orgId, { ...first, expiresAt: first.observedAt + 60_001 })).toBe(false);
        expect(registry.applySnapshot(tx, orgId, first)).toBe(true);
        expect(registry.snapshot(tx, orgId, 60_000)).toBeNull();
        expect(registry.authorize(tx, old)).toBeNull();
        expect(registry.authorize(tx, request(true))).toBeNull();
        expect(registry.enroll(tx, who)).toBe(true);
        expect(registry.authorize(tx, old)).toEqual(first.installation.grant);
        expect(() => registry.install(tx, { ...bind, expectedRevision: 1 })).toThrow(/cannot issue/);
        const conflict = { ...first, installation: { ...first.installation, scopes: ["openid" as const] } };
        expect(registry.applySnapshot(tx, orgId, conflict)).toBe(false);
      });
      expect(source.transaction((tx) => registry.applySnapshot(tx, orgId, first))).toBe(false);
      vi.advanceTimersByTime(5000);
      const renewal = project();
      for (const store of copies) store.transaction((tx) => {
        expect(registry.grant(tx, orgId)).toBeNull();
        expect(registry.authorize(tx, old)).toBeNull();
        expect(registry.applySnapshot(tx, orgId, first)).toBe(false);
        expect(registry.applySnapshot(tx, orgId, renewal)).toBe(true);
        expect(registry.authorize(tx, old)).toEqual(first.installation.grant);
      });
      const remove = notice(types.installationRemoved, accountsUrn("installation", accountsId), { installationId: accountsId, appId: "demo" });
      source.transaction((tx) => registry.apply(tx, remove));
      const off = project();
      source.transaction((tx) => registry.install(tx, { ...bind, expectedRevision: 2 }));
      const on = project();
      for (const store of copies) store.transaction((tx) => {
        expect(registry.applySnapshot(tx, orgId, off)).toBe(true);
        expect(registry.authorize(tx, old)).toBeNull();
        expect(registry.applySnapshot(tx, orgId, renewal)).toBe(false);
        expect(registry.applySnapshot(tx, orgId, on)).toBe(true);
        expect(registry.applySnapshot(tx, orgId, off)).toBe(false);
        expect(registry.authorize(tx, old)).toBeNull();
        expect(registry.member(tx, orgId, userId)).toBeNull();
      });
    } finally { vi.useRealTimers(); }
  });

  it("treats revocation and key retirement as independent vetoes, even after renewal", () => {
    const store = memoryStore();
    store.transaction((tx) => {
      registry.install(tx, bind);
      const req = request(true);
      expect(registry.authorize(tx, req)).toBeNull();
      expect(registry.admitAgent(tx, orgId, agent)).toBe(true);
      expect(registry.authorize(tx, req)).toBeTruthy();
      registry.apply(tx, notice(types.agentRevoked, accountsUrn("agent", agent), { agentId: agent }));
      expect(registry.authorize(tx, req)).toBeNull();
      expect(registry.admitAgent(tx, orgId, agent)).toBe(false);
      registry.enroll(tx, who);
      expect(registry.authorize(tx, request())).toBeTruthy();
      registry.apply(tx, notice(types.signingKeyRetired, accountsUrn("signing_key", "k1"), { kid: "k1" }));
      expect(registry.authorize(tx, request())).toBeNull();
    });
  });

  it("rejects conflicting evidence at one revision and never reopens a removed or erased member by notification", () => {
    const store = memoryStore();
    store.transaction((tx) => {
      registry.install(tx, bind);
      registry.enroll(tx, who);
      const change = (membershipVersion: number) => notice(types.memberRoleChanged, accountsUrn("person", userId), {
        memberId: "mem_test0001", userId, role: "member", previousRole: "admin", membershipVersion,
      });
      registry.apply(tx, change(2));
      expect(registry.member(tx, orgId, userId)).toBeNull();
      registry.apply(tx, change(3));
      expect(registry.member(tx, orgId, userId)).toBeNull();
      expect(registry.enroll(tx, { ...who, membershipVersion: 4 })).toBe(true);
      registry.apply(tx, notice(types.personErased, accountsUrn("person", userId), { userId, membershipVersion: 5 }));
      expect(registry.member(tx, orgId, userId)).toBeNull();
      expect(registry.enroll(tx, { ...who, membershipVersion: 6 })).toBe(false);
    });
  });
});
