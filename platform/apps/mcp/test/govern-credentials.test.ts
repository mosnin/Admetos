import { afterEach, describe, expect, it, vi } from "vitest";
import { PolicyRequest } from "@admetos/contracts";
import { accountsServiceToken, httpApprovals } from "../src/govern.js";
import { httpPolicy } from "../src/policy.js";
import { readAuthorityJson } from "../src/authority-json.js";

const client = { issuer: "https://accounts.example.invalid", clientId: "gateway", clientSecret: "fixture" };
const url = "https://policy.example.invalid";
const grant = { token_type: "Bearer", expires_in: 300, scope: "policy:decide" };
const ok = (access_token: string) => Response.json({ ...grant, access_token });
const signal = () => new AbortController().signal;
const question = PolicyRequest.parse({
  version: 1, context: { traceId: "a".repeat(32), at: "2026-12-06T12:00:00.000Z" },
  action: { app: "drive", tool: "list_files", declared: true, irreversible: false, areas: [], effect: "read",
    argumentsHash: "sha256:" + "4".repeat(64) },
  principal: { kind: "person", id: "example", role: "member", scopes: ["drive:read"], delegation: [],
    org: { id: "org_one", slug: "example" } },
});

function blocked() {
  const callers: { signal: AbortSignal; reply: (response: Response) => void }[] = [];
  const work: Promise<void>[] = [];
  const token = accountsServiceToken({
    ...client, waitUntil: task => work.push(task),
    fetch: async (_input, init) => new Promise<Response>(reply => callers.push({ signal: init!.signal!, reply })),
  });
  return { callers, token, work };
}

afterEach(() => vi.useRealTimers());

describe("policy service credential isolation", () => {
  it("coalesces 128 concurrent calls while isolating the first caller's cancellation", async () => {
    const { callers, token, work } = blocked();
    const controls = Array.from({ length: 128 }, () => new AbortController());
    const all = Promise.allSettled(controls.map(c => token.bearer(c.signal)));
    expect(callers).toHaveLength(1);
    expect(work).toHaveLength(1);
    controls[0]!.abort();
    controls[73]!.abort();
    expect(callers[0]!.signal.aborted).toBe(false);
    callers[0]!.reply(ok("first"));
    const results = await all;
    for (const [i, result] of results.entries()) {
      if (i === 0 || i === 73) expect(result.status).toBe("rejected");
      else expect(result).toEqual({ status: "fulfilled", value: "first" });
    }
    await work[0];
    controls.forEach(c => c.abort());
    expect(callers[0]!.signal.aborted).toBe(false);
    await expect(token.bearer(controls[3]!.signal)).rejects.toThrow("cancelled");
    await expect(token.bearer(signal())).resolves.toBe("first");
    expect(callers).toHaveLength(1);
  });

  it("checks all 192 cancellation subsets, directions and issuer outcomes for five callers", async () => {
    let cases = 0;
    for (const completion of ["ok", "failure", "forget"]) for (const reverse of [false, true]) for (let mask = 0; mask < 32; mask++) {
      const { callers, token, work } = blocked();
      const controls = Array.from({ length: 5 }, () => new AbortController());
      const all = Promise.allSettled(controls.map(c => token.bearer(c.signal)));
      let remaining = 5;
      for (let j = 0; j < 5; j++) {
        const i = reverse ? 4 - j : j;
        if (mask & (1 << i)) {
          controls[i]!.abort();
          expect(callers[0]!.signal.aborted).toBe(--remaining === 0);
        }
      }
      if (completion === "forget") token.forget();
      else callers[0]!.reply(completion === "ok" ? ok("current") : new Response(null, { status: 503 }));
      const results = await all;
      for (const [i, result] of results.entries()) {
        if (completion === "ok" && !(mask & (1 << i))) expect(result).toEqual({ status: "fulfilled", value: "current" });
        else expect(result.status).toBe("rejected");
      }
      expect(callers).toHaveLength(1);
      expect(work).toHaveLength(1);
      await work[0];
      cases++;
    }
    expect(cases).toBe(192);
  });

  it("discards forgotten and abandoned responses without clearing or overwriting a newer flight", async () => {
    const { callers, token, work } = blocked();
    const c = new AbortController();
    const first = token.bearer(c.signal);
    c.abort();
    await expect(first).rejects.toThrow("cancelled");
    const second = token.bearer(signal());
    token.forget();
    await expect(second).rejects.toThrow("cancelled");
    expect(callers.map(call => call.signal.aborted)).toEqual([true, true]);
    const third = token.bearer(signal());
    callers[0]!.reply(ok("obsolete"));
    await new Promise(r => setTimeout(r, 0));
    const fourth = token.bearer(signal());
    expect(callers).toHaveLength(3);
    callers[2]!.reply(ok("active"));
    await expect(Promise.all([third, fourth])).resolves.toEqual(["active", "active"]);
    callers[1]!.reply(ok("obsolete"));
    await new Promise(r => setTimeout(r, 0));
    expect(await token.bearer(signal())).toBe("active");
    await Promise.all(work);
  });

  it("releases the Worker event and permits recovery even if Accounts ignores cancellation", async () => {
    vi.useFakeTimers();
    const { callers, token, work } = blocked();
    const done = vi.fn();
    const refresh = Promise.allSettled([token.bearer(signal()), token.bearer(signal())]);
    void work[0]!.then(done);
    await vi.advanceTimersByTimeAsync(2999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledOnce();
    expect((await refresh).map(r => r.status)).toEqual(["rejected", "rejected"]);
    expect(callers[0]!.signal.aborted).toBe(true);
    const recovery = token.bearer(signal());
    callers[1]!.reply(ok("recovered"));
    await expect(recovery).resolves.toBe("recovered");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("measures lifetime from the start of the grant and refreshes on clock rollback", async () => {
    let clock = 100, mints = 0;
    const token = accountsServiceToken({
      ...client, now: () => clock, fetch: async () => { clock += 500; return ok("t" + ++mints); },
    });
    expect(await token.bearer(signal())).toBe("t1");
    clock = 270_099;
    expect(await token.bearer(signal())).toBe("t1");
    clock = 270_100;
    expect(await token.bearer(signal())).toBe("t2");
    clock = 0;
    expect(await token.bearer(signal())).toBe("t3");
    const expired = accountsServiceToken({
      ...client, now: () => clock, fetch: async () => { clock += 300_000; return ok("expired"); },
    });
    await expect(expired.bearer(signal())).rejects.toThrow("Expired");
  });

  it("rejects duplicate decoded members and rounded counters at every authority boundary", async () => {
    const receive = (text: string) => readAuthorityJson(new Response(text), 65536, signal());
    const body = { a: { b: 2, '"': null, text: 'an escaped quote \\" and : {} 1.5e9' }, nested: [{ b: 3 }, { b: 4 }] };
    expect(await receive(JSON.stringify(body, null, 2))).toEqual(body);
    for (const bad of [
      '{"a":1,"a":1}', '{"\\u0061":{"more":2},"a":3}', '[{"a":1,"\\u0061":2}]',
      '{"a":1.00000000000000001}', '{"a":1e-400}', '[9007199254740993]',
    ]) await expect(receive(bad)).rejects.toThrow();
    const raw = JSON.stringify({ ...grant, access_token: "t" });
    const token = accountsServiceToken({ ...client, fetch: async () => new Response('{"scope":"another",' + raw.slice(1)) });
    await expect(token.bearer(signal())).rejects.toThrow("Accounts refused");
  });

  it("rejects malformed grants without reflecting issuer bodies or transport errors", async () => {
    for (const patch of [
      { expires_in: 0 }, { expires_in: 301 }, { expires_in: "300" }, { expires_in: undefined }, { expires_in: 1.5 },
      { error: "invalid_client" }, { token_type: "DPoP" }, { token_type: undefined }, { scope: "policy:decide other" }, { scope: "" },
      { access_token: undefined }, { access_token: "" }, { access_token: "a b" }, { access_token: "x".repeat(4097) },
    ]) {
      const token = accountsServiceToken({ ...client, fetch: async () => Response.json({ ...grant, access_token: "t", ...patch }) });
      await expect(token.bearer(signal())).rejects.toThrow("Accounts refused");
    }
    const replies = [Response.json({ ...grant, access_token: "t" }, { status: 201 }),
      Response.json({ error: "details", error_description: "details" }, { status: 400 }), Response.json(null)];
    const token = accountsServiceToken({
      ...client, fetch: async () => { const next = replies.shift(); if (!next) throw Error("details"); return next; },
    });
    for (const code of [201, 400, 200]) await expect(token.bearer(signal())).rejects.toThrow("Accounts refused the service token (" + code + ")");
    await expect(token.bearer(signal())).rejects.toThrow(/^Service token unavailable$/);
  });

  it("invalidates only the refused token and never repeats the decision or approval action", async () => {
    let count = 0;
    const credential = accountsServiceToken({ ...client, fetch: async () => ok("t" + ++count) });
    const seen: (string | null)[] = [];
    const config = { credential, url, fetch: async (_input: unknown, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get("authorization"));
      return new Response(null, { status: [401, 403, 503][seen.length - 1] });
    } };
    await expect(httpPolicy(config).decide(question, signal())).rejects.toThrow("answered 401");
    await expect(httpApprovals(config).state("org", "handle", signal())).rejects.toThrow("answered 403");
    expect(await credential.bearer(signal())).toBe("t3");
    credential.rejected!("t1");
    await expect(httpPolicy(config).decide(question, signal())).rejects.toThrow("answered 503");
    expect(await credential.bearer(signal())).toBe("t3");
    expect(count).toBe(3);
    expect(seen).toEqual(["Bearer t1", "Bearer t2", "Bearer t3"]);
  });

  it("registers the leader before invoking reentrant transport code", async () => {
    const c = new AbortController();
    const token = accountsServiceToken({ ...client, fetch: async () => { c.abort(); return ok("old"); } });
    await expect(token.bearer(c.signal)).rejects.toThrow("cancelled");
    await expect(token.bearer(signal())).resolves.toBe("old");
    const broken = accountsServiceToken({ ...client, waitUntil() { throw Error("private details"); } });
    await expect(broken.bearer(signal())).rejects.toThrow("cancelled");
  });
});
