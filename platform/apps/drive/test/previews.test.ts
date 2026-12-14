import { describe, expect, it, vi } from "vitest";
import { createFolder, getFile, makePreviews, memoryFiles, memoryFileText, purge, readContent, readThumbnail, rememberFolder, renameFile, search, share, sweep, syncMemory, trash, writeFile } from "../src/drive.js";
import { MAX_INFLATED_BYTES, MAX_STREAM_BYTES, MAX_STRING_BYTES, MAX_WORK, type PdfStats, pdfText } from "../src/pdftext.js";
import { PREVIEW_MAX_BYTES, previewKey, type Thumbnailer } from "../src/preview.js";
import { ADA, appP, BOB, http, ORG, OTHER_ORG, person, text, world } from "./harness.js";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const png = (seed: number) => Uint8Array.from([...PNG, 0, 0, 0, 13, ...text("IHDR"), seed, 1, 2, 3]);
const corruptPng = () => Uint8Array.from([...PNG, 9, 9, 9]);

/** Stands in for Cloudflare Images: a tiny "thumbnail" for a PNG with a header, and the binding's error for anything else. */
function fakeThumbnailer(calls: Uint8Array[] = []): Thumbnailer {
  return {
    async thumbnail(bytes) {
      calls.push(bytes);
      if (bytes[12] !== 0x49) throw new Error("ImagesError 9412: not an image");
      return text(`thumb:${bytes[16]}`);
    },
  };
}

/** A world whose background work is collected, so a test can let it run when it chooses. */
function previewWorld(thumbnailer: Thumbnailer = fakeThumbnailer()) {
  const w = world();
  const pending: Promise<unknown>[] = [];
  w.drive.thumbnailer = thumbnailer;
  w.drive.defer = (p) => void pending.push(p);
  return { ...w, settle: async () => Promise.all(pending.splice(0)) };
}

async function deflate(s: string): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([text(s)]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
}

/** A PDF of the given objects, numbered from 1 (null skips a number). A stream is Flate-compressed bytes, with any extra dictionary entries. */
function pdf(objects: (string | Uint8Array | { dict: string; data: Uint8Array } | null)[]): Uint8Array {
  const parts: Uint8Array[] = [text("%PDF-1.5\n")];
  objects.forEach((o, i) => {
    if (o === null) return;
    if (typeof o === "string") return void parts.push(text(`${i + 1} 0 obj\n${o}\nendobj\n`));
    const { dict, data } = o instanceof Uint8Array ? { dict: "", data: o } : o;
    parts.push(text(`${i + 1} 0 obj\n<< ${dict} /Length ${data.length} /Filter /FlateDecode >>\nstream\n`), data, text("\nendstream\nendobj\n"));
  });
  parts.push(text("trailer\n<< /Root 1 0 R >>\n%%EOF\n"));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) (out.set(p, at), (at += p.length));
  return out;
}
const page = (font: string) => [
  "<< /Type /Catalog /Pages 2 0 R >>",
  "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
  "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
  font,
];
const helvetica = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";

async function simplePdf(words: string): Promise<Uint8Array> {
  return pdf([...page(helvetica), await deflate(`BT /F1 12 Tf 72 720 Td (${words}) Tj 0 -14 Td [(sec)-30(ond) -400 (line)] TJ ET`)]);
}

describe("PDF text", () => {
  it("reads compressed page content, kerning and line moves included", async () => {
    expect(await pdfText(await simplePdf("The zebra migration report"), 1000)).toBe("The zebra migration report\nsecond line");
  });

  it("decodes a composite font through its ToUnicode map, and finds objects packed in an object stream", async () => {
    const cmap = await deflate("begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange 2 beginbfchar <0001> <0048> <0002> <0069> endbfchar 1 beginbfrange <0010> <0012> <0061> endbfrange endcmap");
    const content = await deflate("BT /F1 10 Tf <000100020010001100120002> Tj ET");
    const objstm = await deflate("4 0 << /Type /Font /Subtype /Type0 /BaseFont /X /ToUnicode 6 0 R >>");
    // Object 4, the font, lives only in the object stream (object 7).
    const doc = pdf([...page("").slice(0, 3), null, content, cmap, { dict: "/Type /ObjStm /N 1 /First 4", data: objstm }]);
    expect(await pdfText(doc, 1000)).toBe("Hiabci");
  });

  it("gives nothing for what is not a readable PDF", async () => {
    expect(await pdfText(text("%PDF-1.7\nnot really a pdf at all"), 1000)).toBeNull();
    expect(await pdfText(text("hello"), 1000)).toBeNull();
    const encrypted = new Uint8Array([...(await simplePdf("secret words")), ...text("trailer << /Root 1 0 R /Encrypt 9 0 R >>")]);
    expect(await pdfText(encrypted, 1000)).toBeNull();
    // A composite font with no map gives glyph ids, not text: none rather than gibberish.
    expect(await pdfText(pdf([...page("<< /Type /Font /Subtype /Type0 >>"), await deflate("BT /F1 10 Tf <00410042> Tj ET")]), 1000)).toBeNull();
    // A damaged stream.
    expect(await pdfText(pdf([...page(helvetica), Uint8Array.from([1, 2, 3, 4, 5])]), 1000)).toBeNull();
  });

  it("keeps to its budget when one code is mapped to a flood of text and shown again and again", async () => {
    const flood = "0041".repeat(10_000);
    const cmap = await deflate(`begincmap 1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <01> <${flood}> endbfchar endcmap`);
    const content = await deflate(`BT /F1 10 Tf <${"01".repeat(10_000)}> Tj ET`);
    const doc = pdf([...page("<< /Type /Font /Subtype /Type0 /ToUnicode 6 0 R >>"), content, cmap]);
    for (const cap of [1000, 262_144]) {
      const t = await pdfText(doc, cap);
      expect(t).not.toBeNull();
      expect(t!.length).toBeLessThanOrEqual(cap);
    }
  });

  describe("bounds what it holds while it reads, not only what it says", () => {
    const stats = (): PdfStats => ({ inflated: 0, longestToken: 0, steps: 0, retained: 0, peakRetained: 0 });
    // Work is the parser's own step count, not wall-clock time, so a slow runner cannot fail it. Each case
    // names what it may read (the bytes its streams can inflate to); reading costs a few steps a byte of that,
    // plus one a byte of the file itself, and never the whole budget.
    const bounded = async (doc: Uint8Array, cap: number, st: PdfStats, reads: number) => {
      const t = await pdfText(doc, cap, st);
      expect(st.inflated).toBeLessThanOrEqual(reads);
      expect(st.steps).toBeGreaterThan(0);
      expect(st.steps).toBeLessThanOrEqual(4 * reads + doc.length);
      expect(st.steps).toBeLessThan(MAX_WORK);
      if (t !== null) expect(t.length).toBeLessThanOrEqual(cap);
      return t;
    };

    it("a small file holding a compressed 12 MiB string", async () => {
      const doc = pdf([...page(helvetica), await deflate(`BT /F1 12 Tf (${"a".repeat(12 * 1024 * 1024)}) Tj ET`)]);
      expect(doc.length).toBeLessThan(64 * 1024);
      const st = stats();
      await bounded(doc, 262_144, st, MAX_STREAM_BYTES);
      expect(st.inflated).toBeGreaterThan(0);
      expect(st.inflated).toBeLessThanOrEqual(MAX_STREAM_BYTES);
      expect(st.longestToken).toBeLessThanOrEqual(MAX_STRING_BYTES);
    });

    it("a huge hex string keeps only its first bytes", async () => {
      const content = `BT /F1 12 Tf <${"41".repeat(1024 * 1024)}> Tj ET`;
      const doc = pdf([...page(helvetica), await deflate(content)]);
      const st = stats();
      const t = await bounded(doc, 262_144, st, content.length);
      expect(st.longestToken).toBe(MAX_STRING_BYTES);
      expect(t).toBe("A".repeat(MAX_STRING_BYTES));
    });

    it("deeply nested and very long arrays", async () => {
      const deep = `BT /F1 12 Tf ${"[".repeat(1_000_000)} (lost) Tj ET`;
      const nested = pdf([...page(helvetica), await deflate(deep)]);
      expect(await bounded(nested, 1000, stats(), deep.length)).toBeNull();
      const wide = `BT /F1 12 Tf [${"(a) ".repeat(500_000)}] TJ (end) Tj ET`;
      const long = pdf([...page(helvetica), await deflate(wide)]);
      const t = await bounded(long, 1_000_000, stats(), wide.length);
      expect(t!.endsWith("end")).toBe(true);
      expect(t!.length).toBeLessThan(70_000);
    });

    it("a document's streams together inflate to no more than its budget", async () => {
      const big = await deflate(`BT /F1 12 Tf (kept) Tj ET${" ".repeat(5 * 1024 * 1024)}`);
      const doc = pdf([
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /Contents [5 0 R 6 0 R 7 0 R] >>",
        helvetica,
        big,
        big,
        big,
      ]);
      const st = stats();
      const t = await bounded(doc, 1000, st, MAX_INFLATED_BYTES);
      expect(st.inflated).toBe(MAX_INFLATED_BYTES);
      expect(t).toBe("kept\nkept");
    });
  });

  describe("bounds the work it does", () => {
    const stats = (): PdfStats => ({ inflated: 0, longestToken: 0, steps: 0, retained: 0, peakRetained: 0 });
    const composite = (cmap: Uint8Array, content: string) => deflate(content).then((c) => pdf([...page("<< /Type /Font /Subtype /Type0 /ToUnicode 6 0 R >>"), c, cmap]));

    it("a range of codes wider than four bytes, which once never ended", async () => {
      // A 7-byte code reaches 2^53, where counting up stops moving.
      const cmap = text("begincmap 1 beginbfrange <20000000000000> <20000000000010> <0041> endbfrange endcmap");
      const doc = pdf([...page("<< /Type /Font /Subtype /Type0 /ToUnicode 6 0 R >>"), await deflate("BT /F1 10 Tf <20000000000000> Tj ET"), { dict: "", data: await deflate(new TextDecoder().decode(cmap)) }]);
      expect(doc.length).toBeLessThan(1024);
      const st = stats();
      expect(await pdfText(doc, 1000, st)).toBeNull();
      expect(st.steps).toBeGreaterThan(0);
      expect(st.steps).toBeLessThan(10_000);
    });

    it("ranges whose spans are huge, or run backwards, cost no more than the map may hold", async () => {
      const ranges = "<00000000> <FFFFFFFF> <0041>\n".repeat(1000) + "<0000FFFF> <00000000> <0041>\n";
      const cmap = await deflate(`begincmap 1 begincodespacerange <00000000> <FFFFFFFF> endcodespacerange 1001 beginbfrange ${ranges} endbfrange endcmap`);
      const st = stats();
      expect(await pdfText(await composite(cmap, "BT /F1 10 Tf <00000000000000010000000200000003> Tj ET"), 1000, st)).toBe("ABCD");
      // At most 2^18 entries (fewer once the map has used the document's memory), each a step, plus the reading of the file.
      expect(st.steps).toBeGreaterThan(100_000);
      expect(st.steps).toBeLessThan((1 << 18) + 200_000);
    });

    it("pays for every byte from the start, and no scan over the file can run past linear time", async () => {
      const shapes: Record<string, string> = {
        digits: "7".repeat(100_000),
        spaces: `1${" ".repeat(100_000)}2${" ".repeat(100_000)}obj`,
        "obj fragments": "1 0 objobj 0 obj1 obj ".repeat(10_000),
        "dictionary openings": `1 0 obj\n${"<<".repeat(100_000)}`,
        "root references": `/Root ${"9".repeat(50)} `.repeat(5_000),
        "encrypt names": "/EncryptX".repeat(20_000),
        "object streams": `1 0 obj << /Type /ObjStm ${"/Type ".repeat(60)}`.repeat(2_000) + "trailer << /Root 99 0 R >>",
      };
      for (const [shape, body] of Object.entries(shapes)) {
        const doc = text(`%PDF-1.4\n${body}`);
        const st = stats();
        expect(await pdfText(doc, 1000, st), shape).toBeNull();
        // Every byte is paid for, and no shape costs more than a few steps a byte.
        expect(st.steps, shape).toBeGreaterThanOrEqual(doc.length);
        expect(st.steps, shape).toBeLessThanOrEqual(4 * doc.length);
      }
    });

    it("a stream that says nothing, shared by every page, runs out of work rather than on forever", async () => {
      const raw = `${"x".repeat(200)} `.repeat(10_000);
      const contents = Array.from({ length: 5000 }, () => "5 0 R").join(" ");
      const doc = pdf([
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        `<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /Contents [${contents}] >>`,
        helvetica,
        `<< /Length ${raw.length} >>\nstream\n${raw}\nendstream`,
      ]);
      const st = stats();
      expect(await pdfText(doc, 1000, st)).toBeNull();
      // Without a budget this is 5,000 readings of 2 MB; the read stops once it has spent its work.
      expect(st.steps).toBeGreaterThan(MAX_WORK);
      expect(st.steps).toBeLessThan(MAX_WORK + 2 * raw.length + 1000);
    });
  });

  it("stops at the limit it is given", async () => {
    expect(await pdfText(await simplePdf("abcdefghij"), 4)).toBe("abcd");
  });
});

describe("thumbnails", () => {
  it("are made after the upload answers, then served to the owner and to those it is shared with", async () => {
    const w = previewWorld();
    const f = await writeFile(w.drive, person(ADA), { space: { kind: "private", userId: ADA }, name: "cat.png", bytes: png(7) });
    expect(f.thumbnail).toBe(false);
    await w.settle();
    expect((await getFile(w.drive, person(ADA), f.id)).file.thumbnail).toBe(true);
    const t = await readThumbnail(w.drive, person(ADA), f.id);
    expect(new TextDecoder().decode(await new Response(t.object.body).arrayBuffer())).toBe("thumb:7");
    const s = await w.service.thumbnail({ orgId: ORG, userId: ADA, role: "member", personal: false }, f.id);
    expect(s).toMatchObject({ ok: true, value: { mediaType: "image/webp" } });

    // Bob in the same workspace, and anyone in another, are answered exactly as for the bytes: no such file.
    for (const p of [person(BOB), person(ADA, "owner", OTHER_ORG)]) {
      await expect(readContent(w.drive, p, f.id)).rejects.toMatchObject({ code: "not_found" });
      await expect(readThumbnail(w.drive, p, f.id)).rejects.toMatchObject({ code: "not_found", message: "No such file" });
    }
    expect(await w.service.thumbnail({ orgId: OTHER_ORG, userId: ADA, role: "owner", personal: false }, f.id)).toMatchObject({ ok: false, code: "not_found" });
    await share(w.drive, person(ADA), f.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    expect((await readThumbnail(w.drive, person(BOB), f.id)).file.id).toBe(f.id);
  });

  it("answer over HTTP as the content does: the image for a reader, 404 for anyone else", async () => {
    const w = previewWorld();
    const h = await http(w);
    const f = await writeFile(w.drive, person(ADA), { space: { kind: "private", userId: ADA }, name: "cat.png", bytes: png(3) });
    await w.settle();
    const ok = await h.req(`/v1/files/${f.id}/thumbnail`, { headers: { authorization: `Bearer ${await h.personToken(ADA)}` } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/webp");
    expect(ok.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await ok.text()).toBe("thumb:3");
    for (const token of [await h.personToken(BOB), await h.personToken(ADA, "owner", OTHER_ORG)]) {
      const thumb = await h.req(`/v1/files/${f.id}/thumbnail`, { headers: { authorization: `Bearer ${token}` } });
      const content = await h.req(`/v1/files/${f.id}/content`, { headers: { authorization: `Bearer ${token}` } });
      expect(thumb.status).toBe(404);
      expect(await thumb.json()).toEqual(await content.json());
    }
  });

  it("count each attempt before it starts, so one the Worker never finished still stops after three", async () => {
    // A run killed for time or memory never reaches a catch: here the thumbnailer simply never answers.
    const calls: Uint8Array[] = [];
    const hangs: Thumbnailer = { thumbnail: (b) => (calls.push(b), new Promise<Uint8Array>(() => undefined)) };
    const w = previewWorld(hangs);
    const f = await writeFile(w.drive, person(ADA), { name: "crash.png", bytes: png(3) });
    await vi.waitFor(() => expect(calls.length).toBe(1));
    for (let i = 2; i <= 5; i++) {
      w.clock.t += 11 * 60_000;
      void makePreviews(w.drive);
      await new Promise((r) => setTimeout(r, 20));
      expect(calls.length).toBe(Math.min(i, 3));
    }
    const row = w.raw.prepare("SELECT state, attempts FROM preview p JOIN file_version v ON v.object_key = p.object_key WHERE v.file_id = ?").get(f.id);
    expect(row).toEqual({ state: "none", attempts: 3 });
    await expect(readThumbnail(w.drive, person(ADA), f.id)).rejects.toMatchObject({ code: "not_found" });
  });

  it("never hold up or fail an upload: a slow, corrupt or oversized image just has none", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const calls: Uint8Array[] = [];
    const slow: Thumbnailer = { thumbnail: async (b) => (await gate, fakeThumbnailer(calls).thumbnail(b)) };
    const w = previewWorld(slow);
    // The upload answers while the thumbnail is still being made.
    const f = await writeFile(w.drive, person(ADA), { name: "slow.png", bytes: png(1) });
    expect(f.scan).toBe("clean");
    release();
    await w.settle();
    expect((await getFile(w.drive, person(ADA), f.id)).file.thumbnail).toBe(true);

    // Corrupt: the upload stands, the attempt is retried by the cron, and after three it stops.
    const bad = await writeFile(w.drive, person(ADA), { name: "bad.png", bytes: corruptPng() });
    expect(bad.scan).toBe("clean");
    await w.settle();
    for (let i = 0; i < 3; i++) {
      w.clock.t += 11 * 60_000;
      await sweep(w.drive);
    }
    const row = w.raw.prepare("SELECT state, attempts FROM preview p JOIN file_version v ON v.object_key = p.object_key WHERE v.file_id = ?").get(bad.id);
    expect(row).toEqual({ state: "none", attempts: 3 });
    await expect(readThumbnail(w.drive, person(ADA), bad.id)).rejects.toMatchObject({ code: "not_found" });
    expect(await readContent(w.drive, person(ADA), bad.id)).toBeTruthy();

    // Oversized: never read for a preview.
    const before = calls.length;
    const big = new Uint8Array(PREVIEW_MAX_BYTES + 1);
    big.set(png(2));
    const large = await writeFile(w.drive, person(ADA), { name: "huge.png", bytes: big });
    await w.settle();
    await sweep(w.drive);
    expect(large.bytes).toBe(PREVIEW_MAX_BYTES + 1);
    expect(calls.length).toBe(before);
    expect(w.raw.prepare("SELECT COUNT(*) AS n FROM preview WHERE bytes > ?").get(PREVIEW_MAX_BYTES)).toEqual({ n: 0 });
  });

  it("are shared by the same bytes and deleted with the last file that reads them", async () => {
    const w = previewWorld();
    const a = await writeFile(w.drive, person(ADA), { name: "a.png", bytes: png(5) });
    await w.settle();
    const b = await writeFile(w.drive, person(ADA), { name: "b.png", bytes: png(5) });
    // The same bytes already have a thumbnail: the copy shows it at once.
    expect(b.thumbnail).toBe(true);
    const key = (w.raw.prepare("SELECT object_key FROM file_version WHERE file_id = ?").get(a.id) as { object_key: string }).object_key;
    expect(w.blobs.objects.has(previewKey(key, "thumbnail"))).toBe(true);
    for (const f of [a, b]) {
      await trash(w.drive, person(ADA), f.id);
      await purge(w.drive, person(ADA), f.id);
    }
    expect(w.blobs.objects.has(key)).toBe(false);
    expect(w.blobs.objects.has(previewKey(key, "thumbnail"))).toBe(false);
    expect(w.raw.prepare("SELECT COUNT(*) AS n FROM preview").get()).toEqual({ n: 0 });
  });

  it("are not made without a thumbnailer, and nothing is waiting for one", async () => {
    const w = world();
    const f = await writeFile(w.drive, person(ADA), { name: "cat.png", bytes: png(1) });
    expect(await makePreviews(w.drive)).toBe(0);
    expect(w.raw.prepare("SELECT COUNT(*) AS n FROM preview").get()).toEqual({ n: 0 });
    await expect(readThumbnail(w.drive, person(ADA), f.id)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("text inside PDFs", () => {
  it("is found by search and read by agents, for those who may read the file and nobody else", async () => {
    const w = world();
    const h = await http(w);
    const f = await writeFile(w.drive, person(ADA), { name: "report.pdf", bytes: await simplePdf("The zebra migration report") });
    expect(f.mediaType).toBe("application/pdf");
    expect(await search(w.drive, person(ADA), "zebra")).toEqual([]);
    // No waitUntil here: the cron makes it.
    expect((await sweep(w.drive)).previews).toBe(1);
    const found = await search(w.drive, person(BOB), "zebra migration");
    expect(found.map((x) => x.id)).toEqual([f.id]);
    expect(found[0]!.excerpt).toBe("The zebra migration report\nsecond line");
    expect(await search(w.drive, person(ADA, "owner", OTHER_ORG), "zebra")).toEqual([]);
    const urn = `urn:admetos:drive:file:${f.id}`;
    expect((await h.tool(await h.agentToken(), "read_file", { file: urn })).structuredContent).toMatchObject({ content: "The zebra migration report\nsecond line", truncated: false });
    expect((await h.tool(await h.agentToken(), "search_files", { query: "zebra" })).structuredContent.files).toHaveLength(1);
    expect(await h.tool(await h.agentToken(undefined, OTHER_ORG), "read_file", { file: urn })).toMatchObject({ isError: true, structuredContent: { error: "not_found" } });
    // Renaming keeps the text searchable.
    await renameFile(w.drive, person(ADA), f.id, "zebras.pdf");
    expect((await search(w.drive, person(ADA), "migration")).map((x) => x.id)).toEqual([f.id]);
  });

  it("is retried until every copy of the same bytes is indexed when indexing fails once", async () => {
    const w = world();
    const bytes = await simplePdf("The walrus ledger");
    const a = await writeFile(w.drive, person(ADA), { name: "a.pdf", bytes });
    const b = await writeFile(w.drive, person(ADA), { name: "b.pdf", bytes });
    const put = w.drive.text.put.bind(w.drive.text);
    let fail = 1;
    w.drive.text.put = async (...args) => {
      if (fail-- > 0) throw new Error("D1 is briefly unavailable");
      return put(...args);
    };
    expect((await sweep(w.drive)).previews).toBe(0);
    expect(w.raw.prepare("SELECT state, attempts FROM preview").get()).toEqual({ state: "pending", attempts: 1 });
    expect(await search(w.drive, person(ADA), "walrus")).toEqual([]);
    w.clock.t += 11 * 60_000;
    expect((await sweep(w.drive)).previews).toBe(1);
    expect(w.raw.prepare("SELECT state FROM preview").get()).toEqual({ state: "done" });
    expect((await search(w.drive, person(ADA), "walrus")).map((x) => x.id).sort()).toEqual([a.id, b.id].sort());
  });

  it("never lets an older version's text overwrite a newer one's in the indexes", async () => {
    const w = world();
    const f = await writeFile(w.drive, person(ADA), { name: "notes.txt", bytes: text("alpha original words"), mediaType: "text/plain" });
    const oldKey = (w.raw.prepare("SELECT object_key FROM file_version WHERE file_id = ?").get(f.id) as { object_key: string }).object_key;
    // The old version's read waits until a replacement has been uploaded and indexed.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reading!: () => void;
    const started = new Promise<void>((r) => (reading = r));
    const get = w.drive.blobs.get.bind(w.drive.blobs);
    w.drive.blobs.get = async (key, range) => {
      if (key === oldKey) {
        reading();
        await gate;
      }
      return get(key, range);
    };
    const stale = renameFile(w.drive, person(ADA), f.id, "notes renamed.txt");
    await started;
    await writeFile(w.drive, person(ADA), { name: "notes.txt", bytes: text("omega replacement words"), mediaType: "text/plain", replaceFileId: f.id });
    release();
    await stale;
    expect((await search(w.drive, person(ADA), "omega")).map((x) => x.id)).toEqual([f.id]);
    expect(await search(w.drive, person(ADA), "alpha")).toEqual([]);
    expect((await getFile(w.drive, person(ADA), f.id)).file.excerpt).toBe("omega replacement words");
  });

  it("is not cleared by a rename that read the file before its preview finished", async () => {
    const w = previewWorld();
    const f = await writeFile(w.drive, person(ADA), { name: "report.pdf", bytes: await simplePdf("The narwhal census") });
    const key = (w.raw.prepare("SELECT object_key FROM file_version WHERE file_id = ?").get(f.id) as { object_key: string }).object_key;
    // The rename reads no text (none has been made yet) and waits; meanwhile the preview is made and indexed.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reading!: () => void;
    const started = new Promise<void>((r) => (reading = r));
    const get = w.drive.blobs.get.bind(w.drive.blobs);
    let first = true;
    let sawText: boolean | undefined;
    w.drive.blobs.get = async (k, range) => {
      const out = await get(k, range);
      if (k === previewKey(key, "text") && first) {
        first = false;
        sawText = out !== null;
        reading();
        await gate;
      }
      return out;
    };
    const stale = renameFile(w.drive, person(ADA), f.id, "census.pdf");
    await started;
    expect(sawText).toBe(false);
    await w.settle();
    expect(w.raw.prepare("SELECT state FROM preview").get()).toEqual({ state: "done" });
    release();
    await stale;
    expect((await getFile(w.drive, person(ADA), f.id)).file).toMatchObject({ name: "census.pdf", excerpt: "The narwhal census\nsecond line" });
    expect((await search(w.drive, person(ADA), "narwhal")).map((x) => x.id)).toEqual([f.id]);
  });

  it("is simply absent for a damaged PDF, which still uploads and opens", async () => {
    const w = world();
    const f = await writeFile(w.drive, person(ADA), { name: "broken.pdf", bytes: text("%PDF-1.4\n1 0 obj << garbage") });
    expect(f.scan).toBe("clean");
    await sweep(w.drive);
    expect(w.raw.prepare("SELECT state FROM preview").get()).toEqual({ state: "none" });
    expect((await getFile(w.drive, person(ADA), f.id)).file.excerpt).toBeNull();
    expect(await readContent(w.drive, person(ADA), f.id)).toBeTruthy();
  });

  it("joins Stored's memory once its text exists, told exactly once, when the folder was remembered while it waited", async () => {
    const w = previewWorld();
    const dir = await createFolder(w.drive, person(ADA), { parentId: null, name: "Reports" });
    const f = await writeFile(w.drive, person(ADA), { name: "report.pdf", bytes: await simplePdf("The otter survey"), folderId: dir.id });
    const added = () => w.outbox().filter((e) => e.type === "com.admetos.drive.memory.file_added");
    const stored = appP("stored");
    // Remembered while the extraction is still pending: nothing is announced, and nothing is readable.
    expect(w.raw.prepare("SELECT state FROM preview").get()).toEqual({ state: "pending" });
    await rememberFolder(w.drive, person(BOB), dir.id, true);
    await syncMemory(w.drive, ORG);
    expect(added()).toEqual([]);
    expect((await memoryFiles(w.drive, stored)).items).toEqual([]);
    await expect(memoryFileText(w.drive, stored, f.id, 1000)).rejects.toMatchObject({ code: "not_found" });
    // The extraction succeeds: exactly one announcement, and the text it announces can be read.
    await w.settle();
    expect(added().map((e) => e.data.fileId)).toEqual([f.id]);
    expect((await memoryFileText(w.drive, stored, f.id, 1000)).text).toBe("The otter survey\nsecond line");
    // Later sweeps say nothing more and keep it.
    await sweep(w.drive);
    await syncMemory(w.drive, ORG);
    expect(added()).toHaveLength(1);
    expect(w.outbox().filter((e) => e.type === "com.admetos.drive.memory.file_removed")).toEqual([]);
    expect((await memoryFiles(w.drive, stored)).items.map((i) => i.fileId)).toEqual([f.id]);
  });

  it("waits for a replacement's own text when the replacement lands between extraction and the announcement", async () => {
    const w = previewWorld();
    const dir = await createFolder(w.drive, person(ADA), { parentId: null, name: "Reports" });
    await rememberFolder(w.drive, person(BOB), dir.id, true);
    const f = await writeFile(w.drive, person(ADA), { name: "report.pdf", bytes: await simplePdf("The otter survey"), folderId: dir.id });
    // The first version's text is written and its readers are found; then, before Stored is told, a second
    // version replaces the file. Its own extraction has not run.
    const db = w.drive.db;
    const prepare = db.prepare.bind(db);
    let replaced = false;
    db.prepare = ((sql: string) => {
      const stmt = prepare(sql);
      if (replaced || !sql.includes("SELECT f.id FROM file f JOIN file_version v ON v.id = f.version_id WHERE v.object_key")) return stmt;
      return { ...stmt, bind: (...args: unknown[]) => {
        const b = stmt.bind(...args);
        return { ...b, all: async <T>() => {
          const r = await b.all<T>();
          replaced = true;
          await writeFile(w.drive, person(ADA), { name: "report.pdf", bytes: await simplePdf("The heron count"), folderId: dir.id, replaceFileId: f.id });
          return r;
        } };
      } };
    }) as typeof db.prepare;
    const added = () => w.outbox().filter((e) => e.type === "com.admetos.drive.memory.file_added");
    const stored = appP("stored");
    await w.settle();
    expect(replaced).toBe(true);
    // The current version has no text yet: nothing is announced and nothing is readable.
    expect(added()).toEqual([]);
    await expect(memoryFileText(w.drive, stored, f.id, 1000)).rejects.toMatchObject({ code: "not_found" });
    // The replacement's extraction announces it once, with its own text.
    db.prepare = prepare;
    await w.settle();
    expect(added().map((e) => e.data.fileId)).toEqual([f.id]);
    expect((await memoryFileText(w.drive, stored, f.id, 1000)).text).toBe("The heron count\nsecond line");
  });

  it("is announced once when a pass of the folder already read past the PDF before its text existed", async () => {
    const w = previewWorld();
    const dir = await createFolder(w.drive, person(ADA), { parentId: null, name: "Reports" });
    await rememberFolder(w.drive, person(BOB), dir.id, true);
    const f = await writeFile(w.drive, person(ADA), { name: "report.pdf", bytes: await simplePdf("The heron count"), folderId: dir.id });
    // A pass is open on the folder and has read past the file (its walk cursor is beyond it) when the text lands.
    w.raw.prepare("UPDATE folder SET memory_pass = 'mps_open000001', memory_walk_folder = ?, memory_walk_file = 'fil_zzzzzzzzzz' WHERE id = ?").run(dir.id, dir.id);
    await w.settle();
    const added = () => w.outbox().filter((e) => e.type === "com.admetos.drive.memory.file_added");
    expect(added().map((e) => e.data.fileId)).toEqual([f.id]);
    // That pass ends without having seen it, and keeps it; the next pass finds it already told.
    await syncMemory(w.drive, ORG);
    await syncMemory(w.drive, ORG);
    expect(added()).toHaveLength(1);
    expect(w.outbox().filter((e) => e.type === "com.admetos.drive.memory.file_removed")).toEqual([]);
    expect((await memoryFiles(w.drive, appP("stored"))).items.map((i) => i.fileId)).toEqual([f.id]);
  });
});
