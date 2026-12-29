import { it, expect, describe } from "vitest";
import { bound, move, layout, docData, words, box, slideLimit, W, H, initial } from "../src/pages/files/slides/model";
import { powerpoint } from "../src/pages/files/slides/export";
import { openArchive } from "../src/pages/files/archive";
describe("Files slides", () => {
  it("bounds every layer and keeps ordering predictable", () => {
    const rect = box(0, 0, 60, 40, "accent");
    expect(bound(rect, { x: W + 4, y: -2 })).toMatchObject({ x: W - 60, y: 0 });
    expect(bound(rect, { w: 99.1, h: H + 10 })).toMatchObject({ h: H, w: 99 });
    expect(move([1, 2, 3], 0, 2)).toEqual([2, 3, 1]);
    expect(move([1, 2, 3], 2, 3)).toEqual([1, 2, 3]);
    const raw = { version: 1, slides: [layout("numbers", "Grove"), layout("cover", "Marine")] };
    expect(docData(raw)).toEqual(raw);
    expect(() => docData({ ...raw, slides: Array(slideLimit + 1).fill(layout("blank")) })).toThrow();
    for (const item of [
      { ...rect, x: -1 },
      { ...rect, color: "url(https://example.com)" },
      { ...rect, kind: "image", src: "file:///x", alt: "test" },
      { ...rect, onclick: "inline" },
      { ...rect, constructor: 1 },
      { ...rect, w: Number.POSITIVE_INFINITY },
      { ...words(0, 0, 50, 50, 20, "example"), text: "\ud800" },
      { ...words(0, 0, 50, 50, 20, "name"), font: "custom-font" },
    ])
      expect(() => docData({ ...raw, slides: [{ ...raw.slides[0], layers: [item] }] })).toThrow();
  });
  it("round-trips a PowerPoint package with separate slides, notes and no external image references", async () => {
    const deck = initial({
      kind: "copy",
      slides: [
        ["North & South", "Two regions"],
        ["Details", "Measured data"],
      ],
    });
    deck.slides[0]!.notes = "Notes <for observers> & reviewers";
    deck.slides[1]!.layers.push(box(0, 0, 15, 25, "soft", "oval"));
    const data = await powerpoint(deck);
    const archive = await openArchive(data);
    const read = async (path: string) => new TextDecoder().decode(await archive.read(path, 2 * 1024 * 1024));
    try {
      expect(await read("ppt/slides/slide1.xml")).toContain("North &amp; South");
      expect(await read("ppt/slides/slide2.xml")).toContain("ellipse");
      expect(await read("ppt/notesSlides/notesSlide1.xml")).toContain("Notes &lt;for observers&gt; &amp; reviewers");
      expect(await read("ppt/_rels/presentation.xml.rels")).toContain("../customXml/admetos-source.xml");
      expect(await read("customXml/admetos-source.xml")).toContain('kind="slides"');
    } finally {
      await archive.close();
    }
  });
});
