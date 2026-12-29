// Each private service has a single admission object, separate from its
// disposable containers. Only random slot ids and expiry times are retained.
type Lease = { id: string; until: number };
const ceiling = 5;
const ttl = 5 * 60 * 1000; // Longer than the startup, processing and idle deadlines together.
export type Counter = Pick<DurableObjectStorage, "transactionSync" | "kv">;
function update<T>(storage: Counter, now: number, change: (slots: Lease[]) => T): T {
  return storage.transactionSync(() => {
    const slots = (storage.kv.get<Lease[]>("jobs") ?? []).filter((s) => s.until > now);
    const value = change(slots);
    if (slots.length) storage.kv.put("jobs", slots);
    else storage.kv.delete("jobs");
    return value;
  });
}
export function reserve(storage: Counter, now = Date.now()) {
  return update(storage, now, (slots) => {
    if (slots.length >= ceiling) return null;
    const id = crypto.randomUUID();
    slots.push({ id, until: now + ttl });
    return id;
  });
}
export function release(storage: Counter, id: string, now = Date.now()) {
  update(storage, now, (slots) => {
    const at = slots.findIndex((s) => s.id === id);
    if (at >= 0) slots.splice(at, 1);
  });
}

type Pool = {
  acquire: () => Promise<string | null>;
  finish: (token: string) => Promise<void>;
};

/** Start exactly one isolated job. Only recycle the slot after destruction.
 * A failed destroy keeps the slot reserved until the safety deadline. */
export async function begin(job: Container, pool: Pool) {
  const image = job.images.processor;
  if (!image || job.running) return;
  const id = await pool.acquire();
  if (!id) return;
  let closing: Promise<void> | undefined;
  const stop = () =>
    (closing ??= job
      .destroy()
      .then(() => pool.finish(id))
      .catch(() => undefined));
  try {
    job.start({ image, instance: "standard-2", enableInternet: false });
    void job.monitor().catch(() => undefined);
    await job.setInactivityTimeout(115000);
    return stop;
  } catch {
    await stop();
  }
}
