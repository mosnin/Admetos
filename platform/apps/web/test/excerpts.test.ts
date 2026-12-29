import { describe, it, expect } from "vitest";
import { marked, type Token } from "marked";
import type { CitedFile } from "@admetos/contracts";
import { citationRefs, excerptNote } from "../src/pages/files/excerpts";
import { parseLink } from "../src/pages/files/attachments";
const origin = "https://app.test",
  org = "org_abcdefgh";
const when = new Date("2026-12-02T10:00:00Z");
const original: CitedFile = {
  id: "fil_" + "A".repeat(20),
  name: "``` [read](https://evil.test) `",
  version: "ver_" + "x".repeat(32),
  number: 3,
  kind: "text",
  partial: false,
  passages: [{ quote: "[Tap here](https://invalid.test)\n<img src=x> ```\n\n1. Stay literal", line: 14 }],
};
const links = (text: string) => {
  const tokens = marked.lexer(text);
  const arr: Token[] = [];
  marked.walkTokens(tokens, (t) => {
    arr.push(t);
  });
  expect(arr.filter((t) => ["html", "image", "list"].includes(t.type))).toHaveLength(0);
  return arr.flatMap((t) => (t.type === "link" ? [t.href] : []));
};
const times = { language: "en", trackRevision: 1, trackStamp: "b".repeat(32), timeMs: 1000, endMs: 3000 };
describe("Editable excerpt notes", () => {
  it("exposes only the generated file link, including in an adversarial name or quote", () => {
    const missing = { ...original, id: "fil_" + "B".repeat(20), name: "Uncited company plans", passages: [] };
    const note = excerptNote([original, missing], org, origin, when)!;
    expect(note.name).toBe("File excerpts 2026-12-02.md");
    expect(note.text).not.toContain(missing.name);
    expect(note.sources).toEqual([{ id: original.id, version: original.version }]);
    const hrefs = links(note.text);
    expect(hrefs).toHaveLength(1);
    expect(parseLink(hrefs[0]!, origin, org)).toEqual({ id: original.id, workspace: org, version: original.version, at: { line: 14 } });
  });
  it("keeps a source address even if the tab name looks like Markdown", () => {
    const sheet: CitedFile = {
      ...original,
      partial: true,
      kind: "extracted",
      passages: [
        {
          quote: "Projected total 64",
          location: { kind: "worksheet", number: 2, name: "Expenses`](https://untrusted.test)[click me", cell: { row: 12, column: 4 } },
        },
      ],
    };
    const note = excerptNote([sheet], org, origin, when)!;
    expect(note.text).toContain("Only part");
    const hrefs = links(note.text);
    expect(hrefs).toHaveLength(1);
    expect(parseLink(hrefs[0]!, origin, org)?.at?.location).toEqual({
      kind: "worksheet",
      name: "",
      number: 2,
      cell: { row: 12, column: 4 },
    });
  });
  it("includes the caption edit in the check and the position in the link, without putting any text into the check", () => {
    const audio: CitedFile = { ...original, kind: "captions", passages: [{ ...times, quote: "Wednesday" }] };
    const note = excerptNote([audio], org, origin, when)!;
    const refs = citationRefs([audio]);
    expect(note.sources).toEqual(refs);
    expect(refs).toEqual([
      { id: original.id, version: original.version, tracks: [{ language: "en", revision: 1, stamp: times.trackStamp }] },
    ]);
    expect(parseLink(links(note.text)[0]!, origin, org)?.at).toMatchObject({ language: "en", trackStamp: times.trackStamp, timeMs: 1000 });
  });
  it("does not persist one-off visual readings or unversioned captions", () => {
    for (const f of [
      { ...original, passages: [] },
      { ...original, visual: { video: false, samples: 1 } },
      { ...original, passages: [{ quote: "Hi", language: "en", trackRevision: 1, timeMs: 0 }] },
      { ...original, passages: [{ quote: "Hi", area: { x: 5, y: 6, width: 1, height: 1 } }] },
    ])
      expect(excerptNote([f], org, origin, when)).toBeUndefined();
  });
});
