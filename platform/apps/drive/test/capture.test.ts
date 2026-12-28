import { describe, expect, it, vi } from "vitest";
import { world, ADA, ORG, text } from "./harness.js";
import { requestPdf } from "../src/capture.js";

const caller = { orgId: ORG, userId: ADA, role: "owner" as const, personal: false };
const pdf = text("%PDF-1.4\nSynthetic test input");
describe("private scan conversion", () => {
  it("requires the engine in production, passes only inspected documents and stores nothing automatically", async () => {
    const w = world(),
      convert = vi.fn(async () => pdf);
    const scan = (bytes = pdf) => w.service.searchablePdf(caller, bytes);
    expect(await scan()).toMatchObject({ ok: false, code: "unavailable" });
    w.drive.ocr = { extract: async () => "", searchable: convert };
    w.drive.requireScanner = true;
    expect(await scan()).toMatchObject({ ok: false, code: "unavailable" });
    w.drive.scanner = { managed: true, scan: async () => "blocked" };
    expect(await scan()).toMatchObject({ ok: false, code: "blocked" });
    expect(await scan(text("data"))).toMatchObject({ ok: false, code: "invalid" });
    expect(await scan(new Uint8Array(12 * 1024 ** 2 + 1))).toMatchObject({ ok: false, code: "too_large" });
    expect(convert).not.toHaveBeenCalled();
    w.drive.scanner = {
      managed: true,
      scan: async (i) => {
        expect(await new Response(await i.open!()).text()).toContain("Synthetic");
        return "clean";
      },
    };
    expect(await scan()).toMatchObject({ ok: true, value: pdf });
    convert.mockResolvedValueOnce(text("no"));
    expect(await scan()).toMatchObject({ ok: false, code: "unavailable" });
    for (const table of ["file", "file_version", "upload", "share"])
      expect(w.raw.prepare("SELECT count(*) AS n FROM " + table).get()).toEqual({ n: 0 });
  });
  it("checks MIME type, declared size and truncated output", async () => {
    const binding = (mime = "application/pdf", n = pdf.length) =>
      ({
        fetch: async (url: string, init: RequestInit) => {
          expect(url).toBe("https://files-ocr.internal/searchable");
          expect(init.redirect).toBe("manual");
          expect(init.headers).toEqual({ "content-type": "application/pdf", "x-files-length": String(pdf.length) });
          return new Response(pdf.slice(), { headers: { "content-type": mime, "x-files-length": String(n) } });
        },
      }) as unknown as Fetcher;
    await expect(requestPdf(binding(), pdf)).resolves.toEqual(pdf);
    await expect(requestPdf(binding("text/plain"), pdf)).rejects.toThrow();
    await expect(requestPdf(binding(undefined, pdf.length + 1), pdf)).rejects.toThrow();
    await expect(requestPdf(binding(undefined, pdf.length - 1), pdf)).rejects.toThrow();
    await expect(requestPdf(binding(undefined, 39000000), pdf)).rejects.toThrow();
  });
});
