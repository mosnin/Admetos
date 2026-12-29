import { describe, it, expect } from "vitest";
import { staticPage } from "../src/pages/files/static-page";
import { fileSupport, family, previewAdvisory } from "../src/pages/files/support";

describe("static HTML", () => {
  it("keeps headings, simple styles and an embedded raster image", () => {
    const html = staticPage(
      '<style>.notice{color:blue}</style><h2 class="notice" style="padding:8px">A &amp; B</h2><img alt="Mark" src="data:image/png;base64,aGVsbG8=">',
    );
    expect(html).toContain(".notice{color:blue}");
    expect(html).toContain('<h2 style="padding:8px" class="notice">A &amp; B</h2>');
    expect(html).toContain('<img alt="Mark" src="data:image/png;base64,aGVsbG8=">');
  });
  it("discards links, buttons, navigation, scripts and remote resource requests", () => {
    const html = staticPage(
      '<meta http-equiv="refresh" content="2;url=https://assets.invalid"><style>@import "https://assets.invalid";p{color:red;background:url(https://assets.invalid)}</style><script>removed</script><iframe src="https://assets.invalid"></iframe><form action="/">removed</form><a href="https://assets.invalid">Go</a><img src="https://assets.invalid" alt="Photo"><svg><text>removed</text></svg><p onfocus="removed" style="background:url(https://assets.invalid)">Hello</p>',
    );
    expect(html).toContain("Go Photo <p>Hello</p>");
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/removed|assets\.invalid|<script|<form|<iframe|<svg|onfocus|refresh/);
  });
  it("caps time-intensive input sizes and nesting", () => {
    expect(() => staticPage("X".repeat(1024 ** 2 + 1))).toThrow();
    expect(() => staticPage("<div>".repeat(100))).toThrow();
  });
});
describe("format advice", () => {
  const usage = { bytes: 0, quota: 2 ** 30, maxFileBytes: 512 * 1024 ** 2 };
  const input = (name: string, mib = 10, type = "application/octet-stream") => ({ name, size: mib * 1024 ** 2, type });
  it("distinguishes preview failures from storage checks", () => {
    expect(previewAdvisory(input("receipt.pdf", 49), usage)).toContain("48 MiB");
    expect(previewAdvisory(input("receipt.pdf", 256), usage)).toContain("Opens online");
    expect(previewAdvisory(input("receipt.pdf", 257), usage)).toContain("256 MiB");
    expect(previewAdvisory(input("receipt.pdf", 513), usage)).toContain("512 MiB");
    expect(previewAdvisory(input("sheet.xls"), usage)).toContain("Download");
    expect(previewAdvisory(input("sheet.xls"), { ...usage, renderer: true })).toBeNull();
    expect(previewAdvisory(input("science.zip", 460, "application/zip"), usage)).toBeNull();
    expect(previewAdvisory(input("movie.mp4", 500, "video/mp4"), usage)).toBeNull();
    expect(previewAdvisory(input("report.md"), usage)).toContain("4 MiB");
  });
  it("describes optional photo conversion and its size limit", () => {
    for (const ext of ["HEIF", "heic", "tif", "tiff", "avif"]) {
      const file = input("picture." + ext, 24);
      expect(family({ ...file, kind: "other" })).toBe("image");
      expect(previewAdvisory(file, { ...usage, renderer: true })).toContain("first image");
      expect(previewAdvisory(file, usage) ?? "").not.toContain("converted");
      expect(previewAdvisory(input(file.name, 25), { ...usage, renderer: true }) ?? "").not.toContain("converted");
    }
    const design = input("Design.psd", 6, "image/vnd.adobe.photoshop");
    expect(previewAdvisory(design, usage)).toContain("Download");
    expect(previewAdvisory(design, { ...usage, renderer: true })).toContain("RGB composite");
    expect(previewAdvisory(input("Study.PSD", 25), { ...usage, renderer: true })).toContain("24 MiB");
    expect(fileSupport({ renderer: true }).image.preview).toContain("24 MiB");
    expect(fileSupport().image.preview).toContain("browser codec");
  });
  it("uses only fixed categories for failures", () => {
    expect(family({ kind: "other", name: "private.CustomType" })).toBe("other");
    expect(fileSupport({ renderer: true }).doc.output).toContain("PDF");
    expect(fileSupport().doc.output).not.toContain("PDF");
  });
});
