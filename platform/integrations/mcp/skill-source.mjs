// Common byte and front matter checks for both local installation and
// gateway resources. Only the release selects a source filename.
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { checksum } from "./guide-registry.mjs";

const limit = 16 * 1024;
const invalid = () => Error("Expected a regular SKILL.md file of at most 16 KiB");

// Do not follow the final link or allocate using a changing file length.
// The checkout and the output directory still require trusted ownership.
export async function readSkillBytes(file, exact = false) {
  const initial = await lstat(file);
  const valid = entry => entry.isFile() && entry.size > 0 && entry.size <= limit &&
    (!exact || (entry.nlink === 1 && (process.platform === "win32" || !(entry.mode & 0o022))));
  if (!valid(initial)) throw invalid();
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    if (!valid(info) || info.dev !== initial.dev || info.ino !== initial.ino || info.size !== initial.size) throw invalid();
    const bytes = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const result = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!result.bytesRead) break;
      offset += result.bytesRead;
    }
    if (offset !== info.size) throw invalid();
    return bytes.subarray(0, offset);
  } finally { await handle.close(); }
}

export async function skillSource(group, name) {
  if (!["skills", "products", "engineering", "agents", "practice"].includes(group) ||
      !/^admetos-(?:app-)?[a-z][a-z0-9-]{1,44}$/.test(name)) throw Error("Invalid guide name");
  const folder = group === "practice" ? "./practice" : "./" + group + "/" + name;
  const bytes = await readSkillBytes(new URL(folder + "/SKILL.md", import.meta.url));
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const meta = /^---\nname: ([^\n]+)\ndescription: ([^\n]+)\n---\n\n# ([^\n]+)\n/.exec(text);
  // Only two plain strings. No arbitrary front matter or tool grants.
  if (!meta || !text.endsWith("\n") || text.includes("\r") || text.includes("\0") ||
      meta[1] !== name || !/^[A-Z][A-Za-z0-9, .'()-]{1,510}\.$/.test(meta[2]) || meta[3].length > 128 ||
      !Buffer.from(text).equals(bytes)) throw Error("Check front matter and heading for " + name);
  const digest = "sha256:" + await checksum(bytes);
  return { name, title: meta[3], description: meta[2], size: bytes.length, digest, text };
}
