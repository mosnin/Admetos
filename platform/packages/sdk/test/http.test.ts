import { describe, expect, it } from "vitest";
import { AdmetosError, assertResponse, PRIVATE_FETCH, readUtf8 } from "../src/http.js";
import { AdmetosError as TransportError } from "../src/transport.js";

const bytes = (s: string) => new TextEncoder().encode(s);
function chunks(parts: Uint8Array[], headers = {}) {
  let count = 0, cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(c) {
      if (count === parts.length) c.close();
      else c.enqueue(parts[count++]!);
    },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  return { res: new Response(stream, { headers }), status: () => ({ count, cancelled, locked: stream.locked }) };
}

it("keeps a directly addressed response and refuses opaque or redirected responses across hosts", () => {
  const url = "https://example.test/request";
  const signal = new AbortController().signal;
  const answer = (props: object) => Object.assign(Object.create(null), { status: 200, url, type: "default" }, props);
  for (const type of ["basic", "cors", "default"]) assertResponse(answer({ type }), url, signal);
  for (const props of [
    { type: "error" }, { type: "opaque" }, { type: "opaqueredirect" }, { redirected: true },
    { url: url + "/other" }, { status: 0 }, { status: 302 },
  ]) {
    expect(() => assertResponse(answer(props), url, signal)).toThrow(/invalid_response/);
  }
});

describe("readUtf8", () => {
  it("uses the same typed errors as the transport and immutable fetch settings", () => {
    expect(AdmetosError).toBe(TransportError);
    expect(Object.isFrozen(PRIVATE_FETCH)).toBe(true);
  });

  it("preserves exact characters across every split and counts a BOM against the byte limit", async () => {
    const text = "\uFEFFaé📝";
    const data = bytes(text);
    for (let i = 0; i <= data.byteLength; i++) {
      const { res, status } = chunks([data.slice(0, i), data.slice(i)]);
      expect(await readUtf8(res, data.byteLength)).toBe(text);
      expect(status()).toEqual({ count: 2, cancelled: false, locked: false });
    }
    const req = new Request("https://local.test", { method: "POST", body: text });
    await expect(readUtf8(req, data.length - 1)).rejects.toMatchObject({ code: "payload_too_large", sent: false });
    expect(await readUtf8(new Response(null), 1)).toBe("");
  });

  it("stops on a declared or streamed excess without draining the rest", async () => {
    for (const declared of ["10", "1", null, "unknown"]) {
      const { res, status } = chunks([bytes("é"), bytes("é"), bytes("x")],
        declared === null ? {} : { "content-length": declared });
      await expect(readUtf8(res, 3)).rejects.toMatchObject({ code: "payload_too_large" });
      expect(status()).toEqual({ count: declared === "10" ? 0 : 2, cancelled: true, locked: false });
    }
  });

  it("rejects invalid byte sequences and never includes partial data or a stream error in the failure", async () => {
    for (const parts of [[bytes("secret"), new Uint8Array([0xc3])], [new Uint8Array([0xff]), bytes("secret")]]) {
      await expect(readUtf8(chunks(parts).res, 100)).rejects.toMatchObject({ message: "Admetos: invalid_response" });
    }
    const res = new Response(new ReadableStream({ pull(c) { c.error(new Error("secret")); } }));
    await expect(readUtf8(res, 100)).rejects.toMatchObject({ message: "Admetos: invalid_response" });
    expect(res.body!.locked).toBe(false);
  });

  it("cancels before starting and during a pending read, even when source cleanup never settles", async () => {
    for (const early of [true, false]) {
      const ctrl = new AbortController();
      let cancelled = false;
      const stream = new ReadableStream<Uint8Array>({
        pull() { return new Promise<void>(() => {}); },
        cancel() { cancelled = true; return new Promise<void>(() => {}); },
      });
      if (early) ctrl.abort("secret");
      const result = readUtf8(new Response(stream), 1, ctrl.signal);
      if (!early) ctrl.abort(new Error("secret"));
      await expect(result).rejects.toMatchObject({ code: "aborted", message: "Admetos: aborted" });
      expect(cancelled).toBe(true);
      expect(stream.locked).toBe(false);
    }
  });

  it("rejects invalid ceilings and leaves an existing reader in control", async () => {
    const res = new Response("ok");
    for (const n of [0, -1, NaN, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(readUtf8(res, n)).rejects.toMatchObject({ code: "invalid_argument" });
    }
    const reader = res.body!.getReader();
    await expect(readUtf8(res, 2)).rejects.toMatchObject({ code: "invalid_argument" });
    reader.releaseLock();
    expect(await readUtf8(res, 2)).toBe("ok");
    await expect(readUtf8(res, 2)).rejects.toMatchObject({ code: "invalid_argument" });
  });
});
