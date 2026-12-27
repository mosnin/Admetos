import { afterEach, describe, expect, it, vi } from "vitest";
import { ObjectUrn } from "@admetos/contracts";
import { defineApp, ToolRefusal, z, type ToolContext } from "@admetos/sdk/app";
import { geometry } from "@admetos/sdk/geometry";
import { groupReads, type GroupReadOptions, type ReadGroup, type ReadKey } from "@admetos/sdk/reads";
import { memoryStore, StoreFull, type StoreReader } from "@admetos/sdk/storage";
import { app as original, manifest, urn } from "./sdk-fixture.js";
import { context, grant, local, org, sqlite } from "./sdk-record-fixture.js";

const other = "urn:admetos:demo:profile:6899"; // Same home as urn, 0x2960cf.
const output = z.strictObject({ urn: ObjectUrn, profile: z.strictObject({ title: z.string() }) });
const read = { ...original.tools.read, output };
const app = defineApp({ manifest, tools: { read, private: { ...read, agents: false }, change: original.tools.write } });
type View = z.output<typeof output>;
type Row = ReadKey & { profile: View["profile"] };
type Options = GroupReadOptions<typeof app.tools, "read", Row>;
const idle = { waiting: 0, groups: 0, inFlight: 0, closed: false };
const title = "Current";
const profile = { title };
const base: Options = {
  app, tool: "read", kind: "profile", store: memoryStore(), capacity: 128, waitMs: 0,
  current: () => grant,
  load: (_tx, key) => ({ ...key, profile }),
  project: (row) => ({ urn: row.urn, profile: row.profile }),
};
async function callers() {
  const [a,b,c] = await Promise.all([
    context("read"), context("read", "unused", { agent: true }),
    context("read","unused",{ agent: true, subject: other }),
  ]);
  return [a,b,c].map((ctx) => ({ ...ctx, idempotencyKey: undefined })) as [ToolContext,ToolContext,ToolContext];
}
function outcome(p: Promise<View>) {
  return p.then((v) => [v.urn, v.profile.title], (err: unknown) =>
    err instanceof ToolRefusal ? err.code : err instanceof Error ? err.name : "unexpected");
}
afterEach(() => vi.useRealTimers());

describe("one declared product observation", () => {
  it("allows only plain, complete, single-target reads with bounded queues", () => {
    for (const patch of [
      { kind: "other" }, { tool: "change" }, { tool: "missing" }, { tool: "constructor" },
      { capacity: 0 }, { capacity: 4097 }, { capacity: 1.5 }, { size: 0 }, { size: 33 }, { size: null },
      { size: 3, capacity: 2 }, { waitMs: -1 }, { waitMs: 11 }, { waitMs: 0.5 }, { waitMs: null },
      { current: undefined }, { load: null }, { project: {} }, { store: null }, { app: original },
    ]) expect(() => groupReads({ ...base, ...patch } as Options)).toThrow();
    for (const patch of [
      { policy: { effect: "read" } as const }, { acceptsIfMatch: true },
      { policy: { ...read.policy, credential: true } as const },
      { input: read.input.extend({ extra: z.string().optional() }) },
      { input: z.strictObject({ urn: ObjectUrn.optional() }) },
      { output: z.strictObject({ urn: ObjectUrn.optional() }) },
      { output: z.strictObject({ urn: z.number() }) },
    ]) expect(() => groupReads({ ...base, app: defineApp({ manifest, tools: {
      read: { ...read, ...patch }, change: original.tools.write, private: app.tools.private,
    } }) } as unknown as Options)).toThrow();
    expect(groupReads({ ...base, capacity: 1 }).stats()).toEqual(idle);
    expect(groupReads({ ...base, capacity: 4096, waitMs: 10 }).stats()).toEqual(idle);
  });

  it("requires the matching app, tool, route, subject, grant, principal, scope and agent opt-in", async () => {
    const [a,b,c] = await callers();
    const load = vi.fn(base.load);
    const grouped = groupReads({ ...base, load });
    const otherWorkspace = { ...a.principal.org, id: "org_other12" };
    for (const ctx of [
      { ...a, appId: "elsewhere" }, { ...a, action: { ...a.action, app: "elsewhere" } },
      { ...a, action: { ...a.action, declared: false } }, { ...a, action: { ...a.action, tool: "private" } },
      { ...a, action: { ...a.action, irreversible: true } }, { ...a, action: { ...a.action, effect: "write" as const } },
      { ...a, action: c.action }, { ...a, route: c.route },
      { ...a, route: { ...a.route, home: 0 } }, { ...a, grant: { ...grant, revision: 0 } },
      { ...a, principal: { ...a.principal, org: otherWorkspace } },
      { ...a, principal: { ...a.principal, expiresAt: NaN } }, { ...a, principal: { ...a.principal, scopes: [] } },
      { ...a, idempotencyKey: "invalid key" }, { ...a, ifMatch: '"1"' }, { ...a, reportAsAgent: async () => "" },
    ]) expect(await outcome(grouped.read(ctx))).toBe("forbidden");
    const only = groupReads({ ...base, tool: "private", load });
    expect(await outcome(only.read({ ...b, action: { ...b.action, tool: "private" } }))).toBe("forbidden");
    expect(load).not.toHaveBeenCalled();
    expect(grouped.stats()).toEqual(idle);
  });

  it("separates colliding keys, workspaces, installations and access revisions, even for one principal", async () => {
    const [a,b,c] = await callers();
    const newer = { ...a, grant: { ...grant, revision: 2 } };
    const next = { ...b, grant: { ...grant, installationId: "install.demo.2" } };
    const orgId = "org_example2";
    const second = {
      ...a, principal: { ...a.principal, org: { ...a.principal.org, id: orgId } },
      route: geometry().route(orgId, urn),
    };
    expect(c.route.home).toBe(a.route.home);
    const load = vi.fn(base.load), current = vi.fn((_tx: StoreReader, ctx: ToolContext) => ctx.grant);
    const readers = groupReads({ ...base, current, load });
    const views = await Promise.all([a,b,a,c,c,newer,next,second].map(readers.read));
    expect(views.map((v) => v.urn)).toEqual([urn,urn,urn,other,other,urn,urn,urn]);
    expect(current).toHaveBeenCalledTimes(8);
    expect(load).toHaveBeenCalledTimes(5);
    expect(load.mock.calls.map(([,k]) => [k.orgId,k.installationId,k.urn])).toEqual([
      [org,grant.installationId,urn],[org,grant.installationId,other],[org,grant.installationId,urn],
      [org,next.grant.installationId,urn],[orgId,grant.installationId,urn],
    ]);
  });

  it("detaches mutable host wrappers and the validated shared result", async () => {
    const [a,b] = await callers();
    const mutable = { ...a, route: { ...a.route }, action: { ...a.action }, grant: { ...a.grant } };
    const raw = { ...profile };
    const current = vi.fn((tx: StoreReader, ctx: ToolContext) => {
      expect("put" in tx || "delete" in tx).toBe(false);
      expect(Object.isFrozen(ctx.principal.org) && Object.isFrozen(ctx.action)).toBe(true);
      return ctx.grant;
    });
    const group = groupReads({ ...base, current, load(tx, key) {
      expect(Object.isFrozen(tx) && Object.isFrozen(key)).toBe(true);
      return { ...key, profile: raw };
    } });
    const req = group.read(mutable);
    mutable.route.subject = other;
    mutable.grant.revision++;
    mutable.action.target = other;
    const [x,y] = await Promise.all([req,group.read(b)]);
    expect(current.mock.calls[0]?.[1].grant).toEqual(grant);
    expect(current.mock.calls[0]?.[1].action.target).toBe(urn);
    expect(x).toBe(y);
    expect(Object.isFrozen(x.profile)).toBe(true);
    raw.title = "Replaced";
    expect(x.profile).toEqual(profile);
    expect(() => { x.profile.title = "changed"; }).toThrow();
    expect(y).toEqual({ urn, profile });
    expect(() => current.mock.calls[0]![0].get("app/record")).toThrow(/ended/);
  });
});

for (const create of [local, sqlite]) describe("read decisions on " + create.name, () => {
  it("matches independent decisions for 128 access, replacement, version and collision states", async () => {
    const [a,b,c] = await callers();
    const { store, close } = create();
    const states = ["ok","revoked","cancelled","expired"];
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const counts = [0,0,0];
      for (const agent of [b,c]) for (const p of states) for (const q of states) {
        for (const remove of [false,true]) for (const edit of [false,true]) {
          vi.setSystemTime(now);
          const calls: string[] = [];
          store.transaction(tx => {
            tx.put("app/life", "1");
            tx.put("app/" + urn, "old");
            tx.put("app/" + other, "independent");
            for (const ctx of [a,agent]) tx.put("app/" + ctx.principal.id,"yes");
          });
          const group = groupReads({ ...base, store, current(tx, ctx) {
            return tx.get("app/life")==="1" && tx.get("app/" + ctx.principal.id)==="yes" ? grant : null;
          }, load(tx, key) {
            calls.push(key.urn);
            return { ...key, profile: { title: tx.get("app/" + key.urn)! } };
          } });
          const requests = [a,agent].map((ctx,i) => {
            const ctl = new AbortController();
            const expiresAt = Math.floor(now / 1000) + ([p,q][i]==="expired" ? 1 : 100);
            const read = group.read({ ...ctx, principal: { ...ctx.principal, expiresAt }, signal: ctl.signal });
            if ([p,q][i]==="cancelled") ctl.abort();
            return outcome(read);
          });
          store.transaction(tx => {
            if (p==="revoked") tx.put("app/" + a.principal.id,"no");
            if (q==="revoked") tx.put("app/" + agent.principal.id,"no");
            if (remove) tx.put("app/life","2");
            if (edit) tx.put("app/" + urn,"new");
          });
          vi.setSystemTime(now+2000);
          const expected = new Set<string>();
          function decision(status: string, target: string) {
            if (status==="cancelled") return "AbortError";
            if (status!=="ok" || remove) return "forbidden";
            expected.add(target);
            return [target,target===other ? "independent" : edit ? "new" : "old"];
          }
          expect(await Promise.all(requests)).toEqual([decision(p,urn),decision(q,agent.route.subject)]);
          expect(calls).toEqual([...expected]);
          expect(group.stats()).toEqual(idle);
          counts[calls.length]!++;
        }
      }
      expect(counts).toEqual([100,26,2]);
    } finally { close(); }
  });
});

describe("read queue lifetime", () => {
  it("closes a group at the size limit and bounds simultaneous waiting and active callers", async () => {
    const [a,b] = await callers();
    const load = vi.fn(base.load);
    const group = groupReads({ ...base, load, size: 2, capacity: 3, waitMs: 10 });
    vi.useFakeTimers({ toFake: ["setTimeout","clearTimeout"] });
    const first = [group.read(a),group.read(b)];
    const third = group.read(a);
    const excess = outcome(group.read(b));
    expect(group.stats()).toEqual({ ...idle, waiting: 3, groups: 2 });
    expect(vi.getTimerCount()).toBe(1);
    expect(await excess).toBe("capacity_exhausted");
    expect(await Promise.all(first)).toEqual([{ urn, profile },{ urn, profile }]);
    expect(group.stats()).toEqual({ ...idle, waiting: 1, groups: 1 });
    expect(load).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(9);
    expect(load).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(await third).toEqual({ urn, profile });
    expect(load).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
    expect(group.stats()).toEqual(idle);
  });

  it("releases abandoned positions promptly, even before a microtask and after a full group", async () => {
    const [a,b] = await callers();
    const load = vi.fn(base.load);
    vi.useFakeTimers({ toFake: ["setTimeout","clearTimeout","queueMicrotask"] });
    const group = groupReads({ ...base, load, capacity: 2, size: 2 });
    const promises = [];
    for (let i=0;i<256;i++) {
      const stop = new AbortController();
      promises.push(outcome(group.read({ ...a, signal: stop.signal })));
      stop.abort();
      expect(group.stats()).toEqual(idle);
    }
    const gone = new AbortController();
    const removed = outcome(group.read({ ...a, signal: gone.signal }));
    const left = group.read(b);
    gone.abort();
    const late = group.read(a);
    expect(group.stats()).toEqual({ ...idle, waiting: 2, groups: 2 });
    expect(vi.getTimerCount()).toBe(1);
    vi.runAllTicks();
    expect(await removed).toBe("AbortError");
    expect(new Set(await Promise.all(promises))).toEqual(new Set(["AbortError"]));
    expect(await Promise.all([left,late])).toEqual([{ urn, profile },{ urn, profile }]);
    expect(load).toHaveBeenCalledTimes(2);
    expect(group.stats()).toEqual(idle);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("can close with several simultaneous timers and a queued microtask", async () => {
    const [a,b,c] = await callers();
    vi.useFakeTimers({ toFake: ["setTimeout","clearTimeout"] });
    const load = vi.fn(base.load);
    const group = groupReads({ ...base, load, size: 2, waitMs: 5 });
    const work = [a,a,b,c].map((x) => outcome(group.read(x)));
    expect(vi.getTimerCount()).toBe(2);
    expect(group.stats()).toEqual({ ...idle, waiting: 4, groups: 3 });
    group.close();
    group.close();
    expect(vi.getTimerCount()).toBe(0);
    expect(group.stats()).toEqual({ ...idle, closed: true });
    expect(new Set(await Promise.all([...work,outcome(group.read(a))]))).toEqual(new Set(["capacity_exhausted"]));
    expect(load).not.toHaveBeenCalled();
  });

  it("rechecks after the final approval and after projecting the row", async () => {
    const [a,b] = await callers();
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    for (const step of ["current","load","project","finish"]) {
      vi.setSystemTime(now);
      const controller = new AbortController();
      const drop = (stage: string) => {
        if (step !== stage) return;
        vi.setSystemTime(now + 3000);
        controller.abort();
      };
      const load = vi.fn((tx: StoreReader, key: ReadKey) => { drop("load"); return base.load(tx,key); });
      const store = memoryStore();
      const group = groupReads({ ...base, load, store: { transaction(work) {
        const result = store.transaction(work);
        drop("finish");
        return result;
      } }, current(_tx, ctx) {
        if (ctx.principal.kind==="agent") drop("current");
        return grant;
      }, project(row) { drop("project"); return base.project(row); } });
      const expiresAt = Math.floor(now/1000)+2;
      const person = outcome(group.read({ ...a, principal: { ...a.principal, expiresAt } }));
      const agent = outcome(group.read({ ...b, signal: controller.signal }));
      expect(await Promise.all([person,agent])).toEqual(["forbidden","AbortError"]);
      expect(load).toHaveBeenCalledTimes(step==="current" ? 0 : 1);
      expect(group.stats()).toEqual(idle);
    }
  });

  it("does not let an interrupted first waiter refuse an eligible second one", async () => {
    const [a,b] = await callers();
    const controller = new AbortController();
    const group = groupReads({ ...base, current(_tx, ctx) {
      if (ctx.principal.kind==="person") controller.abort();
      return grant;
    } });
    expect(await Promise.all([outcome(group.read({ ...a, signal: controller.signal })),outcome(group.read(b))]))
      .toEqual(["AbortError",[urn,title]]);
  });

  it("charges the entire capture and suppresses results after a close within it", async () => {
    const [a,b] = await callers();
    const seen: unknown[] = [];
    let late!: Promise<unknown>;
    const group: ReadGroup<View> = groupReads({ ...base, capacity: 2, load(tx,key) {
      seen.push(group.stats());
      late = outcome(group.read(b));
      group.close();
      seen.push(group.stats());
      return base.load(tx,key);
    } });
    const both = [outcome(group.read(a)),outcome(group.read(b))];
    expect(await Promise.all(both)).toEqual(["capacity_exhausted","capacity_exhausted"]);
    expect(await late).toBe("capacity_exhausted");
    expect(seen).toEqual([{ ...idle, inFlight: 2 },{ ...idle, inFlight: 2, closed: true }]);
    expect(group.stats()).toEqual({ ...idle, closed: true });
  });

  it("never serves an earlier image to an arrival inside a load", async () => {
    const [a,b] = await callers();
    const store = memoryStore();
    store.transaction(tx => tx.put("app/value","one"));
    const reads: string[] = [];
    let later!: Promise<View>;
    const group: ReadGroup<View> = groupReads({ ...base, capacity: 2, size: 1, store: {
      transaction(work) {
        const response = store.transaction(work);
        store.transaction(tx => tx.put("app/value","two"));
        return response;
      },
    }, load(tx,key) {
      const observed = tx.get("app/value")!;
      reads.push(observed);
      if (reads.length===1) later = group.read(b);
      return { ...key, profile: { title: observed } };
    } });
    expect((await group.read(a)).profile.title).toBe("one");
    expect((await later).profile.title).toBe("two");
    expect(reads).toEqual(["one","two"]);
    expect(group.stats()).toEqual(idle);
  });

  it("distinguishes a missing record from a denial, including malformed and expired grants", async () => {
    const [a,b] = await callers();
    for (const value of [null,{}, { ...grant, revision: grant.revision+1 },{ ...grant, installationId: "other" }]) {
      const load = vi.fn(() => null);
      const group = groupReads({ ...base, load, current: (_tx,ctx) =>
        ctx.principal.kind==="agent" ? value as typeof grant | null : grant });
      expect(await Promise.all([outcome(group.read(a)),outcome(group.read(b))])).toEqual(["not_found","forbidden"]);
      expect(await outcome(group.read(b))).toBe("forbidden");
      expect(load).toHaveBeenCalledTimes(1);
    }
  });

  it("refuses bad source echoes, bad views, async callbacks, leaks and aborted commits", async () => {
    const [a,b] = await callers();
    const store = memoryStore();
    const patches: unknown[] = [
      ...[{ orgId: "other" },{ installationId: "other" },{ urn: other }].map((wrong) => ({
        load: (_tx: StoreReader,key: ReadKey) => ({ ...key, profile, ...wrong }),
      })),
      { current() { throw new Error("private reason"); } },
      { current: async () => grant },
      { load: async () => { throw new Error("private reason"); } },
      { project: async () => ({ urn, profile }) },
      { project: () => ({ urn: other, profile }) },
      { project: () => ({ urn, profile: { title: 1 } }) },
      { project: () => ({ urn, profile, secret: "private" }) },
      { store: { transaction(work: Parameters<typeof store.transaction>[0]) {
        store.transaction(work);
        throw new ToolRefusal("not_found");
      } } },
    ];
    for (const patch of patches) {
      const group = groupReads({ ...base, ...patch as Partial<Options> });
      const errors = await Promise.all([a,b].map(c => group.read(c).then(() => undefined, (e: Error) => e)));
      expect(errors[0]?.message).toBe("Grouped read failed");
      expect(errors[1]?.message).toBe("Grouped read failed");
      expect(errors[0]).not.toBe(errors[1]);
      expect(group.stats()).toEqual(idle);
    }
    const full = groupReads({ ...base, store: () => { throw new StoreFull(); } });
    expect(await outcome(full.read(a))).toBe("capacity_exhausted");
  });
});

describe("observation boundaries", () => {
  it("preserves every agent attempt key only in the corresponding access check", async () => {
    const [a,b] = await callers();
    const attempts: (string|undefined)[] = [];
    const load = vi.fn(base.load);
    const group = groupReads({ ...base, load, current(_tx, { idempotencyKey }) {
      attempts.push(idempotencyKey);
      return idempotencyKey === "denied" ? null : grant;
    } });
    const results = await Promise.all([a, ...["first","second","denied"].map(idempotencyKey => ({
      ...b,idempotencyKey,
    }))].map(ctx => outcome(group.read(ctx))));
    expect(attempts).toEqual([undefined,"first","second","denied"]);
    expect(results).toEqual([[urn,title],[urn,title],[urn,title],"forbidden"]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0]?.[1]).toEqual({ orgId: org, installationId: grant.installationId, urn });
  });

  it("can fill the default group under the default per-workspace admission limit", async () => {
    const [a] = await callers();
    vi.useFakeTimers({ toFake: ["setTimeout","clearTimeout"] });
    const group = groupReads({ ...base, waitMs: 5 });
    const work = Array.from({ length: 16 },() => group.read(a));
    expect(vi.getTimerCount()).toBe(0);
    expect(await Promise.all(work)).toHaveLength(16);
    expect(group.stats()).toEqual(idle);
  });

  it("does not tell a denied reader that someone else's permitted load failed", async () => {
    const [a,b] = await callers();
    for (const load of [() => { throw new Error("corrupt job"); }, () => { throw new StoreFull(); }]) {
      const group = groupReads({ ...base, current: (_tx,c) => c.principal.kind==="agent" ? null : grant, load });
      const results = await Promise.all([outcome(group.read(a)),outcome(group.read(b))]);
      expect(results[1]).toBe("forbidden");
      expect(["capacity_exhausted","Error"]).toContain(results[0]);
    }
  });

  it("requires a single observation during the synchronous transaction", async () => {
    const [a] = await callers();
    const store = memoryStore();
    const load = vi.fn(base.load);
    let finish!: () => unknown;
    const delayed = groupReads({ ...base, load, store: { transaction(work) {
      finish = () => store.transaction(work);
      throw new Error("deferred dispatch");
    } } });
    expect(await outcome(delayed.read(a))).toBe("Error");
    expect(finish).toThrow();
    expect(load).not.toHaveBeenCalled();
    const twice = groupReads({ ...base, load, store: { transaction(work) {
      store.transaction(work);
      return store.transaction(work);
    } } });
    expect(await outcome(twice.read(a))).toBe("Error");
    expect(load).toHaveBeenCalledTimes(1);
  });
});
