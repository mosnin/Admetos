import { describe, expect, it } from "vitest";
import { AppManifest, WEBHOOK_LIMITS, type WebhookBinding } from "@admetos/contracts";
import { memoryStore } from "../src/storage.js";
import { webhookRegistry, type WebhookAuthority, type WebhookKey, type WebhookOptions } from "../src/subscriptions.js";

const { preparationMs } = WEBHOOK_LIMITS;
const origin = "https://events.example.test/bus", token = "private-client-only";
const filter = "com.admetos.operate.task.*", endpoint = "https://notes.example.org/events";
const target = { filter, endpoint };
const manifest = AppManifest.parse({
  manifestVersion: 1, id: "notes", name: "Notes", description: "Shared workspace notes.",
  homepage: "https://notes.example.org", publisher: { name: "Notes", url: "https://notes.example.org" },
  auth: { scopes: ["openid", "events:subscribe"], redirectUris: ["https://notes.example.org/cb"] },
  events: { subscribes: [target] },
});
const grant = { installationId: "local-only", revision: 3 }, installation = { id: "sample", generation: 2 };
const orgId = "org_sample01", appId = manifest.id, id = "sub_" + "a".repeat(32);
const body = { ...target, webhookVersion: 1 as const, orgId, appId };
const binding: WebhookBinding = { ...body, id, installation, createdAt: 12_345 };
const secret = "whsec_" + "1".repeat(64);
const prepared = { binding, state: "prepared", expiresAt: binding.createdAt + preparationMs };
const offer = { ...prepared, secret }, active = { binding, state: "active" };
type Reply = Response | (() => Response);

function fixture(...answers: Reply[]) {
  const calls: { url: string; method?: string; body?: unknown }[] = [], metrics: unknown[] = [], order: string[] = [];
  const state = {
    current: { grant, installation } as WebhookAuthority | null,
    key: null as WebhookKey | null,
    before: undefined as (() => void) | undefined,
  };
  const fetch: typeof globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body && JSON.parse(String(init.body)) });
    order.push("send");
    expect(init).toMatchObject({ cache: "no-store", credentials: "omit", redirect: "manual" });
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer " + token);
    expect(headers.get("traceparent")).toMatch(/^00-/);
    const answer = answers.shift();
    if (!answer) throw new Error("Unexpected call");
    return typeof answer === "function" ? answer() : answer;
  };
  const options: WebhookOptions = {
    manifest, orgId, fetch, store: memoryStore(), current: () => state.current,
    token() { state.before?.(); return token; },
    baseUrl: origin, onRequest: m => { metrics.push(m); },
    vault: {
      save(entry) {
        order.push("save");
        expect(Object.isFrozen(entry) && Object.isFrozen(entry.binding) && Object.isFrozen(entry.grant)).toBe(true);
        state.key = structuredClone(entry);
      },
      read(ref) {
        order.push("read");
        expect(ref).toEqual({ orgId, appId, id });
        return state.key;
      },
    },
  };
  return { calls, metrics, state, order, options, registry: webhookRegistry(options) };
}

const initial = () => Response.json(offer, { status: 201 });

describe("webhook registry", () => {
  it("retains and reads back the private key before returning a frozen receipt, then resumes with a fresh client", async () => {
    const h = fixture(initial(), Response.json(active), Response.json(active), Response.json({ retired: binding }));
    const receipt = await h.registry.prepare(target);
    expect(receipt).toEqual(prepared);
    expect(h.order).toEqual(["send", "save", "read"]);
    expect(Object.isFrozen(receipt.binding.installation)).toBe(true);
    const next = webhookRegistry(h.options);
    expect(await next.activate(receipt.binding)).toEqual(active);
    expect(await next.inspect(binding)).toEqual(active);
    await next.retire(binding);
    expect(h.order).toEqual(["send", "save", "read", "read", "send", "send", "send"]);
    const path = origin + "/v1/webhooks/";
    expect(h.calls).toEqual([
      { url: path + "prepare", method: "POST", body },
      { url: path + id + "/activate", method: "POST", body: binding },
      { url: path + id, method: "GET", body: undefined },
      { url: path + id + "/retire", method: "POST", body: binding },
    ]);
    expect(h.metrics).toHaveLength(4);
    for (const privatePart of [secret, token, grant.installationId]) {
      expect(JSON.stringify([receipt, h.metrics, h.calls])).not.toContain(privatePart);
    }
  });

  it("accepts exact declared targets and rejects broadening, normalization, private hosts, extras and wrong owner before sending", async () => {
    const h = fixture();
    const config = structuredClone(manifest);
    config.events.subscribes.push({ filter, endpoint: "https://127.0.0.1/events" });
    const registry = webhookRegistry({ ...h.options, manifest: config });
    config.events.subscribes.push({ filter, endpoint: endpoint + "s" });
    for (const change of [{ filter: "com.admetos.*" }, { endpoint: endpoint + "s" }, { endpoint: endpoint + "?" },
      { endpoint: "https://127.0.0.1/events" }, { quiet: { after_seconds: 60, match: {} } }, { extra: 1 }]) {
      await expect(registry.prepare({ ...target, ...change })).rejects.toMatchObject({ code: "invalid_argument", sent: false });
    }
    for (const change of [{ id: id + "/" }, { appId: "ledger" }, { orgId: "elsewhere" }, { secret }]) {
      await expect(registry.retire({ ...binding, ...change })).rejects.toMatchObject({ code: "invalid_argument", sent: false });
    }
    expect(h.calls).toHaveLength(0);
  });

  it("rejects any alteration of a preparation before retention", async () => {
    for (const data of [
      { ...offer, secret: "invalid" }, { ...offer, other: true }, { ...offer, expiresAt: offer.expiresAt + 1 },
      ...[{ orgId: "other" }, { appId: "other" }, { endpoint: endpoint + "s" }, { filter: "com.admetos.*" },
        { installation: { ...installation, generation: 1 } }, { webhookVersion: 2 }, { id: "missing" },
        { quiet: { after_seconds: 90, match: {} } }].map(change => ({ ...offer, binding: { ...binding, ...change } })),
    ]) {
      const h = fixture(Response.json(data, { status: 201 }));
      await expect(h.registry.prepare(target)).rejects.toMatchObject({ code: "invalid_response", sent: true });
      expect(h.state.key).toBeNull();
    }
    const h = fixture(Response.json(offer));
    await expect(h.registry.prepare(target)).rejects.toMatchObject({ code: "invalid_response", status: 200 });
  });

  it("does not activate after an incomplete save, a failed read or a changed grant", async () => {
    const h = fixture(initial());
    h.options.vault.save = () => {};
    await expect(h.registry.prepare(target)).rejects.toMatchObject({ code: "precondition_failed", sent: true });
    await expect(h.registry.activate(binding)).rejects.toMatchObject({ code: "precondition_failed", sent: false });
    h.state.key = { grant, binding: { ...binding, endpoint: endpoint + "/other" }, secret };
    await expect(h.registry.activate(binding)).rejects.toMatchObject({ code: "precondition_failed" });
    h.state.key = { grant, binding, secret };
    for (const current of [null, { grant: { ...grant, revision: 4 }, installation },
      { grant: { ...grant, installationId: "later" }, installation },
      { grant, installation: { ...installation, generation: 3 } }]) {
      h.state.current = current;
      await expect(h.registry.activate(binding)).rejects.toMatchObject({ code: "forbidden", sent: false });
    }
    h.state.current = { grant, installation };
    h.state.before = () => { h.state.current = null; };
    await expect(h.registry.activate(binding)).rejects.toMatchObject({ code: "forbidden", sent: false });
    expect(h.calls).toHaveLength(1);
  });

  it("checks the grant again after dispatch and leaves a keyless reconciliation path", async () => {
    const h = fixture(initial(), () => {
      h.state.current = null;
      return Response.json(active);
    }, Response.json(active), Response.json({ retired: binding }));
    await h.registry.prepare(target);
    await expect(h.registry.activate(binding)).rejects.toMatchObject({ code: "forbidden", sent: true });
    h.state.key = null;
    expect(await h.registry.inspect(binding)).toEqual(active);
    await h.registry.retire(binding);
    expect(h.calls).toHaveLength(4);
  });

  it("does not report success for a substituted, paused-until-invalid, disabled or unpromoted response", async () => {
    const swapped = { ...binding, id: "sub_" + "b".repeat(32) };
    for (const data of [prepared, { ...active, binding: swapped }, { ...active, secret },
      { binding, state: "paused", pausedUntil: -1 }, { binding, state: "disabled", reason: "uninstalled", disabledAt: 1 }]) {
      const h = fixture(initial(), Response.json(data));
      await h.registry.prepare(target);
      await expect(h.registry.activate(binding)).rejects.toMatchObject({ code: "invalid_response", sent: true });
    }
    const h = fixture(Response.json({ ...active, binding: swapped }), Response.json({ retired: swapped }));
    await expect(h.registry.inspect(binding)).rejects.toMatchObject({ code: "invalid_response", sent: true });
    await expect(h.registry.retire(binding)).rejects.toMatchObject({ code: "invalid_response", sent: true });
  });

  it("does not automatically repeat a mutation, never exposes a failed provider's message and bounds read retries", async () => {
    const hidden = secret + "/" + token;
    const h = fixture(initial(), () => { throw new Error(hidden); }, Response.json({ error: hidden }, {
      status: 503, headers: { "retry-after": "0" },
    }), Response.json(active));
    await h.registry.prepare(target);
    const error = await h.registry.activate(binding).catch(e => e);
    expect(error).toMatchObject({ code: "unavailable", sent: true });
    expect(h.calls).toHaveLength(2);
    expect(await h.registry.inspect(binding)).toEqual(active);
    expect(h.calls).toHaveLength(4);
    expect(JSON.stringify([error, h.metrics, String(error)])).not.toContain(hidden);
    const other = fixture(initial());
    other.options.vault.save = () => { throw new Error(hidden); };
    const failure = await other.registry.prepare(target).catch(e => e);
    expect(failure).toMatchObject({ code: "unavailable", sent: true });
    expect(JSON.stringify([failure, other.metrics, String(failure)])).not.toContain(hidden);
    const down = fixture(Response.json({ error: hidden }, { status: 503 }));
    await expect(down.registry.prepare(target)).rejects.toMatchObject({ code: "unavailable", sent: true });
    expect(down.calls).toHaveLength(1);
  });

  it("cancels before sending and during key storage without a later activation", async () => {
    const h = fixture(initial());
    const controller = new AbortController();
    controller.abort();
    await expect(h.registry.prepare(target, { signal: controller.signal })).rejects.toMatchObject({ code: "aborted", sent: false });
    let notify!: () => void, release!: () => void;
    const saved = new Promise<void>(resolve => { notify = resolve; });
    const pending = new Promise<void>(resolve => { release = resolve; });
    const abort = new AbortController();
    let signal: AbortSignal | undefined;
    h.options.vault.save = async (_, stop) => {
      signal = stop;
      notify();
      await pending;
    };
    const p = h.registry.prepare(target, { signal: abort.signal });
    await saved;
    abort.abort();
    await expect(p).rejects.toMatchObject({ code: "aborted", sent: true });
    expect(signal?.aborted).toBe(true);
    release();
    expect(h.order).toEqual(["send"]);
    h.options.vault.read = () => new Promise<null>(() => {});
    await expect(h.registry.activate(binding, { timeoutMs: 10 })).rejects.toMatchObject({ code: "deadline_exceeded", sent: false });
    expect(h.calls).toHaveLength(1);
  });
});
