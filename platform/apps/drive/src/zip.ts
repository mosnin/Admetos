/**
 * A zip archive written as a stream (ADR 0053 decision 21): every entry stored, not compressed, so a file's
 * bytes pass through once and nothing is held but one chunk. Each entry's CRC-32 and sizes follow its data in
 * a data descriptor, which is what lets an entry start before its bytes have been read. Sizes stay under
 * 4 GiB in all (DRIVE_ZIP), so no ZIP64 record is ever needed. Names are UTF-8 (general purpose bit 11).
 */

// The same table messaging's face.ts builds for PNG chunks: the CRC-32 of ISO 3309.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** Continue a CRC-32 over `bytes`; start with 0. */
export function crc32(bytes: Uint8Array, crc = 0): number {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipEntry {
  path: string;
  /** The entry's bytes, read when its turn comes; null when they are gone by then, and the entry is left out. */
  open(): Promise<ReadableStream<Uint8Array> | null>;
}

const FLAGS = 0x0808; // bit 3: sizes in a data descriptor; bit 11: UTF-8 names.
const enc = new TextEncoder();

function dosTime(ms: number): { time: number; date: number } {
  const t = new Date(ms);
  return {
    time: (t.getUTCHours() << 11) | (t.getUTCMinutes() << 5) | Math.floor(t.getUTCSeconds() / 2),
    date: ((Math.max(1980, t.getUTCFullYear()) - 1980) << 9) | ((t.getUTCMonth() + 1) << 5) | t.getUTCDate(),
  };
}

/** The archive, written as it is read. `skipped` hears each entry whose bytes could not be read. */
export function zipStream(entries: ZipEntry[], at: number, skipped?: (path: string) => void): ReadableStream<Uint8Array> {
  const { time, date } = dosTime(at);
  const central: Uint8Array[] = [];
  let offset = 0;
  let index = 0;
  let count = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const push = (b: Uint8Array) => {
        controller.enqueue(b);
        offset += b.length;
      };
      while (index < entries.length) {
        const entry = entries[index++]!;
        const body = await entry.open();
        if (!body) {
          skipped?.(entry.path);
          continue;
        }
        const name = enc.encode(entry.path);
        const start = offset;
        const local = new Uint8Array(30 + name.length);
        const lv = new DataView(local.buffer);
        lv.setUint32(0, 0x04034b50, true);
        lv.setUint16(4, 20, true);
        lv.setUint16(6, FLAGS, true);
        lv.setUint16(8, 0, true);
        lv.setUint16(10, time, true);
        lv.setUint16(12, date, true);
        lv.setUint16(26, name.length, true);
        local.set(name, 30);
        push(local);
        let crc = 0;
        let size = 0;
        const reader = body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          crc = crc32(value, crc);
          size += value.length;
          push(value);
        }
        const desc = new Uint8Array(16);
        const dv = new DataView(desc.buffer);
        dv.setUint32(0, 0x08074b50, true);
        dv.setUint32(4, crc, true);
        dv.setUint32(8, size, true);
        dv.setUint32(12, size, true);
        push(desc);
        const head = new Uint8Array(46 + name.length);
        const cv = new DataView(head.buffer);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(8, FLAGS, true);
        cv.setUint16(10, 0, true);
        cv.setUint16(12, time, true);
        cv.setUint16(14, date, true);
        cv.setUint32(16, crc, true);
        cv.setUint32(20, size, true);
        cv.setUint32(24, size, true);
        cv.setUint16(28, name.length, true);
        cv.setUint32(42, start, true);
        head.set(name, 46);
        central.push(head);
        count++;
        return;
      }
      const dirStart = offset;
      for (const h of central) push(h);
      const end = new Uint8Array(22);
      const ev = new DataView(end.buffer);
      ev.setUint32(0, 0x06054b50, true);
      ev.setUint16(8, count, true);
      ev.setUint16(10, count, true);
      ev.setUint32(12, offset - dirStart, true);
      ev.setUint32(16, dirStart, true);
      push(end);
      controller.close();
    },
  });
}
