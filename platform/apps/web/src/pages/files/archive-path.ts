import { isValidName } from "../../lib/file-format";

// Paths accepted by the on-device viewers and extraction planner.
// A directory is represented with exactly one trailing slash.
export function safePath(path: string) {
  const parts = path.replace(/\/$/, "").split("/");
  return parts.length <= 31 && !/[\u202a-\u202e\u2066-\u2069]/u.test(path) && parts.every((p) => isValidName(p) && !p.includes(":"));
}

export function packedType(name: string) {
  if (/\.7z$/i.test(name)) return "7Z" as const;
  if (/\.rar$/i.test(name)) return "RAR" as const;
  if (/\.(txz|tar\.xz)$/i.test(name)) return "TAR.XZ" as const;
  if (/\.(tbz2?|tar\.bz2)$/i.test(name)) return "TAR.BZ2" as const;
  if (/\.xz$/i.test(name)) return "XZ" as const;
  if (/\.bz2$/i.test(name)) return "BZIP2" as const;
}
export const packedLimit = 24 * 1024 * 1024;
export function streamType(name: string) {
  if (/\.(tgz|tar\.gz)$/i.test(name)) return "TAR.GZ" as const;
  if (/\.gz$/i.test(name)) return "GZIP" as const;
  if (/\.tar$/i.test(name)) return "TAR" as const;
  return packedType(name);
}

export const maxTar = 64 * 1024 * 1024;
export const maxGzip = 32 * 1024 * 1024;
export const maxArchiveMemory = 96 * 1024 * 1024;
export function streamLimit(name: string) {
  if (packedType(name)) return packedLimit;
  const type = streamType(name);
  return type === "TAR" ? maxTar : type ? maxGzip : undefined;
}

export class ArchiveProblem extends Error {}
