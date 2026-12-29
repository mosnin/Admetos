const valid = (width: number, height: number, maxPixels: number) =>
  width > 0 && height > 0 && width <= 16384 && height <= 16384 && width * height <= maxPixels;

// Check size before assigning a blob URL. Never infer an image type
// just from the ZIP entry name, and never interpret XML or HTML as art.
export function raster(bytes: Uint8Array, png: boolean, maxPixels = 32_000_000) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (png)
    return (
      bytes.length >= 33 &&
      data.getUint32(0) === 0x89504e47 &&
      data.getUint32(4) === 0x0d0a1a0a &&
      data.getUint32(8) === 13 &&
      data.getUint32(12) === 0x49484452 &&
      valid(data.getUint32(16), data.getUint32(20), maxPixels)
    );
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  let at = 2;
  while (at + 4 <= bytes.length && at < 1024 ** 2) {
    if (bytes[at++] !== 0xff) return false;
    while (bytes[at] === 0xff) at++;
    const marker = bytes[at++];
    if (at + 2 > bytes.length || marker === 0xda || marker === 0xd9) return false;
    const len = data.getUint16(at);
    if (len < 2 || at + len > bytes.length) return false;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2)
      return len >= 8 && valid(data.getUint16(at + 5), data.getUint16(at + 3), maxPixels);
    at += len;
  }
  return false;
}
