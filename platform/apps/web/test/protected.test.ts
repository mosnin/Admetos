import { describe, expect, it } from "vitest";
import { protectedOffice, MiB } from "../src/pages/files/formats";
import { filesCalculation } from "../worker/files-calculation";
describe("Local Office preview", () => {
  it("only offers password entry for bounded modern Office containers", () => {
    const bytes = new Uint8Array(512);
    bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    for (const suffix of ["DOCX", "XLSX", "Pptx"]) expect(protectedOffice("x." + suffix, bytes.buffer)).toBe(true);
    for (const suffix of ["doc", "dotx", "xlsm", "xlsx.exe", "xltx", "zip", ""])
      expect(protectedOffice("x." + suffix, bytes.buffer)).toBe(false);
    expect(protectedOffice("x.xlsx", bytes.slice(0, 511).buffer)).toBe(false);
    const big = new Uint8Array(24 * MiB + 1);
    big.set(bytes);
    expect(protectedOffice("x.xlsx", big.buffer)).toBe(false);
    bytes[7] = 0;
    expect(protectedOffice("x.xlsx", bytes.buffer)).toBe(false);
  });
  it("serves the dedicated worker without cookies, script imports, worker nesting or outgoing connections", async () => {
    const seen: Request[] = [];
    const base = "https://app.admetos.org/api/drive/calculation/";
    const serve = (suffix: string, method = "GET") =>
      filesCalculation(new Request(base + suffix, { method, headers: { cookie: "session" } }), {
        fetch: async (req) => {
          seen.push(req);
          return new Response("", { headers: { "content-type": "text/javascript" } });
        },
      });
    for (const name of ["unlock.worker-.js", "unlock.worker-aabbcc.js?query", "unknown.worker-aabbcc.js", "unlock.worker-AAAAAA.png"])
      expect((await serve(name)).status).toBe(404);
    expect((await serve("unlock.worker-1Ac234.js", "POST")).status).toBe(404);
    const worker = await serve("unlock.worker-1Ac234.js");
    expect(worker.status).toBe(200);
    expect(seen.length).toBe(1);
    expect(seen[0]!.headers.has("cookie")).toBe(false);
    const csp = worker.headers.get("content-security-policy")!;
    for (const directive of ["default-src", "script-src", "connect-src"]) expect(csp).toContain(directive + " 'none'");
    expect(csp).not.toMatch(/wasm-unsafe|https?:/);
  });
});
