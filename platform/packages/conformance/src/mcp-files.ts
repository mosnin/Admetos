import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { resolve } from "node:path";
export { distinctJson } from "./mcp-json.js";

export async function localBytes(file: string, limit: number, isolated = false) {
  if (isolated && resolve(file) !== await realpath(file)) throw new Error();
  const f = await open(file, isolated ? constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK : "r");
  try {
    const info = await f.stat();
    if (!info.isFile() || (isolated && info.nlink !== 1) || info.size < 2 || info.size > limit) throw new Error();
    const data = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < data.byteLength) {
      const { bytesRead } = await f.read(data, offset, data.byteLength - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size) throw new Error();
    return data.subarray(0, offset);
  } finally {
    await f.close();
  }
}
