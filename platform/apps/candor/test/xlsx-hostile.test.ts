import { describe, expect, it } from "vitest";
import { readXlsxTable, XLSX_LIMITS, XlsxError } from "../src/xlsx.js";
import { workbook } from "./zip-kit.js";

/**
 * A questionnaire workbook is untrusted input (threat model D3). These are
 * the hostile archives `src/xlsx.ts` says it refuses: a part that inflates
 * past its cap whatever the archive claims, encryption, ZIP64 and other
 * compression methods. Each is refused with an XlsxError, never a crash.
 */

/** Rewrite every central directory entry with `edit(view, at)`. */
function patchCentral(buf: Uint8Array, edit: (v: DataView, at: number) => void): Uint8Array {
  const out = buf.slice();
  const v = new DataView(out.buffer);
  for (let i = 0; i + 4 <= out.length; i++) if (v.getUint32(i, true) === 0x02014b50) edit(v, i);
  return out;
}

function patchEocd(buf: Uint8Array, edit: (v: DataView, at: number) => void): Uint8Array {
  const out = buf.slice();
  const v = new DataView(out.buffer);
  for (let i = out.length - 22; i >= 0; i--) {
    if (v.getUint32(i, true) === 0x06054b50) {
      edit(v, i);
      return out;
    }
  }
  throw new Error("no end of central directory");
}

describe("hostile workbooks", () => {
  it("a part that inflates past its cap is refused while inflating, even when the archive claims it is small", async () => {
    const big = "a".repeat(XLSX_LIMITS.partBytes + 1024);
    const bomb = await workbook([["question"], [big]]);
    expect(bomb.length).toBeLessThan(XLSX_LIMITS.partBytes / 100);
    await expect(readXlsxTable(bomb)).rejects.toThrow(/too large/);
    const lying = patchCentral(bomb, (v, at) => v.setUint32(at + 24, 100, true));
    await expect(readXlsxTable(lying)).rejects.toThrow(/too large/);
  });

  it("refuses encrypted entries", async () => {
    const wb = await workbook([["question"], ["Is data encrypted at rest?"]]);
    expect((await readXlsxTable(wb)).length).toBe(2);
    const enc = patchCentral(wb, (v, at) => v.setUint16(at + 8, v.getUint16(at + 8, true) | 0x1, true));
    await expect(readXlsxTable(enc)).rejects.toThrow(/encrypted/);
  });

  it("refuses ZIP64 archives and archives with too many entries", async () => {
    const wb = await workbook([["question"], ["Q?"]]);
    await expect(readXlsxTable(patchEocd(wb, (v, at) => v.setUint16(at + 10, 0xffff, true)))).rejects.toThrow(/ZIP64/);
    await expect(readXlsxTable(patchEocd(wb, (v, at) => v.setUint16(at + 10, XLSX_LIMITS.entries + 1, true)))).rejects.toBeInstanceOf(XlsxError);
  });

  it("refuses compression methods other than stored and deflate", async () => {
    const wb = await workbook([["question"], ["Q?"]]);
    const odd = patchCentral(wb, (v, at) => {
      if (v.getUint16(at + 10, true) === 8) v.setUint16(at + 10, 14, true);
    });
    await expect(readXlsxTable(odd)).rejects.toThrow(/compression/);
  });
});
