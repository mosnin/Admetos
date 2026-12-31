import { describe, it, expect } from "vitest";
import type { SourceReplies } from "@admetos/contracts";
import { ADA, BOB, person, text, world } from "./harness.js";
import { memoryBlobStore } from "../src/blob.js";
import { readPlain, textBudget } from "../src/source-text.js";
import { command } from "../src/commands.js";
import { writeFile, share, unshare } from "../src/drive.js";

const MiB = 1024 ** 2;
const ask = async (data: Uint8Array, question: string, length = data.length, highlights = false) => {
  const store = memoryBlobStore();
  await store.put("text", data, "text/plain");
  return readPlain(store, { object_key: "text", bytes: data.length }, length, question, highlights);
};
describe("Citations in long text", () => {
  it("preserves original whitespace and UTF-8 offsets when a question spans two sentences", async () => {
    const before = "à".repeat(32756) + "\r\nCafé 🌲. ";
    const quote = "The ferry arrives at 7. \tBring a map to the pier.";
    const bytes = text(before + quote + " See you there.\r\n");
    const answer = await ask(bytes, "What should I bring on the ferry?");
    expect(answer?.passages).toEqual([{ line: 2, quote, bytes: { offset: text(before).length, length: text(quote).length } }]);
    const distant = text("Ferry. " + " ".repeat(420) + "Bring a map.");
    expect((await ask(distant, "bring ferry"))?.passages).toEqual([]);
  });
  it("balances small and large sources within a shared allowance", () => {
    const input = [1, 18, 6, 5].map((n, i) => ({ id: String(i), bytes: n * MiB }));
    const byId = textBudget(input);
    expect([...byId.values()].reduce((n, m) => n + m, 0)).toBe(16 * MiB);
    expect(byId.get("0")).toBe(MiB);
    expect(byId.get("1")).toBe(5 * MiB);
    expect(textBudget([input[1]!]).get("1")).toBe(8 * MiB);
  });
  it("keeps byte offsets, line numbers and UTF-8 next to a CRLF split and a BOM", async () => {
    const line = "A later café opens in Český Krumlov 🌧️.";
    for (const n of [4, 7, 16, 31, 63]) {
      const before = "\uFEFF" + "à".repeat(32760 - n) + "\r\nThird\rHere.\n Small. ";
      const bytes = text(before + line + " Next line.\n" + "x\n".repeat(50101));
      const result = await ask(bytes, "where is the later cafe?");
      expect(result).toMatchObject({
        kind: "text",
        partial: false,
        passages: [{ line: 4, quote: line, bytes: { offset: text(before).length, length: text(line).length } }],
      });
      expect(result?.characters).toBe(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes).length);
    }
  });
  it("finds terms in a very long record and excludes bytes past the limit without splitting UTF-8", async () => {
    const before = " ".repeat(64 * 1024 - 10);
    const quote = "Midnight observatory at the waterfall.";
    const end = "Ω".repeat(128 * 1024);
    const all = text(before + quote + end + " Forest walks");
    const result = await ask(all, "midnight observatory", all.length - 14);
    const p = result?.passages[0]!;
    expect(p).toMatchObject({ line: 1, bytes: { offset: before.length } });
    expect(p.quote).toContain("observatory");
    expect(new TextDecoder().decode(all.slice(p.bytes!.offset, p.bytes!.offset + p.bytes!.length))).toEqual(p.quote);
    expect(result?.partial).toBe(true);
    const miss = await ask(all, "Forest", all.length - 14);
    expect(miss?.passages).toEqual([]);
    expect(await ask(Uint8Array.of(0xff, 0, 10), "forest")).toMatchObject({ kind: "unreadable", passages: [] });
  });
  it("finds an eighth MiB passage and respects the per-file cap", async () => {
    const prefix = "More detail on the other garden.\n".repeat(Math.floor((7.9 * MiB) / 33));
    const last = "The blue orchid blooms in January.";
    const data = text(prefix + last + "\n" + "x".repeat(2 * MiB) + "\nBeyond the boundary.");
    const answer = await ask(data, "when does the blue orchid bloom?", 8 * MiB);
    expect(answer?.passages[0]).toMatchObject({ quote: last, bytes: { offset: prefix.length, length: last.length } });
    expect(answer?.coverage).toEqual({ read: 8 * MiB, total: data.length });
    expect(answer?.partial).toBe(true);
    expect((await ask(data, "boundary", 8 * MiB))?.passages).toHaveLength(0);
    expect((await ask(data, "", 8 * MiB, true))?.passages.length).toBeGreaterThan(0);
  });
  it("does not quote long files after a grant is lost during the read", async () => {
    const { drive: d } = world(),
      owner = person(ADA),
      viewer = person(BOB);
    const before = "A routine log line.\n".repeat(12814);
    const file = await writeFile(d, owner, {
      name: "Forecast.txt",
      space: { kind: "private", userId: ADA },
      bytes: text(before + "Delivery to Zürich on Friday."),
    });
    const grant = await share(d, owner, file.id, { role: "viewer", grantee: { kind: "person", userId: BOB } });
    const query = {
      op: "evidence" as const,
      mode: "question" as const,
      question: "delivery zurich",
      files: [{ id: file.id, version: file.versionId }],
    };
    const read = () => command(d, viewer, query) as Promise<SourceReplies["evidence"]>;
    const source = (await read()).sources[0];
    expect(source?.passages[0]).toMatchObject({ line: 12815, bytes: { offset: before.length } });
    const original = d.blobs.get.bind(d.blobs);
    let changed = false;
    d.blobs.get = async (...input) => {
      const copy = await original(...input);
      if (!changed) {
        changed = true;
        await unshare(d, owner, grant.shareId);
      }
      return copy;
    };
    expect(await read()).toEqual({ characters: 0, excluded: 1, sources: [] });
    expect(changed).toBe(true);
  });
});
