import { describe, expect, it } from "vitest";
import { AdmetosError, parseWireJson, requestServiceJson, type ServiceRequest } from "../src/http.js";

const baseUrl = "https://service.test/team/";
const traceparent = "00-" + "2".repeat(32) + "-" + "f".repeat(16) + "-01";
const opts = { baseUrl, path: ["v1", "notes", "note ?#1"], bearer: "example" };
const fake = (make: () => Response) => ({ ...opts, fetch: async () => make() });

describe("one private service request", () => {
  it("encodes segments and query values and keeps the credential on the configured service", async () => {
    let attempts = 0;
    const reply = await requestServiceJson({
      ...opts, traceparent, query: new URLSearchParams({ q: "#a & b" }),
      bearer: signal => { expect(signal.aborted).toBe(false); return "local"; },
      fetch: async (url, init) => {
        attempts++;
        expect(String(url)).toBe(baseUrl + "v1/notes/note%20%3F%231?q=%23a+%26+b");
        expect(init).toMatchObject({ method: "GET", redirect: "manual", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer" });
        const headers = new Headers(init?.headers);
        expect(headers.get("authorization")).toBe("Bearer local");
        expect(headers.get("traceparent")).toBe(traceparent);
        expect(headers.has("content-type")).toBe(false);
        return Response.json({ count: 4 }, { status: 429, headers: { "retry-after": "7" } });
      },
    });
    expect(attempts).toBe(1);
    expect(reply).toEqual({ status: 429, data: { count: 4 }, retryAfter: 7 });
  });

  it("sends one form with client_secret_basic and allows an explicit empty acknowledgement", async () => {
    const res = await requestServiceJson({
      baseUrl, path: ["token"], clientId: "svc id", clientSecret: "a:b+é", form: new URLSearchParams({ text: "☃" }),
      empty204: true,
      fetch: async (url, init) => {
        const req = new Request(url, init);
        expect(req.method).toBe("POST");
        expect(req.headers.get("authorization")).toBe("Basic " + btoa("svc+id:a%3Ab%2B%C3%A9"));
        expect(await req.text()).toBe("text=%E2%98%83");
        return new Response(null, { status: 204 });
      },
    });
    expect(res).toMatchObject({ status: 204, data: {} });
    await expect(requestServiceJson({ ...fake(() => new Response(null, { status: 204 })), json: {} }))
      .rejects.toMatchObject({ code: "invalid_response", sent: true });
  });

  it("freezes the sent body before an asynchronous credential and never repeats a lost reply", async () => {
    const json = { text: "first" };
    let count = 0;
    await expect(requestServiceJson({
      ...opts, json, bearer: () => { json.text = "later"; return "key"; },
      fetch: async (_url, init) => {
        count++;
        expect(init?.method).toBe("POST");
        expect(init?.body).toBe('{"text":"first"}');
        throw new TypeError("not a public diagnostic");
      },
    })).rejects.toMatchObject({ code: "unavailable", message: "Admetos: unavailable", sent: true });
    expect(count).toBe(1);
  });

  it("rejects malformed parameters before a credential or a fetch", async () => {
    let count = 0;
    const bearer = () => { count++; return "token"; };
    for (const extra of [
      ...["http://service.test", "https://id@service.test", "https://service.test/?from=1", "https://service.test#x"].map(baseUrl => ({ baseUrl })),
      ...[[], [".."], [""], ["/"], ["a\\b"], ["a\nb"], ["\ud800"], new Array(2), Array(65).fill("x")].map(path => ({ path })),
      { empty204: true }, { timeoutMs: 0 }, { maxBytes: 0 }, { maxBytes: 4 * 1024 * 1024 + 1 },
      { json: undefined }, { json: { n: Infinity } }, { json: { name: "\udfff" } }, { traceparent: "invalid" },
      { form: new URLSearchParams() }, { clientId: "service", clientSecret: "password", form: new URLSearchParams() },
    ]) {
      const test = { ...opts, bearer, ...extra, fetch: async () => { count++; return Response.json({}); } };
      await expect(requestServiceJson(test as ServiceRequest)).rejects.toMatchObject({ sent: false });
    }
    expect(count).toBe(0);
  });

  it("validates the address, size, unique fields and UTF-8 before returning a response", async () => {
    for (const response of [
      new Response("{}", { status: 302 }),
      new Response(new Uint8Array([0xff])),
      new Response('{"x":1,"\\u0078":1}'),
      new Response('{"text":"\\ud800"}'),
      new Response('{"\\udfff":"text"}'),
      new Response("[]"), new Response("null"),
      Object.defineProperty(Response.json({}), "url", { value: "https://elsewhere.test/" }),
      Object.defineProperty(Response.json({}), "redirected", { value: true }),
    ]) {
      await expect(requestServiceJson(fake(() => response))).rejects.toMatchObject({ sent: true, code: "invalid_response" });
    }
    await expect(requestServiceJson({ ...fake(() => Response.json({ text: "雪" })), maxBytes: 12 }))
      .rejects.toMatchObject({ code: "payload_too_large", sent: true });
    expect(parseWireJson('{"text":"🐈:雪"}')).toEqual({ text: "🐈:雪" });
    expect(() => parseWireJson("[".repeat(60) + "]".repeat(60))).toThrow(AdmetosError);
  });

  it("includes the provider and transport in the deadline", async () => {
    const stall = (): Promise<never> => new Promise(() => {});
    await expect(requestServiceJson({ ...fake(() => Response.json({})), bearer: stall, timeoutMs: 5 }))
      .rejects.toMatchObject({ code: "deadline_exceeded", sent: false });
    await expect(requestServiceJson({ ...opts, fetch: stall, timeoutMs: 5 }))
      .rejects.toMatchObject({ code: "deadline_exceeded", sent: true });
    await expect(requestServiceJson({ ...opts, fetch: stall, signal: AbortSignal.abort() }))
      .rejects.toMatchObject({ code: "aborted", sent: false });
  });
});
