import { describe, expect, it } from "vitest";
import { imagePdf } from "../src/pages/files/capture-pages";
describe("image PDF", () => {
  const page = { width: 1200, height: 1700, image: new Blob([new Uint8Array([255, 216, 0, 128, 255, 217])], { type: "image/jpeg" }) };
  it("indexes every stream at the correct byte for binary input", async () => {
    const body = await imagePdf([page, page]).arrayBuffer();
    const src = new TextDecoder("latin1").decode(body);
    const x = Number(/startxref\n(\d+)/.exec(src)![1]);
    expect(src.slice(x)).toMatch(/^xref\n0 9/);
    expect(src).toContain("/Count 2 /Kids [3 0 R 6 0 R]");
    for (let n = 1; n <= 8; n++) {
      const off = Number(src.slice(x).split("\n")[n + 2]!.slice(0, 10));
      expect(src.slice(off)).toMatch(new RegExp("^" + n + " 0 obj"));
    }
  });
  it("rejects missing pages, extra pages, invalid geometry or unexpected image formats", () => {
    for (const input of [[], Array(9).fill(page), [{ ...page, width: -1 }], [{ ...page, image: new Blob(["image"]) }]])
      expect(() => imagePdf(input)).toThrow();
  });
});
