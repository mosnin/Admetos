import { expect, it } from "vitest";
import { build } from "esbuild";
import { Miniflare, type MiniflareOptions } from "miniflare";
import { HELD_CALL_RECORD_DAYS, scheduleReport, type HeldCall } from "../../apps/mcp/src/waitpoint.js";

it("recovers only the report after a SQLite object restart and an alarm with a lost acknowledgement", async () => {
  const output = await build({
    entryPoints: ["test/sdk-report.worker.ts"], bundle: true, write: false,
    target: "es2022", platform: "browser", format: "esm",
  });
  const name = "sdk-approval-recovery";
  const options = (stage: string): MiniflareOptions => ({
    cf: false, logRequests: false, enableDevRegistry: false, telemetry: { enabled: false },
    workers: [{ config: {
      name, compatibilityDate: "2026-12-01",
      manifest: { mainModule: "worker.js", modulesRoot: new URL(".", import.meta.url).pathname,
        modules: { "worker.js": { type: "esm", contents: output.outputFiles[0]!.text } } },
      env: {
        STAGE: { type: "text", value: stage },
        HOLDS: { type: "durable-object", worker: name, exportName: "ReportFixture" },
      },
      exports: { ReportFixture: { type: "durable-object", storage: "sqlite" } },
    } }],
  });
  const mf = new Miniflare(options("initial"));
  const start = Date.now(), expires = start + 86_400_000;
  const message = { outcome: "executed" as const, traceId: "9".repeat(32), resultHash: "sha256:" + "f".repeat(64) };
  const deleteAt = expires + HELD_CALL_RECORD_DAYS * 86_400_000;
  const orgId = "org_example1";
  const handle = "apr_" + "a".repeat(26);
  const auto = "apr_" + "b".repeat(26);
  const send = async <T>(key: string, path: string, value?: unknown) => {
    const res = await mf.dispatchFetch(`https://test.invalid/${path}?handle=${key}`, {
      method: "POST", body: JSON.stringify(value ?? {}),
    });
    expect(res.status).toBe(200);
    return await res.json() as T;
  };
  const inspect = (key: string, path = "inspect") => send<{ wake: number; row: HeldCall | null; observations: unknown[] }>(key, path);
  const op = async (key: string, value: unknown) => (await send<{ out: unknown }>(key, "op", value)).out;
  async function stage(key: string, now: number) {
    // The storage adapter reads only these columns. The full authenticated
    // call is covered separately by the gateway and decision path suites.
    const call = { handle: key, orgId, expiresAt: new Date(expires).toISOString(), status: "held", arguments: '{"fixture":"private"}', idempotencyKey: "fixture.key" };
    expect(await op(key, { op: "put", call })).toBe(true);
    const claims = await Promise.all(Array.from({ length: 12 }, () => op(key, { op: "claim", now: start })));
    expect(claims.filter(Boolean)).toHaveLength(1);
    const end = { status: "ran", resultKept: false, resultHash: message.resultHash, pendingReport: scheduleReport(message, now) };
    expect(await op(key, { op: "finish", from: { status: "running", runningSince: start }, end })).toMatchObject({ finished: true });
  }
  try {
    await stage(handle, start + 600_000);
    const first = await inspect(handle);
    expect(first.row?.pendingReport?.retryAt).toBe(first.wake);
    expect(first.row?.arguments).toBe("");
    expect(first.row).not.toHaveProperty("idempotencyKey");
    expect(JSON.stringify(first)).not.toContain("private");
    await mf.setOptions(options("offline"));
    const second = await inspect(handle, "advance");
    const expected = { handle, orgId, outcome: message };
    expect(second.observations).toEqual([{ ...expected, stage: "offline" }]);
    expect(second.wake).toBe(first.wake + 60_000);
    expect(second.row?.pendingReport?.attempt).toBe(2);
    await mf.setOptions(options("restored"));
    await op(handle, { op: "acknowledgeReport", attempt: 1 });
    expect((await inspect(handle)).wake).toBe(second.wake);
    const final = await inspect(handle, "advance");
    expect(final.observations).toEqual(["offline", "restored"].map(stage => ({ ...expected, stage })));
    expect(final.row?.status).toBe("ran");
    expect(final.row?.pendingReport).toBeUndefined();
    expect(final.wake).toBe(deleteAt);
    expect(await op(handle, { op: "claim", now: start })).toBeNull();
    expect((await inspect(handle, "advance")).row).toBeNull();

    // Also deliver a real local workerd alarm with no simulated clock or resume.
    await stage(auto, Date.now() - 30_001);
    await expect.poll(async () => (await inspect(auto)).row?.pendingReport, { timeout: 15_000 }).toBeUndefined();
    const recovered = await inspect(auto);
    expect(recovered.observations).toEqual([{ ...expected, handle: auto, stage: "restored" }]);
    expect(recovered.wake).toBe(deleteAt);
  } finally { await mf.dispose(); }
}, 90_000);
