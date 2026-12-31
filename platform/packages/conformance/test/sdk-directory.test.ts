import { describe, expect, it, vi } from "vitest";
import { ACCOUNTS_EVENT_TYPES, accountsUrn, toolAction } from "@admetos/contracts";
import type { AccessRequest, ToolContext } from "@admetos/sdk/app";
import { createEvent } from "@admetos/sdk/events";
import { geometry } from "@admetos/sdk/geometry";
import {
  lifecycle, principalHome, batchPrincipalChecks, bindPrincipalBatch,
  type DirectoryOptions, type PrincipalDecision, type PrincipalQuery, type PrincipalBatch,
} from "@admetos/sdk/lifecycle";
import { records } from "@admetos/sdk/records";
import { memoryStore } from "@admetos/sdk/storage";
import { app, urn } from "./sdk-fixture.js";

const orgId = "org_example1", userId = "usr_test0001", agentId = "agt_test0001";
const directory = lifecycle(app);

function fixture() {
  const source = memoryStore(), store = memoryStore();
  const snapshot = source.transaction((tx) => {
    directory.install(tx, { orgId, accountsId: "ins_example", scopes: app.manifest.auth.scopes, expectedRevision: 0 });
    directory.enroll(tx, { orgId, userId, role: "admin", membershipVersion: 2 });
    directory.admitAgent(tx, orgId, agentId);
    return directory.snapshot(tx, orgId, 60_000)!;
  });
  store.transaction((tx) => directory.applySnapshot(tx, orgId, snapshot));
  const queries: PrincipalQuery[] = [];
  const check: DirectoryOptions["check"] = (home, q, signal) => {
    queries.push(q);
    return directory.checkPrincipal(source, home, JSON.parse(JSON.stringify(q)), signal);
  };
  const options: DirectoryOptions = { store, maxAgeMs: 1000, check, permit: () => true };
  const authority = (settings: Partial<DirectoryOptions> = {}) => directory.directory({ ...options, ...settings });
  return { source, store, queries, check, authority, snapshot };
}

async function context(agent = false, controller = new AbortController()): Promise<AccessRequest> {
  const declared = app.manifest.mcp.tools.find((tool) => tool.name === "write");
  const now = Math.floor(Date.now() / 1000);
  return {
    appId: app.manifest.id, signal: controller.signal,
    action: await toolAction("demo", "write", declared, { urn, version: 0, title: "sensitive contents" }),
    principal: {
      ...(agent ? { kind: "agent" as const, role: "agent" as const, id: agentId } :
        { kind: "person" as const, role: "admin" as const, id: userId, membershipVersion: 2 }),
      issuedAt: now, expiresAt: now + 300, keyId: "live-key", scopes: ["context:write"],
      org: { id: orgId, slug: "acme" }, delegation: [],
    },
  };
}

describe("private principal directory", () => {
  it("addresses one full identity per check without enrolling the actor at the record owner", async () => {
    const { store, source, queries, authority, snapshot } = fixture();
    const access = authority();
    for (const agent of [true, false]) {
      const request = await context(agent);
      expect(store.transaction((tx) => directory.authorize(tx, request))).toBeNull();
      expect(store.transaction((tx) => access.current(tx, request))).toBeNull();
      const expected = source.transaction((tx) => directory.authorize(tx, request));
      expect(expected).toEqual(snapshot.installation.grant);
      expect(await access.authorize(request)).toEqual(expected);
      expect(store.transaction((tx) => access.current(tx, request))).toEqual(expected);
      const other = await context(agent);
      expect(store.transaction((tx) => access.current(tx, other))).toBeNull();
      expect(store.transaction((tx) => access.current(tx, { ...request, action: other.action }))).toBeNull();
      expect(store.transaction((tx) => access.current(tx, { ...request, principal: other.principal }))).toBeNull();
      expect(store.transaction((tx) => directory.authorize(tx, request))).toBeNull();
      const last = queries.at(-1)!;
      expect(last.actor.id).toBe(agent ? agentId : userId);
      expect(JSON.stringify(last)).not.toContain(urn);
      expect(JSON.stringify(last)).not.toContain("sensitive");
      expect(JSON.stringify(last)).not.toContain("scopes");
    }
    expect(queries).toHaveLength(2);
    expect(store.stats().rows).toBe(1);
    expect(source.stats().rows).toBe(3);
  });

  it("refuses the wrong binding, altered or replayed question, drift, clock errors and missing current authority", async () => {
    const { source, check, authority, snapshot } = fixture();
    const req = await context();
    let answer!: PrincipalDecision;
    const issued = authority({ check: async (...args) => answer = (await check(...args))! });
    expect(await issued.authorize(req)).not.toBeNull();
    const home = principalHome(req.appId, orgId, req.principal);
    expect(home).toMatch(/^v1\/[0-9a-f]{6}$/);
    for (const probe of [
      async () => null, async () => answer,
      async (_h, q, s) => check(home + "x", q, s),
      async (h, q, s) => check(h, { ...q, appId: "other" }, s),
      async (h, q, s) => check(h, { ...q, nonce: crypto.randomUUID() }, s),
      async (h, q, s) => check(h, { ...q, actor: { kind: "person", id: userId, role: "owner", teams: [] } }, s),
      async (h, q, s) => ({ ...(await check(h, q, s))!, grant: { ...snapshot.installation.grant, revision: 9 } }),
      async (h, q, s) => ({ ...(await check(h, q, s))!, checkedAt: Date.now() + 2000, validUntil: Date.now() + 3000 }),
    ] as DirectoryOptions["check"][]) expect(await authority({ check: probe }).authorize(req)).toBeNull();
    for (const maxAgeMs of [0, 5001, NaN]) expect(() => authority({ maxAgeMs })).toThrow();
    const unauth = { ...req, principal: { ...req.principal, scopes: [] } };
    expect(await issued.authorize(unauth)).toBeNull();
    source.transaction((tx) => directory.apply(tx, createEvent({
      source: "adm://accounts", actortype: "system", actorid: "accounts", orgid: orgId,
      subject: accountsUrn("signing_key", "live-key"), type: ACCOUNTS_EVENT_TYPES.signingKeyRetired,
      data: { kid: "live-key" },
    })));
    expect(await issued.authorize(req)).toBeNull();
  });

  it("charges the round trip to freshness and never reuses a failed refresh", async () => {
    vi.useFakeTimers();
    try {
      const { store, check, authority } = fixture();
      const req = await context();
      const slow = authority({ check: async (...args) => {
        const reply = await check(...args);
        vi.advanceTimersByTime(1000);
        return reply;
      } });
      expect(await slow.authorize(req)).toBeNull();
      let enabled = true;
      const access = authority({ check: (...args) => enabled ? check(...args) : Promise.resolve(null) });
      expect(await access.authorize(req)).not.toBeNull();
      vi.advanceTimersByTime(999);
      expect(store.transaction((tx) => access.current(tx, req))).not.toBeNull();
      vi.advanceTimersByTime(1);
      expect(store.transaction((tx) => access.current(tx, req))).toBeNull();
      expect(await access.authorize(req)).not.toBeNull();
      enabled = false;
      expect(await access.authorize(req)).toBeNull();
      expect(store.transaction((tx) => access.current(tx, req))).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("bounds the blind interval after a remote withdrawal and refuses any new request immediately", async () => {
    vi.useFakeTimers();
    try {
      const { source, store, authority } = fixture();
      const access = authority();
      const req = await context(true);
      const first = await access.authorize(req);
      expect(first).toBeTruthy();
      source.transaction((tx) => directory.apply(tx, createEvent({
        source: "adm://accounts", actortype: "system", actorid: "accounts", orgid: orgId,
        subject: accountsUrn("agent", agentId), type: ACCOUNTS_EVENT_TYPES.agentRevoked, data: { org: orgId, agentId, by: userId },
      })));
      // The source has changed, but this owner cannot observe that synchronously.
      expect(await access.authorize(await context(true))).toBeNull();
      vi.advanceTimersByTime(999);
      expect(store.transaction((tx) => access.current(tx, req))).toEqual(first);
      vi.advanceTimersByTime(1);
      expect(store.transaction((tx) => access.current(tx, req))).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("never resurrects a slower, superseded observation for the same request", async () => {
    const { store, check, authority } = fixture();
    const req = await context();
    let deliver!: (answer: PrincipalDecision | null) => void;
    let start!: (answer: PrincipalDecision | null) => void;
    const pending = new Promise<PrincipalDecision | null>((resolve) => { deliver = resolve; });
    const sent = new Promise<PrincipalDecision | null>((resolve) => { start = resolve; });
    let count = 0;
    const access = authority({ check: async (...args) => {
      if (++count > 1) return null;
      start(await check(...args));
      return pending;
    } });
    const first = access.authorize(req);
    const answer = await sent;
    expect(answer).toBeTruthy();
    expect(await access.authorize(req)).toBeNull();
    deliver(answer);
    expect(await first).toBeNull();
    expect(store.transaction((tx) => access.current(tx, req))).toBeNull();
  });

  it("rechecks expiry, local withdrawal, policy and cancellation in the actual writer transaction", async () => {
    vi.useFakeTimers();
    try {
      for (const cause of ["ok", "age", "withdrawal", "permit", "abort"]) {
        const { store, authority } = fixture();
        const control = new AbortController();
        const req = await context(true, control);
        let permitted = true;
        const access = authority({ permit: () => permitted });
        const grant = await access.authorize(req);
        const ctx: ToolContext = { ...req, action: req.action!, grant: grant!, route: geometry().route(orgId, urn),
          idempotencyKey: "change", traceparent: "00-11111111111111111111111111111111-2222222222222222-01" };
        const db = records({ app, store, kind: "profile", schema: app.tools.read.output, schemaVersion: 1, current: access.current });
        const pending = db.change(ctx, 0, { title: "sensitive contents" });
        if (cause === "age") vi.advanceTimersByTime(1000);
        if (cause === "withdrawal") store.transaction((tx) => directory.apply(tx, createEvent({
          source: "adm://accounts", actortype: "system", actorid: "accounts", orgid: orgId,
          subject: accountsUrn("agent", agentId), type: ACCOUNTS_EVENT_TYPES.agentRevoked, data: { org: orgId, agentId, by: userId },
        })));
        if (cause === "permit") permitted = false;
        if (cause === "abort") control.abort();
        if (cause === "ok") await expect(pending).resolves.toMatchObject({ version: 1 });
        else {
          await expect(pending).rejects.toThrow();
          expect(JSON.stringify(store.snapshotForTests())).not.toContain("sensitive");
        }
      }
    } finally { vi.useRealTimers(); }
  });
});

describe("independent product decisions inside a private transport", () => {
  // Synchronize arrival after the two independent asynchronous hashes. Tests do not depend on thread timing.
  function pair(beforeRead: (f: ReturnType<typeof fixture>) => void, afterRead?: (f: ReturnType<typeof fixture>) => void) {
    const f = fixture();
    const binding = { appId: app.manifest.id, layout: geometry().layout };
    const receiver = bindPrincipalBatch({ ...binding, cell: "", check: f.check });
    const requests: PrincipalBatch[] = [];
    const grouped = batchPrincipalChecks({
      ...binding, capacity: 2, waitMs: 0, timeoutMs: 1000,
      async send(batch, signal) {
        requests.push(batch);
        beforeRead(f);
        const answers = await receiver(JSON.parse(JSON.stringify(batch)), signal);
        afterRead?.(f);
        return JSON.parse(JSON.stringify(answers));
      },
    });
    let arrivals = 0, start!: () => void;
    const both = new Promise<void>((resolve) => { start = resolve; });
    const service = f.authority({ check: async (...args) => {
      if (++arrivals === 2) start();
      await both;
      return grouped.check(...args);
    } });
    const current = (request: AccessRequest) => f.store.transaction((tx) => service.current(tx, request));
    return { ...f, requests, grouped, service, current };
  }

  function remove() {
    return createEvent({
      source: "adm://accounts", actortype: "system", actorid: "accounts", orgid: orgId,
      subject: accountsUrn("installation", "ins_example"), type: ACCOUNTS_EVENT_TYPES.installationRemoved,
      data: { org: orgId, appId: app.manifest.id, installationId: "ins_example", by: userId },
    });
  }

  it.each(["none", "team", "member", "agent", "key", "installation"])(
    "rechecks enrollment at dispatch after a %s change", async (mode) => {
      const common = { source: "adm://accounts", actortype: "system" as const, actorid: "accounts", orgid: orgId };
      const events = {
        team: () => createEvent({ ...common, subject: accountsUrn("person", userId), type: ACCOUNTS_EVENT_TYPES.memberTeamsChanged,
          data: { org: orgId, role: "admin", userId, by: userId, membershipVersion: 3, teams: ["tem_" + "0".repeat(26)] } }),
        member: () => createEvent({ ...common, subject: accountsUrn("person", userId), type: ACCOUNTS_EVENT_TYPES.memberRemoved,
          data: { org: orgId, role: "admin", memberId: "mem_12345678", userId, by: userId, membershipVersion: 3, reason: "left" } }),
        agent: () => createEvent({ ...common, subject: accountsUrn("agent", agentId), type: ACCOUNTS_EVENT_TYPES.agentRevoked,
          data: { org: orgId, agentId, by: userId } }),
        key: () => createEvent({ ...common, subject: accountsUrn("signing_key", "live-key"), type: ACCOUNTS_EVENT_TYPES.signingKeyRetired,
          data: { kid: "live-key" } }),
        installation: remove,
      };
      const change = mode === "none" ? null : events[mode as keyof typeof events]();
      const f = pair(({ source }) => {
        if (change) source.transaction((tx) => directory.apply(tx, change));
      });
      const callers = await Promise.all([context(), context(true)]);
      const observed = await Promise.all(callers.map(f.service.authorize));
      const expected = callers.map((req) => f.source.transaction((tx) => directory.authorize(tx, req)));
      expect(observed).toEqual(expected);
      expect(observed.map(Boolean)).toEqual([
        mode === "none" || mode === "agent", ["none", "team", "member"].includes(mode),
      ]);
      expect(callers.map(f.current)).toEqual(expected);
      expect(f.requests).toHaveLength(1);
      expect(f.requests[0]?.questions).toHaveLength(2);
      expect(f.queries).toHaveLength(2);
      expect(new Set(f.queries.map((q) => q.nonce)).size).toBe(2);
      const payload = JSON.stringify(f.requests);
      expect(payload).not.toContain("sensitive contents");
      expect(payload).not.toContain(urn);
      expect(payload).not.toContain("scopes");
      expect(f.store.stats().rows).toBe(1);
      expect(f.grouped.stats().inFlight).toBe(0);
    },
  );

  it("rejects both positive answers when the local installation disappears during the return", async () => {
    const change = remove();
    const f = pair(() => {}, ({ store }) => store.transaction((tx) => directory.apply(tx, change)));
    const callers = await Promise.all([context(true), context()]);
    const observed = await Promise.all(callers.map(f.service.authorize));
    expect(f.queries).toHaveLength(2);
    expect(callers.map((req) => f.source.transaction((tx) => directory.authorize(tx, req))).every(Boolean)).toBe(true);
    expect(observed).toEqual([null, null]);
    expect(callers.map(f.current)).toEqual(observed);
    expect(f.store.transaction((tx) => directory.grant(tx, orgId))).toBeNull();
  });

  it("keeps the outer budget including time already spent before a batch starts", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      const binding = { appId: app.manifest.id, layout: geometry().layout };
      const receive = bindPrincipalBatch({ ...binding, cell: "", check: f.check });
      const api = batchPrincipalChecks({ ...binding, capacity: 1, size: 1, timeoutMs: 500, waitMs: 0, send: async (b, s) => {
        vi.advanceTimersByTime(20);
        return receive(b, s);
      } });
      const service = f.authority({ maxAgeMs: 100, check: (...args) => {
        vi.advanceTimersByTime(80);
        return api.check(...args);
      } });
      const req = await context(true);
      expect(await service.authorize(req)).toBeNull();
      expect(f.queries).toHaveLength(1);
      expect(f.store.transaction((tx) => service.current(tx, req))).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("separates two concurrent grants for the same principal at the transaction boundary", async () => {
    const c = new AbortController();
    const f = pair(() => {}, () => c.abort());
    const callers = await Promise.all([context(true, c), context(true)]);
    const observed = await Promise.all(callers.map(f.service.authorize));
    expect(f.requests).toHaveLength(1);
    expect(f.queries).toHaveLength(2);
    expect(observed.map(Boolean)).toEqual([false, true]);
    expect(callers.map(f.current)).toEqual(observed);
    expect(f.current({ ...callers[1]!, principal: callers[0]!.principal })).toBeNull();
    const second = callers[1]!;
    f.store.transaction((tx) => directory.apply(tx, remove()));
    expect(f.current(second)).toBeNull();
  });
});
