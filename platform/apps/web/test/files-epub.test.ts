import { describe, expect, it } from "vitest";
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js/index-native.js";
import { parseBook } from "../src/pages/files/epub-data";
import { format, MiB } from "../src/pages/files/formats";
import { family, previewAdvisory } from "../src/pages/files/support";
import { filesCalculation } from "../worker/files-calculation";

const head =
  '<container><rootfiles><rootfile full-path="OPS/Book/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
const opf =
  '<package><metadata><dc:title>Cliffs &amp; fog</dc:title><dc:creator>Lena</dc:creator></metadata><manifest><item id="i" href="cover.svg" media-type="image/svg+xml"/><item id="a" href="../two.xhtml" media-type="application/xhtml+xml"/><item id="b" href="./Part%201.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="i"/><itemref idref="b"/><itemref idref="a"/></spine></package>';
const section = "OPS/Book/Part 1.xhtml",
  manifest = "OPS/Book/content.opf";
const xhtml = (body: string) =>
  "<!DOCTYPE html><html><head><title>Port</title><style>style hidden</style></head><body>" + body + "</body></html>";
const defaults = {
  mimetype: "application/epub+zip",
  "META-INF/container.xml": head,
  [manifest]: opf,
  [section]: xhtml("<h1>A sunny day</h1><p>Walk&nbsp;<b>north</b>.</p>"),
  "OPS/two.xhtml": xhtml("<p>Ferry <i>船</i> &amp; Café.</p>"),
};
async function pack(parts: Record<string, string | Uint8Array> = {}) {
  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, level: 6 });
  for (const [path, value] of Object.entries({ ...defaults, ...parts })) {
    const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
    await zip.add(path, new Uint8ArrayReader(bytes));
  }
  return (await zip.close()).slice().buffer;
}
const open = async (parts?: Record<string, string | Uint8Array>) => parseBook(await pack(parts));
describe("Book text", () => {
  it("reads XHTML in spine order and names the omitted illustration", async () => {
    expect(await open()).toEqual({
      book: {
        title: "Cliffs & fog",
        author: "Lena",
        skipped: 1,
        chapters: [
          { title: "A sunny day", text: "A sunny day\n\nWalk north." },
          { title: "Port", text: "Ferry 船 & Café." },
        ],
      },
    });
  });
  it("includes accessible alt text without interpreting or linking markup", async () => {
    const unsafe =
      '<script>fetch("private")</script><template>private</template><form>private</form><iframe>private</iframe><img src="https://private.invalid" alt="Northern gate"/><style>private</style><svg>private</svg><span hidden="">private</span><p aria-hidden="true">private</p><a href="https://private.invalid">Harbor</a>';
    const data = await open({ [section]: xhtml(unsafe) });
    expect(JSON.stringify(data)).not.toMatch(/private|style hidden/);
    expect(JSON.stringify(data)).toContain("Northern gate Harbor");
  });
  it("accepts a public XHTML doctype, literal text and Unicode", async () => {
    const s = xhtml("<p>&lt;/div&gt; — 航海</p>").replace(
      "<!DOCTYPE html>",
      '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">',
    );
    expect(JSON.stringify(await open({ [section]: s }))).toContain("</div> — 航海");
  });
  it.each(["META-INF/rights.xml", "META-INF/encryption.xml"])("stops for protected packages with %s", async (marker) => {
    expect(await open({ [marker]: "opaque" })).toEqual({ problem: "protected" });
  });
  it("rejects invalid UTF-8, missing package, arbitrary archives and internal DTDs", async () => {
    const samples: Record<string, string | Uint8Array>[] = [
      { [section]: Uint8Array.of(255, 254, 0) },
      { [section]: "<broken>" },
      { [manifest]: "<package/>" },
      { mimetype: "not an EPUB" },
      { "META-INF/container.xml": head.replace("OPS", "../OPS") },
      { [section]: '<!DOCTYPE html [<!ENTITY chapter "private">]><html><body>&chapter;</body></html>' },
    ];
    for (const parts of samples) {
      expect(await open(parts)).toEqual({ problem: "unavailable" });
    }
    await expect(parseBook(new ArrayBuffer(14))).resolves.toEqual({ problem: "unavailable" });
  });
  it("limits section count, recursion, single part and source length", async () => {
    const many = opf.replace('<itemref idref="a"/>', '<itemref idref="a"/>'.repeat(500));
    const samples: Record<string, string | Uint8Array>[] = [
      { [manifest]: many },
      { [section]: xhtml("<i>".repeat(100) + "a" + "</i>".repeat(100)) },
      { [section]: xhtml("a".repeat(2 * MiB)) },
    ];
    for (const parts of samples) expect(await open(parts)).toEqual({ problem: "limit" });
    expect(await parseBook(new ArrayBuffer(24 * MiB + 1))).toEqual({ problem: "limit" });
  });
  it("never resolves remote or escaping chapter references", async () => {
    for (const ref of [
      "https://private.invalid/two",
      "//private.invalid/two",
      "../../../OPS/two.xhtml",
      "%2e%2e/two.xhtml",
      "%2FOPS/two.xhtml",
      "./../two.xhtml#x",
      "../two.xhtml?query=1",
      "data:text/html,external",
      "..\\two.xhtml",
    ]) {
      const data = await open({ [manifest]: opf.replace("../two.xhtml", ref) });
      expect(data).toMatchObject({ book: { skipped: 2, chapters: [{ title: "A sunny day" }] } });
    }
  });
  it("deduplicates chapters, skips empty documents and never returns markup", async () => {
    const result = await open({
      [manifest]: opf.replace('<itemref idref="a"/>', '<itemref idref="b"/><itemref idref="a"/>'),
      "OPS/two.xhtml": xhtml("<script>no</script>"),
    });
    expect(result).toMatchObject({ book: { skipped: 3, chapters: [{ title: "A sunny day" }] } });
  });
  it("shows accurate upload limits and serves a network-disabled parser", async () => {
    const file = { name: "Book.EPUB", mediaType: "application/zip", kind: "other" as const };
    expect(format(file)).toMatchObject({ reader: "epub", kind: "document" });
    expect(family(file)).toBe("epub");
    expect(
      previewAdvisory({ name: file.name, size: 24 * MiB + 1, type: "application/epub+zip" }, { bytes: 0, quota: 1024 ** 3 }),
    ).toContain("24 MiB");
    const res = await filesCalculation(
      new Request("https://app.admetos.org/api/drive/calculation/epub.worker-a45134.js", { headers: { cookie: "session" } }),
      {
        fetch: async (r) => {
          expect(r.headers.has("cookie")).toBe(false);
          expect(new URL(r.url).pathname).toBe("/assets/epub.worker-a45134.js");
          return new Response("", { headers: { "content-type": "text/javascript" } });
        },
      },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain("connect-src 'none'");
  });
});
