// Shared by the two local operator commands. Product IDs can only select
// a fixed filename under an operator-supplied directory.
import { constants } from "node:fs";
import { lstat, open, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { MAX_FILE, digest, ensure, readSingle, valid } from "./private-guides.mjs";

// Only a fixed, explicit file. Refuse changed length, reparse through a
// closed shape and compare all bytes, including key order and final LF.
export async function load(file, limit, expected) {
  ensure(typeof file === "string" && file && digest(expected));
  const path = resolve(file);
  const info = await lstat(path);
  ensure(info.isFile() && info.nlink === 1 && info.size > 0 && info.size <= limit && await realpath(path) === path);
  const fd = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await fd.stat();
    ensure(stat.isFile() && stat.nlink === 1 && stat.dev === info.dev && stat.ino === info.ino && stat.size === info.size);
    const bytes = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await fd.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    ensure(offset === info.size);
    return bytes.subarray(0, offset);
  } finally {
    await fd.close();
  }
}

export async function savePrivate(file, bytes) {
  const path = resolve(file);
  const parent = dirname(path);
  ensure(await realpath(parent) === parent);
  await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
}

export function guidePins(values, limit) {
  ensure(Array.isArray(values) && values.length && values.length <= limit);
  const approved = new Map();
  for (const value of values) {
    const [app, expected, ...extra] = value.split("=");
    ensure(!extra.length && valid(app) && digest(expected) && !approved.has(app));
    approved.set(app, expected);
  }
  return approved;
}

export async function sourceGuide(source, app, expected) {
  ensure(valid(app));
  const bytes = await load(join(source, app + ".guide.json"), MAX_FILE, expected);
  return readSingle(bytes, expected, app);
}
