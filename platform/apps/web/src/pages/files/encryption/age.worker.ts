import { blocks, createKey, recipient, transform, type Job, type Origin } from "./crypt-stream";

type Message =
  { kind: "create" } | { kind: "identify"; key: File } | { kind: "prepare"; job: Job; origin: Origin } | { kind: "pull"; bytes: number };
let result: Awaited<ReturnType<typeof transform>> | undefined;
let source: ReturnType<typeof blocks> | undefined;
let remaining = 0,
  active = false;
// Single-use worker. No passwords, keys, names or library errors in events,
// logs or metrics. The one exception is the explicit new identity download.
self.onmessage = async ({ data }: MessageEvent<Message>) => {
  try {
    if (active) throw Error();
    active = true;
    if (data.kind === "create") self.postMessage(await createKey());
    else if (data.kind === "identify") self.postMessage({ publicKey: await recipient(data.key) });
    else if (data.kind === "prepare") {
      if (result) throw Error();
      result = await transform(data.job, data.origin);
      remaining = result.size;
      if (!Number.isSafeInteger(remaining) || remaining < 0) throw Error();
      self.postMessage({ bytes: remaining });
    } else {
      if (!result) throw Error();
      source ??= blocks(result.stream, result.size, data.bytes);
      const { value, done } = await source.next();
      if (done || value.byteLength !== Math.min(remaining, data.bytes)) throw Error();
      remaining -= value.byteLength;
      if (remaining === 0 && !(await source.next()).done) throw Error();
      self.postMessage({ data: value }, { transfer: [value] });
    }
  } catch {
    self.postMessage({ error: true });
  } finally {
    active = false;
  }
};
