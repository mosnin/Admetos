import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { build } from "esbuild";
import { Miniflare, type MiniflareOptions } from "miniflare";

it("recovers a single durable resident attempt after restart at fixed history cost", async () => {
  const bundle = await build({
    bundle: true, write: false, platform: "browser", format: "esm", target: "es2022",
    entryPoints: ["test/sdk-resident.worker.ts"], external: ["cloudflare:workers", "node:async_hooks"],
  });
  const contents = bundle.outputFiles[0]!.text, name = "sdk-resident-ledger";
  const options = (stage: string): MiniflareOptions => ({
    cf: false, logRequests: false, enableDevRegistry: false, telemetry: { enabled: false },
    workers: [{ config: {
      name, compatibilityDate: "2026-12-01", compatibilityFlags: ["nodejs_als"],
      manifest: { mainModule: "worker.js", modulesRoot: new URL(".", import.meta.url).pathname,
        modules: { "worker.js": { type: "esm", contents } } },
      env: {
        RUN: { type: "text", value: stage },
        LEDGER: { type: "durable-object", worker: name, exportName: "ResidentLedger" },
      },
      exports: { ResidentLedger: { type: "durable-object", storage: "sqlite" } },
    } }],
  });
  const mf = new Miniflare(options("before"));
  const call = async (path: string, owner: string, suffix = "") => {
    const reply = await mf.dispatchFetch(`https://local.invalid/${path}?owner=${owner}${suffix}`);
    expect(reply.status).toBe(200);
    return await reply.json();
  };
  const cases = [{ pairs: 0 }, { pairs: 64 }, { pairs: 2048 }, { pairs: 64, race: true }];
  try {
    for (const [i, { pairs }] of cases.entries()) {
      expect(await call("stage", String(i), "&pairs=" + pairs)).toEqual({ starts: 1, sends: 1, overlap: false });
    }
    await mf.setOptions(options("takeover"));
    const observations = [];
    for (const [i, { pairs, race }] of cases.entries()) {
      const result = await call("end", String(i), race ? "&race" : "");
      expect(result).toMatchObject({ releases: 1, ended: 1, winners: 1, counts: { lists: 0 } });
      if (!race) expect(result).toMatchObject({ counts: { transactions: 1, reads: 5, writes: 3 } });
      observations.push({ pairs, contenders: race ? 8 : 1, result });
    }
    await mf.setOptions(options("delayed"));
    for (const i of cases.keys()) {
      expect(await call("delayed", String(i))).toEqual({
        accepted: 0, turn: "indeterminate", effect: "indeterminate", running: null, sending: null,
        steps: 1, tools: 1, cost: 27, month: 57, turns: 3, recent: ["indeterminate"], other: 10,
      });
    }
    const dir = process.env.ADMETOS_RESIDENT_REPORTS;
    if (dir) writeFileSync(join(dir, "durable.json"), JSON.stringify(observations, null, 2) + "\n");
  } finally {
    await mf.dispose();
  }
}, 120_000);
