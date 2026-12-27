import { expect, it } from "vitest";
import { build } from "esbuild";
import { Miniflare } from "miniflare";

async function localCounters() {
  const output = await build({
    entryPoints: ["test/sdk-counter.worker.ts"],
    bundle: true,
    target: "es2022",
    platform: "browser",
    format: "esm",
    write: false,
  });
  const name = "quota-test";
  return new Miniflare({
    cf: false,
    logRequests: false,
    enableDevRegistry: false,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name,
          compatibilityDate: "2026-12-01",
          manifest: {
            mainModule: "worker.js",
            modulesRoot: new URL(".", import.meta.url).pathname,
            modules: { "worker.js": { type: "esm", contents: output.outputFiles[0]!.text } },
          },
          env: { COUNTERS: { type: "durable-object", worker: name, exportName: "RateLimitCounter" } },
          exports: { RateLimitCounter: { type: "durable-object", storage: "sqlite" } },
        },
      },
    ],
  });
}

it("counts principal and shared work together in a scoped object and returns the governing delay", async () => {
  const mf = await localCounters();
  const request = (org: string, actor: string) => mf.dispatchFetch(`https://test.invalid/${org}/${actor}`);
  const start = Date.now();
  const burst = async (org: string, actor: string, n: number, wait: number) => {
    const rows = await Promise.all(Array.from({ length: n }, () => request(org, actor)));
    for (const res of rows) {
      if (res.status === 204) continue;
      expect(res.status).toBe(429);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const seconds = Number(res.headers.get("retry-after"));
      // The local Worker has a real clock. Enclose its elapsed interval
      // within the complete host request interval with 1 ms at each end.
      expect(seconds).toBeLessThanOrEqual(Math.ceil(wait));
      expect(seconds).toBeGreaterThanOrEqual(Math.ceil(wait - (Date.now() - start + 2) / 1000));
      expect(await res.json()).toEqual({ error: "rate_limited", retryAfter: seconds });
    }
    return rows.filter((x) => x.status === 204).length;
  };
  try {
    expect(await burst("one", "agent", 24, 3600 / 17)).toBe(17);
    // Seven rejected requests must leave three places for the person.
    expect(await burst("one", "person", 8, 3600 / 20)).toBe(3);
    expect(await burst("one", "agent", 1, 3600 / 17)).toBe(0);
    expect(await burst("two", "agent", 18, 3600 / 17)).toBe(17);
  } finally {
    await mf.dispose();
  }
  // Counters are deliberately in memory, even with a SQLite-capable object.
  const fresh = await localCounters();
  try {
    expect((await fresh.dispatchFetch("https://test.invalid/one/agent")).status).toBe(204);
  } finally {
    await fresh.dispose();
  }
}, 60_000);
