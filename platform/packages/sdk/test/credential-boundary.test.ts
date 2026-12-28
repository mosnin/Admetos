import { afterEach, describe, expect, it, vi } from "vitest";
import { ACCESS_TOKEN_TYPE, EVENTS_AUDIENCE } from "@admetos/contracts";
import {
  appToken, busToken, deviceLogin, exchangeToken, mintAgentToken, TokenRequestError,
} from "../src/auth.js";

const issuer = "https://issuer.example";
const client = { issuer, clientId: "demo", clientSecret: "secret-local-only" };
const ok = { access_token: "access", token_type: "Bearer", expires_in: 300, scope: "events:publish" };
const discovery = {
  issuer, token_endpoint: issuer + "/token", device_authorization_endpoint: issuer + "/device-code",
};
const code = {
  device_code: "private", user_code: "X-42", expires_in: 60, interval: 5, verification_uri: issuer + "/device",
};
const login = { issuer, clientId: "native", scopes: ["openid" as const], prompt: vi.fn(), sleep: async () => {} };
function scripted(...responses: Response[]) {
  return vi.fn<typeof fetch>(async () => {
    const response = responses.shift();
    if (!response) throw new Error("unexpected call");
    return response;
  });
}

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

describe("credential dispatch", () => {
  it("never turns an explicit empty or malformed scope list into an unrestricted grant", async () => {
    const fetch = scripted();
    const opts = { ...client, fetch };
    for (const scopes of [[], ["constructor"], ["context:read org:admin"], [""]] as never[][]) {
      await expect(appToken({ ...opts, scopes, org: "demo" })).rejects.toMatchObject({ code: "invalid_scope" });
      await expect(busToken({ ...opts, scopes, refreshToken: "old" })).rejects.toMatchObject({ code: "invalid_scope" });
      await expect(exchangeToken({ ...opts, scopes, subjectToken: "subject", appId: "notes" })).rejects.toMatchObject({ code: "invalid_scope" });
      await expect(mintAgentToken({ ...opts, scopes, agent: { id: "agt_abcdefgh", name: "Helper" }, org: "demo", appId: "notes" })).rejects.toMatchObject({ code: "invalid_scope" });
      await expect(deviceLogin({ ...login, scopes, fetch })).rejects.toMatchObject({ code: "invalid_scope" });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("requires a matching catalog precondition on bound exchanges and never silently downgrades", async () => {
    const catalogBinding = "sha256:" + "a".repeat(64);
    const opts = { ...client, catalogBinding, subjectToken: "subject", appId: "notes" };
    const token = { ...ok, issued_token_type: ACCESS_TOKEN_TYPE };
    const fetch = scripted();
    await expect(exchangeToken({ ...opts, catalogBinding: "unbound", fetch })).rejects.toMatchObject({ code: "invalid_request" });
    expect(fetch).not.toHaveBeenCalled();
    for (const echo of [null, undefined, "sha256:" + "b".repeat(64), catalogBinding]) {
      const deliver = scripted(Response.json({ ...token, admetos_catalog_binding: echo }));
      const clientCall = exchangeToken({ ...opts, fetch: deliver });
      if (echo === catalogBinding) expect(await clientCall).toEqual(token);
      else await expect(clientCall).rejects.toMatchObject({ code: "invalid_response" });
      expect(deliver).toHaveBeenCalledTimes(1);
      expect(new URLSearchParams(deliver.mock.calls[0]![1]!.body as string).getAll("admetos_catalog_binding")).toEqual([catalogBinding]);
    }
  });

  it("rejects a token response granting a permission the caller did not request", async () => {
    const wide = { ...ok, scope: "events:publish org:admin" };
    const fetch = scripted(
      Response.json(wide), Response.json(wide), Response.json({ ...wide, issued_token_type: ACCESS_TOKEN_TYPE }),
      Response.json(wide), Response.json(discovery), Response.json(code), Response.json(wide),
      Response.json(ok), Response.json({ ...ok, scope: undefined }),
    );
    const opts = { ...client, fetch, scopes: ["events:publish" as const] };
    const invalid = { code: "invalid_response" };
    await expect(appToken({ ...opts, org: "demo" })).rejects.toMatchObject(invalid);
    await expect(busToken({ ...opts, refreshToken: "old" })).rejects.toMatchObject(invalid);
    await expect(exchangeToken({ ...opts, subjectToken: "subject", appId: "notes" })).rejects.toMatchObject(invalid);
    await expect(mintAgentToken({ ...client, fetch, agent: { id: "agt_abcdefgh", name: "Helper" }, org: "demo", appId: "notes" })).rejects.toMatchObject(invalid);
    await expect(deviceLogin({ ...login, fetch })).rejects.toMatchObject(invalid);
    await expect(appToken({ ...opts, scopes: ["events:publish", "events:read"], org: "demo" })).resolves.toEqual(ok);
    await expect(appToken({ ...opts, org: "demo" })).resolves.toEqual(ok);
    expect(fetch).toHaveBeenCalledTimes(9);
  });

  it("pins every grant to a configured service and returns only documented fields", async () => {
    const fetch = scripted(
      Response.json({ ...ok, unrelated: "private" }),
      Response.json({ ...ok, refresh_token: "rotated" }),
      Response.json({ ...ok, issued_token_type: ACCESS_TOKEN_TYPE }),
      Response.json(ok),
    );
    const opts = { ...client, fetch };
    expect(await appToken({ ...opts, org: "demo", resource: EVENTS_AUDIENCE })).toEqual(ok);
    expect(await busToken({ ...opts, refreshToken: "old" })).toEqual({ ...ok, refresh_token: "rotated" });
    expect(await exchangeToken({ ...opts, subjectToken: "subject", appId: "notes" })).toEqual({ ...ok, issued_token_type: ACCESS_TOKEN_TYPE });
    expect(await mintAgentToken({ ...opts, agent: { id: "agt_abcdefgh", name: "Helper" }, org: "demo", appId: "notes" })).toEqual(ok);
    for (const [url, init] of fetch.mock.calls) {
      expect(url).toBe(issuer + "/oauth2/token");
      expect(init).toMatchObject({ method: "POST", redirect: "manual", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer" });
      expect(new Headers(init?.headers).get("authorization")).toMatch(/^Basic /);
    }
  });

  it("validates the spelling of the issuer before dispatch without echoing it", async () => {
    const fetch = scripted();
    for (const address of [
      "http://issuer.example", "https://user:private@issuer.example", issuer + "?private", issuer + "#private",
      issuer + "\\private", " https://issuer.example", "https://issuer.example:bad", "https://", issuer + "/\n",
    ]) {
      await expect(busToken({ ...client, issuer: address, refreshToken: "old", fetch })).rejects.toMatchObject({ code: "invalid_issuer", message: "invalid_issuer" });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses to follow a redirect and discards its body", async () => {
    const cancel = vi.fn();
    const fetch = scripted(new Response(new ReadableStream({ cancel }), { status: 307, headers: { location: "https://other.example" } }));
    await expect(busToken({ ...client, refreshToken: "old", fetch })).rejects.toMatchObject({ code: "invalid_response" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("enforces byte and UTF-8 limits even without an honest length", async () => {
    const fetch = scripted(
      new Response('{"note":"' + "é".repeat(33_000) + '"}'),
      new Response(new Uint8Array([0xff])),
      new Response(null, { headers: { "content-length": "99999999" } }),
      new Response('{"secret":"private"'),
    );
    for (const expected of ["payload_too_large", "invalid_response", "payload_too_large", "invalid_response"]) {
      await expect(appToken({ ...client, org: "demo", fetch })).rejects.toMatchObject({ code: expected, message: expected });
    }
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("keeps remote error details and transport exceptions out of OAuth errors", async () => {
    const fetch = scripted(
      Response.json({ error: "invalid_grant", error_description: "private" }, { status: 400 }),
      Response.json({ error: "private", error_description: "private" }, { status: 401 }),
      new Response("private", { status: 503 }),
    );
    for (const expected of ["invalid_grant", "http_401", "http_503", "unavailable"]) {
      await expect(busToken({ ...client, refreshToken: "old", fetch })).rejects.toMatchObject({ code: expected, message: expected });
    }
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("rejects malformed successes and mixed grant responses", async () => {
    for (const change of [
      { access_token: "" }, { access_token: "not a token" }, { token_type: "Other" },
      { expires_in: 0 }, { expires_in: 0.5 }, { scope: [] }, { error: "invalid_grant" },
      { id_token: "extra" }, { refresh_token: "extra" },
    ]) {
      const fetch = scripted(Response.json({ ...ok, ...change }));
      await expect(appToken({ ...client, org: "demo", fetch })).rejects.toBeInstanceOf(TokenRequestError);
    }
    const fetch = scripted(Response.json(ok), Response.json({ ...ok, expires_in: 301 }));
    await expect(exchangeToken({ ...client, subjectToken: "subject", appId: "notes", fetch })).rejects.toMatchObject({ code: "invalid_response" });
    await expect(mintAgentToken({ ...client, agent: { id: "agt_abcdefgh", name: "Helper" }, org: "demo", appId: "notes", fetch })).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("cancels a late response and never retries a possibly spent grant", async () => {
    vi.useFakeTimers();
    let release!: (reply: Response) => void;
    const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise<Response>((resolve) => { release = resolve; }));
    const cancel = vi.fn();
    const result = expect(busToken({ ...client, refreshToken: "old", fetch })).rejects.toMatchObject({ code: "deadline_exceeded" });
    await vi.advanceTimersByTimeAsync(10_000);
    await result;
    release(new Response(new ReadableStream({ cancel })));
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("honors cancellation before dispatch and during a blocked body", async () => {
    const cancel = vi.fn();
    const fetch = scripted(new Response(new ReadableStream({ cancel })));
    const opts = { ...client, org: "demo", fetch };
    await expect(appToken({ ...opts, signal: AbortSignal.abort("private") })).rejects.toMatchObject({ code: "aborted" });
    expect(fetch).not.toHaveBeenCalled();
    const outer = new AbortController();
    const result = appToken({ ...opts, signal: outer.signal });
    await Promise.resolve();
    outer.abort("private");
    await expect(result).rejects.toMatchObject({ code: "aborted", message: "aborted" });
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe("device grant", () => {
  it("checks issuer metadata and both endpoints before submitting a client id", async () => {
    for (const change of [
      { issuer: issuer + "/" }, { issuer: undefined }, { device_authorization_endpoint: "https://other.example" },
      { token_endpoint: "http://issuer.example/token" }, { token_endpoint: "https://user@issuer.example/token" },
    ]) {
      const fetch = scripted(Response.json({ ...discovery, ...change }));
      await expect(deviceLogin({ ...login, fetch })).rejects.toThrow(/invalid_(issuer|endpoint)/);
      expect(fetch).toHaveBeenCalledOnce();
      expect(login.prompt).not.toHaveBeenCalled();
    }
  });

  it("displays no untrusted prompt and drops unknown errors", async () => {
    for (const change of [
      { user_code: "line\nbreak" }, { device_code: "" }, { expires_in: "60" }, { interval: 0 },
      { verification_uri_complete: "https://other.example" }, { verification_uri: issuer + "#private" },
    ]) {
      const fetch = scripted(Response.json(discovery), Response.json({ ...code, ...change }));
      await expect(deviceLogin({ ...login, fetch })).rejects.toThrow(/invalid_(response|endpoint)/);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(login.prompt).not.toHaveBeenCalled();
    }
    const fetch = scripted(Response.json(discovery), Response.json(code), Response.json({ error: "private" }, { status: 400 }));
    await expect(deviceLogin({ ...login, fetch })).rejects.toMatchObject({ code: "http_400", message: "http_400" });
    expect(login.prompt.mock.calls[0]![0]).toEqual({ userCode: "X-42", verificationUri: issuer + "/device", expiresIn: 60 });
  });

  it("charges prompt time to the code and stops even if the prompt ignores cancellation", async () => {
    vi.useFakeTimers();
    const fetch = scripted(Response.json(discovery), Response.json(code));
    const result = expect(deviceLogin({ ...login, fetch, prompt: () => new Promise<void>(() => {}) })).rejects.toMatchObject({ code: "expired_token" });
    await vi.advanceTimersByTimeAsync(60_000);
    await result;
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a finite polling budget when an injected sleep resolves immediately", async () => {
    const pending = () => Response.json({ error: "authorization_pending" }, { status: 400 });
    const fetch = scripted(Response.json(discovery), Response.json({ ...code, expires_in: 12 }), pending(), pending());
    await expect(deviceLogin({ ...login, fetch })).rejects.toMatchObject({ code: "expired_token" });
    expect(fetch).toHaveBeenCalledTimes(4);
  });
});
