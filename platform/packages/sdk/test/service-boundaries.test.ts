import { afterEach, describe, expect, it, vi } from "vitest";
import { agentRegistryClient, residentsClient } from "../src/agents.js";
import { connectionsClient, connectionsTokens } from "../src/connections.js";
import { createEvent, eventsClient } from "../src/events.js";
import { messagingClient } from "../src/messaging.js";
import { resolveUrn } from "../src/objects.js";
import { ablyProvider } from "../src/realtime.js";
import { fetchManifest, readManifest } from "../src/manifest.js";
import { dohResolver, guardedFetch } from "../src/ssrf.js";
import { parseJson } from "../src/wire-json.js";

const url = "https://demo.example";
const credentials = { clientId: "client", clientSecret: "local-only" };
const token = (access_token: string) => Response.json({
  access_token, token_type: "Bearer", expires_in: 300, scope: "connections:read connections:use",
});
const event = createEvent({
  source: "adm://demo", type: "com.admetos.demo.task.created", orgid: "org_abcdefgh",
  subject: "urn:admetos:demo:task:id1", actortype: "system", actorid: "demo", data: {},
});

afterEach(() => { vi.useRealTimers(); });

describe("service credentials", () => {
  it("requires HTTPS and refuses ambient URL components before acquiring credentials", () => {
    const source = vi.fn(() => "tok");
    for (const address of ["http://demo.example", "https://user@demo.example", url + "?", url + "#x"]) {
      expect(() => connectionsClient({ url: address, token: source })).toThrow();
      expect(() => messagingClient({ ...credentials, url: address, org: "demo" })).toThrow();
      expect(() => eventsClient({ baseUrl: address, token: "tok" })).toThrow();
      expect(() => residentsClient({ url: address, token: source })).toThrow();
      expect(() => agentRegistryClient({ url: address, token: source })).toThrow();
      expect(() => ablyProvider({ baseUrl: address, apiKey: "key:value" })).toThrow();
    }
    expect(source).not.toHaveBeenCalled();
  });

  it("charges token acquisition to the caller's deadline and prevents late dispatch", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn<typeof globalThis.fetch>();
    let ready!: (token: string) => void;
    const client = connectionsClient({ url, token: () => new Promise<string>((done) => { ready = done; }), fetch });
    const attempt = expect(client.tools(["github"])).rejects.toMatchObject({ status: 0, code: "deadline_exceeded" });
    await vi.advanceTimersByTimeAsync(30_000);
    await attempt;
    ready("late");
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shares one mint per workspace and fences a cleared credential even if its reply arrives last", async () => {
    let reply!: (data: Response) => void;
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(() => new Promise<Response>((done) => { reply = done; }))
      .mockImplementationOnce(async () => token("other"))
      .mockImplementationOnce(async () => token("new"));
    const source = connectionsTokens({ ...credentials, fetch });
    const stale = Promise.allSettled([source("one"), source("one")]);
    expect(await source("two")).toBe("other");
    source.clear("one");
    expect(await source("one")).toBe("new");
    reply(token("stale"));
    expect(await stale).toMatchObject([
      { status: "rejected", reason: { code: "aborted" } },
      { status: "rejected", reason: { code: "aborted" } },
    ]);
    expect(await source("two")).toBe("other");
    expect(await source("one")).toBe("new");
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("keeps a bounded set of grant tokens", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => token("test"));
    const get = connectionsTokens({ ...credentials, fetch });
    for (let i = 0; i < 257; i++) await get("org-" + i);
    await get("org-256");
    expect(fetch).toHaveBeenCalledTimes(257);
    await get("org-0");
    expect(fetch).toHaveBeenCalledTimes(258);
    get.clear();
    await get("org-256");
    expect(fetch).toHaveBeenCalledTimes(259);
  });

  it("rejects malformed decisions, redacts remote errors and sends no credentials to redirects", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => Response.json({ ok: true, error: { code: "unknown_tool", message: "private" }, receipt: "r" }))
      .mockImplementationOnce(async () => Response.json({ error: "private", message: "private" }, { status: 403 }))
      .mockImplementationOnce(async () => new Response(null, { status: 307 }));
    const client = connectionsClient({ url, token: () => "tok", fetch });
    await expect(client.execute({ tool: "DEMO_ACTION" })).rejects.toMatchObject({ code: "invalid_response" });
    await expect(client.tools(["github"])).rejects.toMatchObject({ code: "http_403", message: "Connections http_403" });
    await expect(client.toolkits()).rejects.toMatchObject({ code: "invalid_response" });
    expect(fetch).toHaveBeenCalledTimes(3);
    for (const [, init] of fetch.mock.calls) {
      expect(init).toMatchObject({ redirect: "error", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer" });
    }
  });

  it("refuses ambiguous actor paths and invalid transitions before calling the service", () => {
    const token = vi.fn(() => "tok");
    const client = residentsClient({ url, token });
    const id = "res_" + "a".repeat(26);
    expect(() => client.get("..")).toThrow();
    expect(() => client.move(id, "other" as never)).toThrow();
    expect(() => client.move(id, "pause", 0)).toThrow();
    expect(() => client.decide(id, "urn:admetos:other:proposal:p1", "accept")).toThrow();
    expect(() => client.decide(id, "p1", "other" as never)).toThrow();
    expect(token).not.toHaveBeenCalled();
  });

  it("binds event acknowledgements and omits the raw failure document", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => Response.json({ accepted: ["different"] }))
      .mockImplementationOnce(async () => Response.json({ accepted: ["earlier"], deduplicated: { [event.id]: "earlier" } }))
      .mockImplementationOnce(async () => new Response("private", { status: 503 }));
    const client = eventsClient({ baseUrl: url, token: "tok", fetch });
    await expect(client.publish(event)).rejects.toThrow("Missing event acknowledgement");
    expect((await client.publish(event)).accepted).toEqual(["earlier"]);
    await expect(client.publish(event)).rejects.toThrow(/^publish failed: 503$/);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("validates the object and destination returned by the resolver", async () => {
    const urn = "urn:admetos:demo:task:id1";
    for (const change of [{ urn: "other" }, { app: "other" }, { kind: "other" }, { is: "unknown" }, { url: "http://demo.example" }]) {
      await expect(resolveUrn(urn, {
        fetch: async () => Response.json({ urn, app: "demo", kind: "task", is: "work", url, ...change }),
      })).rejects.toThrow();
    }
  });
});

describe("wire documents", () => {
  it("recognizes repeated object members independently of quoting", () => {
    expect(parseJson('{"label":"a:\\\"b", "values":[{"x":1},{"x":2}]}')).toMatchObject({ values: [{ x: 1 }, { x: 2 }] });
    expect(() => readManifest('{"id":"demo","\\u0069d":"other"}')).toThrow();
    expect(() => parseJson('{"safe":{"v":1,"v":2}}')).toThrow();
    expect(() => parseJson("[".repeat(51) + "]".repeat(51))).toThrow();
    expect(() => parseJson("1e5000")).toThrow();
  });

  it("cancels a manifest read at the Accounts limit and blocks a redirect", async () => {
    const cancel = vi.fn();
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => new Response(new ReadableStream({
        start(controller) { controller.enqueue(new Uint8Array(65_537)); }, cancel,
      })))
      .mockImplementationOnce(async () => new Response(null, { status: 302 }));
    await expect(fetchManifest(url, fetch)).rejects.toMatchObject({ code: "payload_too_large" });
    expect(cancel).toHaveBeenCalledOnce();
    await expect(fetchManifest(url, fetch)).rejects.toMatchObject({ code: "invalid_response" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("rejects incomplete resolution and stops before dialing after cancellation", async () => {
    const resolve = dohResolver(async () => Response.json({ Status: 0, TC: true }));
    await expect(resolve("demo.example")).rejects.toThrow("Incomplete DNS result");
    const controller = new AbortController();
    const connect = vi.fn(async () => Response.json({}));
    const request = guardedFetch(async () => {
      controller.abort();
      return ["93.184.216.34"];
    }, connect);
    await expect(request(url, { signal: controller.signal })).rejects.toThrow();
    expect(connect).not.toHaveBeenCalled();
  });
});
