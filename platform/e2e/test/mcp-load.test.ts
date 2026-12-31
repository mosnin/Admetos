import { expect, it } from "vitest";
import { MCP_ORIGIN } from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { manifest, org, register, setup, type Browser } from "@admetos/accounts/test/helpers.js";
import { installFirstPartyApp } from "@admetos/accounts/src/clients.js";
import drive from "../../apps/drive/admetos.app.json";

// Only the local bundle runner supplies the fixture. There is no parameter
// for an external origin, a credential, rate or product operation.
const bundles = process.env.MCP_LOCAL_BUNDLES;
type Workspace = Awaited<ReturnType<typeof org>>;
type Action = "search" | "read";
type Result = "pass" | "throttled" | "unavailable" | "invalid" | "timeout" | "exception" | "dropped";
type Work = (op: Action) => Promise<Result>;
type Sample = { op: Action; elapsed: number; lag: number; result: Result };
const steps = process.env.MCP_LOCAL_LOAD_PLAN === "steps";
const rounds = steps ? 10 : 32;
const interval = 500;
// 110 calls and two warmups per credential, within the real defaults.
// Repeat the descending rates to see whether the stack recovers.
const offered = [8, 16, 24, 32, 48, 64, 48, 32, 24, 16, 8];
const limit = 16;
const marker = (w: Workspace) => "Local fixture " + w.slug;
const number = (x: number) => Math.round(x * 100) / 100;

function metrics(samples: Sample[]) {
  const times = samples.filter(t => t.result === "pass").map(t => t.elapsed).sort((a, b) => a - b);
  const at = (q: number) => times.length ? number(times[Math.ceil(times.length * q) - 1]!) : null;
  const failures: Partial<Record<Result, number>> = {};
  for (const { result } of samples) if (result !== "pass") failures[result] = 1 + (failures[result] ?? 0);
  return { offered: samples.length, passed: times.length, failures,
    p50: at(.5), p95: at(.95), p99: at(.99), max: at(1), maxLag: number(Math.max(0, ...samples.map(t => t.lag))) };
}

/** Bursts of one request per principal at fixed scheduled times. A slow
 * reply does not move the next arrival or hide queueing from elapsed time.
 * Ignore no errors. Report dropped arrivals when the local driver is full. */
async function phase(people: Work[], arrivals?: number) {
  const start = performance.now();
  const samples: Sample[] = [];
  const pending = new Set<Promise<void>>();
  let peak = 0;
  const spacing = arrivals ? 1000 / arrivals : interval;
  const slots = arrivals ? rounds * people.length : rounds;
  for (let slot = 0; slot < slots; slot++) {
    const round = arrivals ? Math.floor(slot / people.length) : slot;
    const due = start + slot * spacing;
    const delay = due - performance.now();
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, Math.ceil(delay)));
    // Stagger requests on the rate sweep. Rotate the first position so
    // late arrivals do not always fall on the same subject. The paired
    // layout comparison retains its simultaneous bursts of four.
    const offset = arrivals ? (slot + 3 * round) % people.length : 0;
    const width = arrivals ? 1 : people.length;
    for (let i = offset; i < offset + width; i++) {
      const run = people[i]!;
      const op = (round + i) % 2 === 0 ? "search" : "read";
      const lag = performance.now() - due;
      if (pending.size >= limit) {
        samples.push({ op, lag, elapsed: 0, result: "dropped" });
        continue;
      }
      const task = run(op).catch((): Result => "exception").then(result => {
        samples.push({ op, elapsed: performance.now() - due, lag, result });
        pending.delete(task);
      });
      pending.add(task);
      peak = Math.max(peak, pending.size);
    }
  }
  await Promise.all(pending);
  const scheduled = slots * spacing;
  const elapsed = Math.max(scheduled, performance.now() - start);
  const all = metrics(samples);
  return { peak, drainMs: number(elapsed - scheduled), perSecond: number(all.passed * 1000 / elapsed), all,
    search: metrics(samples.filter(t => t.op === "search")), read: metrics(samples.filter(t => t.op === "read")) };
}

it.skipIf(!bundles)(steps ? "steps the arrival rate on isolated local Workers" : "compares matched local workloads in shared and independent workspaces", async () => {
  const { fixture } = await import("../workerd/fixture.js");
  const env = await setup();
  const client = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  await register(env, drive);
  const shared = await org(env, "shared");
  const separate: Workspace[] = [];
  for (let i = 0; i < 4; i++) {
    const w = await org(env, "studio-" + i);
    separate.push(w);
    await env.auth.api.addMember({ body: { userId: w.member.id, organizationId: shared.id, role: "member" } });
  }
  for (const w of [shared, ...separate]) {
    await installFirstPartyApp(env.auth, env.config, { org: w.slug, appId: "drive" }, { headers: env.operator });
  }

  const stack = await fixture(bundles!, env, client);
  try {
    let seq = 0;
    const db = await stack.db("drive");
    for (const w of [shared, ...separate]) {
      await db.prepare(`insert into folder (id,org_id,space_kind,space_ref,name,created_by_type,created_by,created_at)
        values (?,?,'workspace','',?,'user',?,?)`)
        .bind("fld_fixture_" + w.slug.replace("-", "_"), w.id, marker(w), w.owner.id, Date.now()).run();
    }
    const connect = async (w: Workspace, browser: Browser): Promise<Work> => {
      const token = await stack.issue(browser, w.slug, ["drive:read"]);
      const sdk = createGatewayClient({
        url: MCP_ORIGIN + "/" + w.slug, client: { name: "local-load", version: "1" },
        fetch: (url, options) => stack.send("mcp", String(url), options),
      });
      return async op => {
        const signal = AbortSignal.timeout(12_000);
        try {
          const { result, status, error } = await sdk.request({
            method: "tools/call", token, signal, id: ++seq,
            params: op === "search" ? { name: "admetos_search", arguments: { query: "list files", effect: "read", app: "drive" } }
              : { name: "admetos_call", arguments: { name: "drive_list_files", arguments: {} } },
          });
          if (status === 429 || error?.code === -32029) return "throttled";
          if (status !== 200 || error || !result || result.isError) return "unavailable";
          const data = result.structuredContent as Record<string, unknown> | undefined;
          if (!data || data.unavailable) return "invalid";
          if (op === "search") {
            return Array.isArray(data.tools) && data.tools.some(t => t.name === "drive_list_files")
              && data.tools.every(t => t.app === "drive" && t.effect === "read") ? "pass" : "invalid";
          }
          return Array.isArray(data.folders) && data.folders.length === 1 && data.folders[0].name === marker(w)
            && Array.isArray(data.files) && data.files.length === 0 ? "pass" : "invalid";
        } catch {
          return signal.aborted ? "timeout" : "exception";
        }
      };
    };
    const workloads: Record<"shared" | "separate", Work[]> = { shared: [], separate: [] };
    for (const w of separate) {
      workloads.shared.push(await connect(shared, w.member.browser));
      workloads.separate.push(await connect(w, w.member.browser));
    }
    for (const run of [...workloads.shared, ...workloads.separate]) {
      expect(await run("search")).toBe("pass");
      expect(await run("read")).toBe("pass");
    }
    const issuer = await stack.db("accounts");
    const uses = async () => Number(await issuer.prepare("select count(*) as n from auditLog where action='mcp_key.used'").first("n"));
    const keys = workloads.shared.length + workloads.separate.length;
    let search = keys, reads = keys; // one warm-up of each operation per key
    // Preserve the aggregate reason when an assertion ends a trial.
    // Read only after draining the phase. Never log raw responses.
    async function diagnostic(phase: number | string, used: number) {
      const { quality, events, reasons, operations } = await stack.health();
      console.log("MCP_LOAD_FAILURE", JSON.stringify({
        phase, used, quality, events, reasons,
        operations: operations.map(({ operation, requests, outcomes }) => ({ operation, requests, outcomes })),
      }));
    }
    if (steps) {
      // Four people, each with a key for a common workspace and one for
      // their own. Reverse each adjacent pair on alternating principals.
      const mixed = workloads.shared.flatMap((run, i) => i % 2 ? [workloads.separate[i]!, run] : [run, workloads.separate[i]!]);
      for (const [index, rate] of offered.entries()) {
        const before = await uses();
        const data = await phase(mixed, rate);
        const used = await uses() - before;
        console.log("MCP_STEPS", JSON.stringify({ index, rate, rounds, limit, used, ...data }));
        if (data.all.passed + (data.all.failures.dropped ?? 0) !== data.all.offered || used !== data.all.passed) {
          await diagnostic(index, used);
        }
        expect(data.all.offered).toBe(mixed.length * rounds);
        // Driver drops are pressure observations. Every dispatched
        // request must still have one verified response and one audit.
        expect(data.all.passed + (data.all.failures.dropped ?? 0)).toBe(data.all.offered);
        expect(used).toBe(data.all.passed);
        search += data.search.passed;
        reads += data.read.passed;
      }
    } else {
      // ABBA reduces order bias. Both groups have the same identity count,
      // action mix, role, key scope, product and total offered request rate.
      for (const kind of ["shared", "separate", "separate", "shared"] as const) {
        const before = await uses();
        const data = await phase(workloads[kind]);
        const used = await uses() - before;
        console.log("MCP_LOAD", JSON.stringify({ kind, rounds, interval, used, ...data }));
        if (data.all.passed !== data.all.offered || used !== data.all.offered) await diagnostic(kind, used);
        expect(data.all.offered).toBe(4 * rounds);
        expect(data.all.failures).toEqual({});
        expect(used).toBe(data.all.offered);
        search += data.search.passed;
        reads += data.read.passed;
      }
    }
    expect(stack.unexpected).toEqual([]);
    const total = search + reads;
    // Every use has a committed audit row. The key's display timestamp
    // tracks the latest one, even for overlapping calls with the same key.
    const seen = await issuer.prepare(`select count(*) as n from "mcpAccessKey" k
      where k."lastUsedAt" = (select max(a."at") from auditLog a where a.action='mcp_key.used'
        and a.outcome='success' and a.target=k.id and a."organizationId"=k."organizationId"
        and a."userId"=k."userId")`).first("n");
    expect(Number(seen)).toBe(keys);
    const report = await stack.health();
    expect(report.operations).toMatchObject([
      { operation: "all", requests: total, serverFailures: 0, clientErrors: 0, toolErrors: 0,
        rpcErrors: 0, directoryPages: search, partialPages: 0, outcomes: { result: total } },
      { operation: "admetos_search", requests: search }, { operation: "admetos_call", requests: reads },
    ]);
    expect(report.events["mcp.policy_decision"]).toBe(reads);
    console.log("MCP_HEALTH", JSON.stringify(report));
    expect(await db.prepare("select count(*) from admetos_mcp_commands").first("count(*)")).toBe(0);
  } finally {
    await stack.dispose();
    env.sqlite.close();
  }
}, 180_000);
