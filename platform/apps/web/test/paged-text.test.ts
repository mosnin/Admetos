import { describe, it, expect } from "vitest";
import { sectionRange, pageSize, readSection } from "../src/pages/files/text-section";
import { positionQuery, sourcePosition } from "../src/pages/files/citation";
import { httpClient } from "../src/client/http";
const bytes = (s: string) => new TextEncoder().encode(s);
const read = (data: Uint8Array, index: number, mark?: { offset: number; length: number }) => {
  const range = sectionRange(data.byteLength, index, mark);
  return readSection(data.slice(range.offset, range.offset + range.length).buffer, range, index, mark);
};
describe("versioned text sections", () => {
  it("partitions UTF-8 and CRLF once regardless of cuts, including a short final section", () => {
    for (const middle of ["\r\n", "雨", "🌊", "é", "a️", "Go", "🦊\r\n"]) {
      for (let shift = 1; shift <= bytes(middle).length; shift++) {
        const s = "A".repeat(pageSize - shift) + middle + "More text\n" + "Ω".repeat(pageSize / 2) + "z",
          data = bytes(s);
        const parts = Array.from({ length: Math.ceil(data.length / pageSize) }, (_, i) => read(data, i));
        expect(parts.map((v) => v.before).join("") === s).toBe(true);
        for (const [i, row] of parts.entries()) {
          expect(row.before.endsWith("\r")).toBe(false);
          expect(row.from).toBe(parts[i - 1]?.to ?? 0);
        }
      }
    }
    expect(read(bytes("\uFEFFAlpha"), 0).before).toBe("Alpha");
    expect(() => sectionRange(0, 0)).toThrow();
    expect(() => sectionRange(5, -1)).toThrow();
    expect(() => sectionRange(5, 1)).toThrow();
  });
  it("includes the whole cited passage and ignores positions which split a character", () => {
    const mark = { offset: pageSize - 2, length: bytes("四 🌁 nearby").length };
    const data = bytes("a".repeat(mark.offset) + "四 🌁 nearby" + "后".repeat(12));
    expect(read(data, 0, mark).hit).toBe("四 🌁 nearby");
    expect(read(data, 0, { ...mark, offset: mark.offset + 1 }).hit).toBe("");
    expect(read(data, 1, mark).hit).toBe("");
    expect(() => read(Uint8Array.from([0x41, 0xfe, 0xff]), 0)).toThrow();
  });
  it("treats offsets as bounded hints to one immutable version", () => {
    const mark = { line: 1, bytes: { offset: 0, length: 192 } };
    const query = new URLSearchParams("version=v" + positionQuery(mark));
    expect(sourcePosition(query, "v")).toEqual(mark);
    expect(sourcePosition(query, "newer")).toBeUndefined();
    for (const bad of ["atByte=2", "area=1.1.10.10", "track=1", "worksheet=20", "slide=1", "byteCount=2", "time=0"])
      expect(sourcePosition(new URLSearchParams(query + "&" + bad), "v")).toBeUndefined();
    for (const bad of ["-2", "1e6", "5368709120", "00001", ""]) {
      query.set("atByte", bad);
      expect(sourcePosition(query, "v")).toBeUndefined();
    }
    for (const bad of ["2049", "0", "10.0"]) {
      query.set("atByte", "0");
      query.set("byteCount", bad);
      expect(sourcePosition(query, "v")).toBeUndefined();
    }
  });
  it("requires 206, the exact range and total, the expected length, and a pinned version", async () => {
    let range = "bytes 100-104/205",
      body = "alpha",
      status = 206,
      reads = 0;
    const client = httpClient((async (_url, opts: RequestInit) => {
      reads++;
      expect(new Headers(opts.headers).get("Range")).toBe("bytes=100-104");
      return new Response(body, { status, headers: { "content-range": range } });
    }) as typeof fetch);
    const next = (version?: string) => client.driveRead("fil_one", { version, limit: 7, range: { offset: 100, length: 5, total: 205 } });
    await expect(next()).rejects.toMatchObject({ code: "invalid" });
    expect(reads).toBe(0);
    expect(new TextDecoder().decode(await next("ver_pinned"))).toBe("alpha");
    status = 200;
    await expect(next("v")).rejects.toMatchObject({ code: "invalid" });
    status = 206;
    range = "bytes 100-104/300";
    await expect(next("v")).rejects.toMatchObject({ code: "invalid" });
    range = "bytes 100-104/205";
    body = "alp";
    await expect(next("v")).rejects.toMatchObject({ code: "invalid" });
    body = "oversize";
    await expect(next("v")).rejects.toMatchObject({ code: "too_large" });
  });
});
