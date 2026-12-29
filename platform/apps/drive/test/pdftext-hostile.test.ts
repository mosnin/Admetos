import { describe, expect, it } from "vitest";
import { MAX_RETAINED, MAX_STREAM_BYTES, MAX_WINDOW, MAX_WORK, type PdfStats, pdfText } from "../src/pdftext.js";

/**
 * Hostile PDFs, each built to make some part of the reader hold or do too much. Whatever the shape, what the
 * reader keeps (its own count) stays under the document budget plus the two windows that can be open at once
 * (a page's operator and a font's CMap entry), and the work it does stays under its budget plus the one charge
 * that crosses it. The heap is measured too, on the shape that once took it to 275 MB.
 */

const enc = new TextEncoder();
const bytesOf = (s: string) => enc.encode(s);

async function deflate(s: string): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([bytesOf(s)]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
}

type Obj = string | { dict: string; data: Uint8Array; raw?: boolean } | null;

/** A PDF of numbered objects (from 1; null skips a number), streams Flate-compressed unless raw, and any text after. */
function pdf(objects: Obj[], tail = "trailer\n<< /Root 1 0 R >>\n"): Uint8Array {
  const parts: Uint8Array[] = [bytesOf("%PDF-1.5\n")];
  objects.forEach((o, i) => {
    if (o === null) return;
    if (typeof o === "string") return void parts.push(bytesOf(`${i + 1} 0 obj\n${o}\nendobj\n`));
    parts.push(bytesOf(`${i + 1} 0 obj\n<< ${o.dict} /Length ${o.data.length}${o.raw ? "" : " /Filter /FlateDecode"} >>\nstream\n`), o.data, bytesOf("\nendstream\nendobj\n"));
  });
  parts.push(bytesOf(`${tail}%%EOF\n`));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) (out.set(p, at), (at += p.length));
  return out;
}

const catalog = "<< /Type /Catalog /Pages 2 0 R >>";
const onePage = (resources: string, contents = "5 0 R") => [catalog, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", `<< /Type /Page /Parent 2 0 R /Resources ${resources} /Contents ${contents} >>`];
const helvetica = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
const fonts = (n: number) => `<< /Font << ${Array.from({ length: n }, (_, i) => `/F${i} ${6 + i} 0 R`).join(" ")} >> >>`;

function objStm(objects: [number, string][]): { dict: string; dataText: string } {
  let header = "";
  let body = "";
  for (const [num, text] of objects) {
    header += `${num} ${body.length} `;
    body += `${text}\n`;
  }
  return { dict: `/Type /ObjStm /N ${objects.length} /First ${header.length}`, dataText: header + body };
}

function tree(depth: number): string {
  return depth === 0 ? "(a)" : `<< /L ${tree(depth - 1)} /R ${tree(depth - 1)} >>`;
}

const shapes: Record<string, () => Promise<Uint8Array>> = {
  // Codex's shape: one operand of 32 arrays of 32,000 one-character strings.
  async "wide nested arrays of strings in page content"() {
    return pdf([...onePage(`<< /Font << /F1 4 0 R >> >>`), helvetica, { dict: "", data: await deflate(`BT /F1 12 Tf [${`[${"(a)".repeat(32_000)}] `.repeat(32)}] TJ ET`) }]);
  },
  async "wide nested arrays of strings in an object"() {
    const s = objStm([[4, `<< /Type /Font /Subtype /Type1 /Widths [${`[${"(a)".repeat(2_000)}] `.repeat(2_000)}] >>`]]);
    return pdf([...onePage(`<< /Font << /F1 4 0 R >> >>`), null, { dict: "", data: await deflate("BT /F1 12 Tf (hello) Tj ET") }, { dict: s.dict, data: await deflate(s.dataText) }]);
  },
  async "deep and wide nested dictionaries"() {
    const s = objStm([[4, `<< /Type /Font /Subtype /Type1 /X ${tree(17)} >>`]]);
    return pdf([...onePage(`<< /Font << /F1 4 0 R >> >>`), null, { dict: "", data: await deflate("BT /F1 12 Tf (hello) Tj ET") }, { dict: s.dict, data: await deflate(s.dataText) }]);
  },
  async "many small objects"() {
    const n = 250_000;
    const kids = Array.from({ length: n }, (_, i) => `${i + 10} 0 R`).join(" ");
    let small = "";
    for (let i = 0; i < n; i++) small += `${i + 10} 0 obj\n(a)\nendobj\n`;
    return pdf([catalog, `<< /Type /Pages /Kids [${kids}] >>`], `${small}trailer\n<< /Root 1 0 R >>\n`);
  },
  async "many object streams"() {
    const streams: Obj[] = [catalog, "<< /Type /Pages /Kids [999999 0 R] >>"];
    for (let k = 0; k < 1_000; k++) {
      const s = objStm(Array.from({ length: 500 }, (_, i) => [1_000_000 + k * 500 + i, `[(a) (b) (c) << /K (d) >>]`] as [number, string]));
      streams.push({ dict: s.dict, data: await deflate(s.dataText) });
    }
    return pdf(streams);
  },
  async "many fonts and CMaps"() {
    const n = 300;
    const cmap = await deflate("begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfrange <0000> <FFFF> <0041> endbfrange endcmap");
    const objects: Obj[] = [...onePage(fonts(n), `${6 + 2 * n} 0 R`), null, null];
    for (let i = 0; i < n; i++) objects.push(`<< /Type /Font /Subtype /Type0 /ToUnicode ${6 + n + i} 0 R >>`);
    for (let i = 0; i < n; i++) objects.push({ dict: "", data: cmap });
    objects.push({ dict: "", data: await deflate(Array.from({ length: n }, (_, i) => `BT /F${i} 10 Tf <0001> Tj ET`).join("\n")) });
    return pdf(objects);
  },
  async "many pages sharing one stream"() {
    const n = 500;
    const kids = Array.from({ length: n }, (_, i) => `${10 + i} 0 R`).join(" ");
    const objects: Obj[] = [catalog, `<< /Type /Pages /Kids [${kids}] >>`, null, helvetica, { dict: "", data: await deflate(`BT /F1 12 Tf ${"(a) Tj ".repeat(100_000)} ET`) }, null, null, null, null];
    for (let i = 0; i < n; i++) objects.push(`<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>`);
    return pdf(objects);
  },
  async "long xref tables and trailer chains"() {
    const xref = `xref\n0 200000\n${"0000000000 00000 n \n".repeat(200_000)}`;
    const trailers = "trailer\n<< /Size 9 /Prev 9 /Root 1 0 R /Info << /A [(x) (y)] >> >>\n".repeat(20_000);
    return pdf([...onePage(`<< /Font << /F1 4 0 R >> >>`), helvetica, { dict: "", data: await deflate("BT /F1 12 Tf (hello) Tj ET") }], `${xref}${trailers}`);
  },
  async "a /Root repeated over and over"() {
    return pdf([...onePage(`<< /Font << /F1 4 0 R >> >>`), helvetica, { dict: "", data: await deflate("BT /F1 12 Tf (hello) Tj ET") }], `${"trailer << /Root 1 0 R >>\n/Root 1 0 R ".repeat(200_000)}`);
  },
};

describe("the PDF reader against hostile shapes", () => {
  for (const [name, build] of Object.entries(shapes)) {
    it(name, async () => {
      const doc = await build();
      const st: PdfStats = { inflated: 0, longestToken: 0, steps: 0, retained: 0, peakRetained: 0 };
      const started = Date.now();
      const text = await pdfText(doc, 262_144, st);
      expect(Date.now() - started).toBeLessThan(10_000);
      if (text !== null) expect(text.length).toBeLessThanOrEqual(262_144);
      expect(st.peakRetained).toBeGreaterThan(0);
      expect(st.peakRetained).toBeLessThanOrEqual(MAX_RETAINED + 2 * MAX_WINDOW);
      expect(st.steps).toBeLessThanOrEqual(MAX_WORK + doc.length + MAX_STREAM_BYTES);
    }, 30_000);
  }

  it("keeps the heap near where it started on the shape that once took it to 275 MB", async () => {
    const doc = await shapes["wide nested arrays of strings in page content"]!();
    expect(doc.length).toBeLessThan(16 * 1024);
    const before = process.memoryUsage().heapUsed;
    let peak = before;
    const sample = setInterval(() => (peak = Math.max(peak, process.memoryUsage().heapUsed)), 1);
    try {
      await pdfText(doc, 262_144);
    } finally {
      clearInterval(sample);
    }
    peak = Math.max(peak, process.memoryUsage().heapUsed);
    expect(peak - before).toBeLessThan(50 * 1024 * 1024);
  });
});

describe("PDF page content wrapped in ASCII", () => {
  const page = (filter: string, data: string) =>
    pdf([...onePage("<< /Font << /F1 4 0 R >> >>"), helvetica, { dict: "/Filter " + filter, data: bytesOf(data), raw: true }]);
  const plain = String.raw`6<#'\7PQ#?1*BP.+=L$+Bl@g!+ED%4DfTqK+B3(u78s`;
  const packed = String.raw`Garg^;:'MC<%p.,#Y@tAn1Vr.cUh+b8hJ+;.a_3$a\m'e!<Ade$0V`;
  const hex = "4254202f463120313220546620284f72696f6c65207265706f72742920546a204554";
  it("keeps native text across single and compound filters, whitespace, zero groups and trailing partial groups", async () => {
    for (const [filter, body] of [
      ["/ASCII85Decode", "z\n" + plain + "~>"],
      ["[/A85 /Fl]", packed + "~>"],
      ["[/ASCII85Decode /FlateDecode]", packed.slice(0, 10) + "\r\n " + packed.slice(10) + "~>"],
      ["/ASCIIHexDecode", hex + ">"],
      ["/AHx", hex.toUpperCase() + " 2>"],
    ] as const) expect(await pdfText(page(filter, body), 100)).toBe("Oriole report");
  });
  it("rejects corrupt filters, unfinished groups, overflow and compacted streams exceeding the budget", async () => {
    for (const body of [plain, "!" + "z" + plain + "~>", "uuuuu" + plain + "~>", "!" + "~>", "z".repeat(MAX_STREAM_BYTES / 4) + plain + "~>"]) {
      expect(await pdfText(page("/A85", body), 100)).toBeNull();
    }
    expect(await pdfText(page("/AHx", hex + "X>"), 100)).toBeNull();
    expect(await pdfText(page("[/A85 /Unknown]", plain + "~>"), 100)).toBeNull();
  });
});
