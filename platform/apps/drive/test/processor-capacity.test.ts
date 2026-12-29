import { describe, expect, it, vi } from "vitest";
import { begin, release, reserve, type Counter } from "../processor/capacity.js";

// Use independent snapshots, as in the synchronous KV API on SQLite DOs.
function storage(): Counter {
  const data = new Map<string, unknown>();
  return {
    transactionSync: (action) => action(),
    kv: {
      get: (key) => structuredClone(data.get(key)) as never,
      put: (key, value) => data.set(key, structuredClone(value)),
      delete: (key) => data.delete(key),
      list: () => [],
    },
  };
}
function setup() {
  const store = storage();
  const pool = {
    acquire: vi.fn(async () => reserve(store)),
    finish: vi.fn(async (id: string) => release(store, id)),
  };
  const job = {
    running: false,
    images: { processor: "pinned-image" },
    start: vi.fn(),
    monitor: vi.fn(async () => undefined),
    setInactivityTimeout: vi.fn(async (_ms: number) => undefined),
    destroy: vi.fn(async () => undefined),
  };
  return { job, container: job as unknown as Container, pool, store };
}
describe("private processor capacity", () => {
  it("retains at most five independent slots and frees only the matching id", () => {
    const store = storage();
    const ids = Array.from({ length: 5 }, () => reserve(store, 3)!);
    expect(new Set(ids).size).toBe(5);
    expect(reserve(store, 4)).toBeNull();
    release(store, ids[2]!, 5);
    release(store, ids[2]!, 6);
    expect(reserve(store, 8)).toBeTruthy();
    expect(reserve(store, 9)).toBeNull();
    expect(reserve(store, 300002)).toBeNull();
    expect(reserve(store, 300003)).toBeTruthy();
  });
  it("refuses a sixth concurrent start, disables egress, and holds capacity while destruction is pending", async () => {
    const { job, container, pool } = setup();
    const close = await begin(container, pool);
    expect(job.start).toHaveBeenCalledExactlyOnceWith({ image: "pinned-image", instance: "standard-2", enableInternet: false });
    expect(job.setInactivityTimeout).toHaveBeenCalledWith(115000);
    for (let i = 0; i < 4; i++) await pool.acquire();
    let destroyed!: () => void;
    const pending = new Promise<undefined>((resolve) => {
      destroyed = () => resolve(undefined);
    });
    job.destroy.mockImplementationOnce(() => pending);
    const done = close!();
    expect(await begin(container, pool)).toBeUndefined();
    expect(job.start).toHaveBeenCalledTimes(1);
    destroyed();
    await done;
    await close!();
    expect(job.destroy).toHaveBeenCalledTimes(1);
    expect(pool.finish).toHaveBeenCalledTimes(1);
    expect(await pool.acquire()).toBeTruthy();
  });
  it("does not start an unknown image or reuse a running container", async () => {
    const { job, container, pool } = setup();
    job.running = true;
    expect(await begin(container, pool)).toBeUndefined();
    job.running = false;
    job.images.processor = "";
    expect(await begin(container, pool)).toBeUndefined();
    expect(job.start).not.toHaveBeenCalled();
    expect(pool.acquire).not.toHaveBeenCalled();
  });
  it("cleans up after a failed launch and retains a reservation for any uncertain termination", async () => {
    const { job, container, pool } = setup();
    job.setInactivityTimeout.mockRejectedValueOnce(new Error("startup"));
    expect(await begin(container, pool)).toBeUndefined();
    expect(job.destroy).toHaveBeenCalledTimes(1);
    expect(pool.finish).toHaveBeenCalledTimes(1);
    job.destroy.mockRejectedValueOnce(new Error("interrupted"));
    await (await begin(container, pool))!();
    expect(pool.finish).toHaveBeenCalledTimes(1);
  });
});
