import { describe, expect, it } from "vitest";
import { TaintLabelStore, durableObjectTaintLabels, memoryTaintLabels } from "../src/taint.js";

const at = (ms: number) => new Date(ms).toISOString();
const T0 = 1_800_000_000_000;

function fakeNamespace() {
  const objects = new Map<string, TaintLabelStore>();
  const alarms = new Map<string, number>();
  const storeFor = (name: string) => {
    let o = objects.get(name);
    if (!o) {
      const data = new Map<string, unknown>();
      o = new TaintLabelStore({
        storage: {
          get: async <T,>(k: string) => data.get(k) as T | undefined,
          put: async (k, v) => void data.set(k, v),
          setAlarm: async (when) => void alarms.set(name, when),
          deleteAll: async () => data.clear(),
        },
      });
      objects.set(name, o);
    }
    return o;
  };
  return {
    alarms,
    objects,
    idFromName: (n: string) => n,
    get: (id: never) => ({ fetch: (url: string, init: RequestInit) => storeFor(id as unknown as string).fetch(new Request(url, init)) }),
  };
}

describe("taint label stores (ADR 0040)", () => {
  it("keep the newest label, never an older one, and forget it after the longest window", async () => {
    let now = T0;
    const ns = fakeNamespace();
    for (const store of [memoryTaintLabels({ now: () => now }), durableObjectTaintLabels(ns, { now: () => now })]) {
      now = T0;
      await store.mark("k", { since: at(T0), app: "inbox", tool: "read" });
      await store.mark("k", { since: at(T0 - 1000), app: "web", tool: "fetch" });
      expect(await store.get("k")).toEqual({ since: at(T0), app: "inbox", tool: "read" });
      await store.mark("k", { since: at(T0 + 1000), app: "web", tool: "fetch" });
      expect((await store.get("k"))?.app).toBe("web");
      expect(await store.get("other")).toBeUndefined();
      now = T0 + 1000 + 86_400_000;
      expect(await store.get("k")).toBeUndefined();
    }
    expect(ns.alarms.get("k")).toBe(T0 + 1000 + 86_400_000);
    await ns.objects.get("k")!.alarm();
    now = T0;
    expect(await durableObjectTaintLabels(ns, { now: () => now }).get("k")).toBeUndefined();
  });

  it("refuses anything but a label", async () => {
    const ns = fakeNamespace();
    const res = await ns.get("k" as never).fetch("https://taint.invalid/op", { method: "POST", body: JSON.stringify({ op: "mark", label: { since: "yesterday" } }) });
    expect(res.status).toBe(400);
    await expect(durableObjectTaintLabels(ns).mark("k", { since: "nope", app: "x", tool: "y" })).rejects.toThrow();
  });
});
