import { describe, expect, it } from "vitest";
import {
  paper,
  checkDocument,
  parseWriter,
  writerData,
  template,
  table,
  paragraph,
  validPicture,
  cleanHref,
} from "../src/pages/files/writer/model";
import { wordFile } from "../src/pages/files/writer/word";
import { linkPath } from "../src/pages/files/attachments";
import { ZipReader, Uint8ArrayReader, TextWriter } from "@zip.js/zip.js/index-native.js";

const src = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAgMBAgH3L9QAAAAASUVORK5CYII=";
describe("Rich documents", () => {
  it("validates the exact link and image forms rendered in the page", () => {
    const p = linkPath({ id: "fil_abcdefghij12345678", workspace: "org_Studio" });
    expect(cleanHref(p)).toBe(p);
    expect(cleanHref("https://reports.example/path")).toBe("https://reports.example/path");
    for (const l of [
      "/files?token=example",
      "javascript:alert(1)",
      "data:text/html,example",
      "https://name:pw@example.org/",
      p + "&token=xyz",
      ["https://example.test/"],
    ])
      expect(cleanHref(l)).toBeUndefined();
    expect(validPicture(src)).toBe(true);
    for (const url of ["https://example.test/p.png", "data:image/svg+xml,<svg/>", src + " invalid", {}]) {
      expect(() =>
        parseWriter({ version: 1, body: { type: "doc", content: [{ type: "figure", attrs: { src: url, alt: "Test" } }] } }),
      ).toThrow();
    }
    for (const mark of [
      { type: "link", attrs: { href: ["javascript:bad"] } },
      { type: "color", attrs: { ink: "red;background:url(remote)" } },
    ]) {
      expect(() =>
        parseWriter({
          version: 1,
          body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "hello", marks: [mark] }] }] },
        }),
      ).toThrow();
    }
  });
  it("accepts bounded template and table data and rejects unsupported packages", () => {
    for (const kind of ["blank", "brief", "report", "minutes"] as const) {
      const doc = template(kind);
      expect(parseWriter(writerData(doc)).eq(doc)).toBe(true);
    }
    expect(() => checkDocument(paper.node("doc", null, [table(5, 17)]))).toThrow();
    expect(() => parseWriter({ version: 1, body: { type: "doc", content: [{ type: "constructor" }] } })).toThrow();
    expect(() => parseWriter({ version: 2, body: template("blank").toJSON() })).toThrow();
  });
  it("writes escaped OpenXML and embeds a safe image with alternative text", async () => {
    const doc = paper.node("doc", null, [
      paragraph("Weather & sea <2026>", 1),
      paper.node("paragraph", null, [paper.text("See notes", [paper.mark("link", { href: "https://example.org/?value=1&view=2" })])]),
      table(2, 2),
      paper.node("figure", { alt: "Cloud & sky", src }),
    ]);
    const out = await wordFile(doc, "https://admetos.org");
    const zip = new ZipReader(new Uint8ArrayReader(new Uint8Array(out)), { useWebWorkers: false });
    const entries = await zip.getEntries();
    const text = (name: string) => {
      const entry = entries.find((e) => e.filename === name);
      if (!entry || entry.directory) throw Error(name);
      return entry.getData(new TextWriter());
    };
    try {
      expect(await text("word/document.xml")).toContain("Weather &amp; sea &lt;2026&gt;");
      expect(await text("word/document.xml")).toContain('descr="Cloud &amp; sky"');
      expect(await text("word/_rels/document.xml.rels")).toContain("https://example.org/?value=1&amp;view=2");
      expect(await text("customXml/admetos-source.xml")).toContain('kind="writer"');
      expect(entries.map((e) => e.filename)).toContain("word/media/image1.png");
    } finally {
      await zip.close();
    }
  });
});
