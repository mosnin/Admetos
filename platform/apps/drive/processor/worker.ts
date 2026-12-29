import { DurableObject } from "cloudflare:workers";
import { begin, release, reserve } from "./capacity.js";

interface Env {
  JOB: DurableObjectNamespace<MediaJob>;
  CAPACITY: DurableObjectNamespace<Capacity>;
}

export class Capacity extends DurableObject<Env> {
  acquire() {
    return reserve(this.ctx.storage);
  }
  finish(id: string) {
    release(this.ctx.storage, id);
  }
}
const refuse = (status = 422) => new Response(null, { status });
/** One conversion per container. No user identifiers, object store,
 * databases, credentials, callbacks or outbound internet access. */
export class MediaJob extends DurableObject<Env> {
  private used = false;
  async fetch(request: Request) {
    const job = this.ctx.container;
    if (!job || this.used) return refuse(503);
    this.used = true;
    let streaming = false;
    let stop: (() => Promise<void>) | undefined;
    const until = AbortSignal.timeout(98000);
    try {
      stop = await begin(job, this.env.CAPACITY.getByName("jobs-v1"));
      if (!stop) return refuse(503);
      const port = job.getTcpPort(8080);
      let ready = false;
      for (let n = 0; n < 60; n++) {
        try {
          const check = await port.fetch("http://container/health", { redirect: "manual", signal: AbortSignal.timeout(1000) });
          if (check.ok) {
            ready = true;
            break;
          }
        } catch {
          /* Wait for the server to start before consuming the once-only body. */
        }
        if (until.aborted) break;
        await scheduler.wait(250);
      }
      if (!ready) return refuse(503);
      const result = await port.fetch(request, { signal: until, redirect: "manual" });
      if (!result.ok || !result.body) return refuse();
      const length = Number(result.headers.get("content-length"));
      if (!Number.isSafeInteger(length) || length <= 0 || length > 24 * 1024 * 1024) return refuse();
      const output = new FixedLengthStream(length);
      const copied = result.body.pipeTo(output.writable, { signal: until }).finally(stop);
      this.ctx.waitUntil(copied.catch(() => undefined));
      streaming = true;
      return new Response(output.readable, {
        headers: {
          "content-type": result.headers.get("content-type") ?? "application/octet-stream",
          "x-files-length": String(length),
          "cache-control": "no-store",
        },
      });
    } catch {
      return refuse(503);
    } finally {
      if (!streaming) {
        if (request.body && !request.body.locked) void request.body.cancel().catch(() => undefined);
        await stop?.();
      }
    }
  }
}

export function containerEndpoint(paths: string[], maxBytes: number) {
  return {
    async fetch(req: Request, env: Env) {
      const path = new URL(req.url).pathname;
      if (!paths.includes(path) || req.method !== "POST" || !req.body) return refuse(404);
      const headers = new Headers();
      for (const key of ["content-type", "x-files-extension", "x-files-format", "x-files-length","x-files-language"]) {
        const value = req.headers.get(key);
        if (value) headers.set(key, value);
      }
      const length = Number(req.headers.get("x-files-length") ?? req.headers.get("content-length"));
      if (!Number.isSafeInteger(length) || length < 1 || length > maxBytes) return refuse(413);
      // Keep a fixed length across Worker and container fetch boundaries.
      const stream = new FixedLengthStream(length);
      const transfer = req.body.pipeTo(stream.writable);
      try {
        const target = env.JOB.get(env.JOB.newUniqueId());
        const [answer] = await Promise.all([
          target.fetch("http://container" + path, { method: "POST", headers, body: stream.readable, redirect: "manual" }),
          transfer,
        ]);
        return answer;
      } catch {
        return refuse(503);
      }
    },
  } satisfies ExportedHandler<Env>;
}
export default containerEndpoint(["/render", "/text", "/searchable", "/visual"], 128 * 1024 ** 2);
