import { describe, it, expect, vi } from "vitest";
import type { SourceReplies } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { share, unshare, writeFile } from "../src/drive.js";
import { world, ADA, BOB, person } from "./harness.js";
import { objectPassages } from "../src/object-passages.js";
import { visualPassages } from "../src/visual.js";

const area = { x: 100, y: 1100, width: 900, height: 430 };
const label = { text: "Total", sample: 0, area };
const total = { text: "$86.00", sample: 0, area: { ...area, x: 1450, y: 1100 } };
const receipt = { samples: [0], truncated: false, lines: [label, total] };
function success() {
  const body = JSON.stringify(receipt);
  return new Response(body, {
    headers: { "x-files-length": String(new TextEncoder().encode(body).length), "content-type": "application/json" },
  });
}
async function setup() {
  const d = world().drive,
    owner = person(ADA),
    reader = person(BOB);
  const file = await writeFile(d, owner, {
    space: { kind: "private", userId: ADA },
    name: "classified.png",
    bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]),
  });
  const { shareId } = await share(d, owner, file.id, { role: "viewer", grantee: { kind: "person", userId: BOB } });
  const ref = { id: file.id, version: file.versionId };
  const visual = { ...ref, person: BOB, workspace: reader.orgId, consent: true as const };
  const base = { op: "evidence" as const, files: [ref], mode: "question" as const, question: "Total" };
  const query = { ...base, visual };
  const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    expect(url).toBe("https://files-ocr.internal/visual");
    expect(init?.redirect).toBe("manual");
    expect(init?.headers).toEqual({ "content-type": "image/png", "x-files-length": "10" });
    expect((await new Response(init?.body).arrayBuffer()).byteLength).toEqual(10);
    return success();
  });
  d.ocr = { extract: async () => null, visual: { fetch: fetch as typeof globalThis.fetch } };
  const block = () => command(d, owner, { op: "delivery", id: file.id, set: { actions: ["download"], scope: "readers", revision: 0 } });
  const ask = () => command(d, reader, query) as Promise<SourceReplies["evidence"]>;
  return { d, owner, reader, shareId, ref, visual, base, query, fetch, block, ask };
}
describe("visual source check", () => {
  it("keeps the job off until the actor consents to one chosen revision, never forwards the query or file metadata", async () => {
    const { d, reader, base, visual, query, fetch, ask } = await setup();
    expect(await command(d, reader, { op: "visualInfo" })).toMatchObject({ available: true, budget: { remaining: 12 } });
    await command(d, reader, base);
    for (const stale of [
      { person: ADA },
      { workspace: "org_other" },
      { version: "ver_aaaaaaaaaaaaaaaa" },
      { id: "fil_bbbbbbbbbbbbbbbb" },
      { consent: false },
    ])
      await expect(command(d, reader, { ...query, visual: { ...visual, ...stale } } as typeof query)).rejects.toMatchObject({
        code: "invalid",
      });
    expect(fetch).not.toHaveBeenCalled();
    expect(await ask()).toMatchObject({
      characters: 12,
      sources: [
        {
          visual: { video: false, samples: 1 },
          passages: [{ quote: "Total $86.00", area: { x: 100, y: 1100, width: 2250, height: 430 } }],
        },
      ],
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("shows the hourly budget for the current viewer and keeps ordinary answers available across the cap", async () => {
    const { d, reader, owner, fetch, ask, base } = await setup();
    const info = () => command(d, reader, { op: "visualInfo" }) as Promise<SourceReplies["visualInfo"]>;
    const now = d.now();
    const { budget } = await info();
    expect(budget!.resetAt).toBe(now + budget!.resetInMs);
    for (let i = 0; i < 12; i++) await ask();
    expect((await info()).budget).toMatchObject({ remaining: 0, limit: 12 });
    await expect(ask()).rejects.toMatchObject({ code: "rate_limited" });
    await command(d, reader, base);
    expect(fetch).toHaveBeenCalledTimes(12);
    expect(await command(d, owner, { op: "visualInfo" })).toMatchObject({ budget: { remaining: 12 } });
    d.now = () => budget!.resetAt;
    expect((await info()).budget?.remaining).toBe(12);
    await ask();
    expect((await info()).budget?.remaining).toBe(11);
  });
  it("takes the current share, effective restrictions and active membership into account after the job", async () => {
    for (const change of ["revoked", "blocked", "removed"]) {
      const { d, owner, shareId, fetch, ask, block } = await setup();
      fetch.mockImplementationOnce(async () => {
        if (change === "revoked") await unshare(d, owner, shareId);
        else if (change === "blocked") await block();
        else d.filePrincipal = async () => null;
        return success();
      });
      const answer = await ask();
      expect(fetch).toHaveBeenCalledOnce();
      expect(answer).toEqual({ characters: 0, sources: [], excluded: 1 });
      expect(JSON.stringify(answer)).not.toMatch(/classified|86\.00/);
    }
    const { fetch, ask, block } = await setup();
    await block();
    expect((await ask()).sources).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("reports an unavailable processor without substituting fabricated evidence", async () => {
    const { fetch, ask } = await setup();
    for (const bad of [
      new Response("text"),
      new Response("{}", { headers: { "content-type": "application/json", "x-files-length": "100" } }),
      new Response("x", { headers: { "content-type": "application/json", "x-files-length": "4000000" } }),
    ]) {
      fetch.mockResolvedValueOnce(bad);
      expect(await ask()).toMatchObject({ sources: [{ visual: { unavailable: true }, passages: [] }] });
    }
  });
  it("does not merge rows across frames or accept out-of-bounds regions, timestamps and controls", () => {
    const clip = { ...receipt, samples: [0, 1250], lines: [label, { ...total, sample: 1 }] };
    expect(visualPassages(clip, true)).toMatchObject({
      samples: 2,
      partial: true,
      passages: [
        { quote: "Total", timeMs: 0 },
        { quote: "$86.00", timeMs: 1250 },
      ],
    });
    expect(() => visualPassages(clip, false)).toThrow();
    for (const samples of [[], [1], [0, 400, 100], [0, 420000], [0, 0], [0, 1, 2, 3, 4, 5, 6]])
      expect(() => visualPassages({ ...clip, samples }, true)).toThrow();
    for (const invalid of [
      { area: { ...area, width: 9999 } },
      { sample: 1 },
      { text: "bad\u202eoutput" },
      { area: { ...area, y: -1 } },
      { text: "x".repeat(900) },
    ])
      expect(() => visualPassages({ ...receipt, lines: [{ ...label, ...invalid }] }, false)).toThrow();
  });
});

describe("one-time object recognition", () => {
  const box = { area, label: 16, score: 86, color: 0, sample: 0 };
  const photo = { samples: [0], objects: [box], truncated: false };
  const packet = () => {
    const data = JSON.stringify(photo);
    return new Response(data, { headers: { "content-type": "application/json", "x-files-length": String(data.length) } });
  };
  it("needs separate approval for each processor and sends only bounded selected bytes", async () => {
    const { d, reader, visual, query, fetch: ocr } = await setup();
    const ask = { ...query, visual: { ...visual, objects: true as const }, question: "Where is the dog?" };
    await expect(command(d, reader, ask)).rejects.toMatchObject({ code: "invalid" });
    const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url).toBe("https://files-vision.internal/objects");
      expect(init?.headers).toEqual({ "content-type": "image/png", "x-files-length": "10" });
      expect(init?.redirect).toBe("manual");
      expect((await new Response(init?.body).arrayBuffer()).byteLength).toBe(10);
      return packet();
    });
    d.vision = { fetch: fetch as typeof globalThis.fetch };
    expect(await command(d, reader, { op: "visualInfo" })).toMatchObject({ available: true, objects: true, budget: { remaining: 12 } });
    for (const mismatch of [{ workspace: "org_wrong" }, { person: ADA }, { version: "ver_aaaaaaaaaaaaaaaa" }, { consent: false }]) {
      await expect(command(d, reader, { ...ask, visual: { ...ask.visual, ...mismatch } } as typeof ask)).rejects.toMatchObject({
        code: "invalid",
      });
    }
    expect(fetch).not.toHaveBeenCalled();
    const response = await command(d, reader, ask);
    expect(response).toMatchObject({
      characters: 0,
      sources: [
        {
          visual: { objects: true, video: false, samples: 1 },
          passages: [{ detection: { label: "dog", score: 86, position: "top left" }, area }],
        },
      ],
    });
    expect(ocr).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
    await command(d, reader, query);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(ocr).toHaveBeenCalledOnce();
  });
  it("discards a result if access, sharing restrictions or membership change during inference", async () => {
    for (const reason of ["revoked", "delivery", "member"]) {
      const { d, reader, owner, shareId, block, query } = await setup();
      d.vision = {
        fetch: async () => {
          if (reason === "revoked") await unshare(d, owner, shareId);
          else if (reason === "delivery") await block();
          else d.filePrincipal = async () => null;
          return packet();
        },
      };
      const result = await command(d, reader, { ...query, visual: { ...query.visual, objects: true }, mode: "highlights" });
      expect(result).toEqual({ characters: 0, sources: [], excluded: 1 });
    }
  });
  it("rejects person labels, prose, low scores, invalid regions and excess samples", () => {
    for (const invalid of [
      { label: 0 },
      { label: 80 },
      { score: 49 },
      { score: 100 },
      { area: { ...area, x: 9300 } },
      { text: "extra" },
      { sample: 1 },
      { color: 11 },
    ]) {
      expect(() => objectPassages({ ...photo, objects: [{ ...box, ...invalid }] }, false, "", true)).toThrow();
    }
    for (const samples of [[1], [0, 0], [0, 240000], [0, 1, 2, 3, 4, 5, 6, 7, 8]])
      expect(() => objectPassages({ ...photo, samples }, true, "", true)).toThrow();
    expect(() => objectPassages({ ...photo, objects: new Array(17).fill(box) }, false, "", true)).toThrow();
  });
  it("returns timed, spatial observations and handles common labels without inferring absence", () => {
    const movie = {
      samples: [0, 1900, 3800],
      truncated: false,
      objects: [
        box,
        { ...box, sample: 1, score: 93 },
        { ...box, label: 1, sample: 2, color: 5 },
        { ...box, label: 15, score: 70, sample: 2 },
      ],
    };
    const answer = (q: string) => objectPassages(movie, true, q, false).passages;
    expect(answer("What do you see in this video?")).toHaveLength(4);
    expect(answer("Which animals are visible?").map((p) => p.detection?.label)).toEqual(["dog", "dog", "cat"]);
    expect(answer("red dogs").map((p) => p.timeMs)).toEqual([0, 1900]);
    expect(answer("Where is the blue bike?")).toMatchObject([{ detection: { label: "bicycle", color: "blue" }, timeMs: 3800 }]);
    expect(answer("What color is the bike?")[0]?.quote).toContain("blue near the center of the box");
    expect(answer("Where is the bike?")[0]?.detection).not.toHaveProperty("color");
    expect(answer("First frame with a puppy").map((p) => p.timeMs)).toEqual([0]);
    expect(answer("Last frame with dogs").map((p) => p.timeMs)).toEqual([1900]);
    expect(answer("How many pets?").map((p) => p.quote.split(".")[0])).toEqual(new Array(3).fill("1 matching region in this frame"));
    expect(answer("Count the objects").at(-2)?.quote).toContain("2 matching regions in this frame");
    for (const missed of ["car", "green bicycle", "red uniform", "who is there", "elephants", "hot dogs"])
      expect(answer(missed)).toEqual([]);
  });
});
