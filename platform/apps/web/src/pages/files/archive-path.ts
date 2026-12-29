import { isValidName } from "../../lib/file-format";

// Paths accepted by the on-device viewers and extraction planner.
// A directory is represented with exactly one trailing slash.
export function safePath(path: string) {
  const parts = path.replace(/\/$/, "").split("/");
  return parts.length <= 31 && !/[\u202a-\u202e\u2066-\u2069]/u.test(path) && parts.every((p) => isValidName(p) && !p.includes(":"));
}

export function streamType(name: string) {
  if (/\.(tgz|tar\.gz)$/i.test(name)) return "TAR.GZ" as const;
  if (/\.gz$/i.test(name)) return "GZIP" as const;
  if (/\.tar$/i.test(name)) return "TAR" as const;
}

export const maxTar = 64 * 1024 * 1024;
export const maxGzip = 32 * 1024 * 1024;
export const maxArchiveMemory = 96 * 1024 * 1024;
export function streamLimit(name: string) {
  const type = streamType(name);
  return type === "TAR" ? maxTar : type ? maxGzip : undefined;
}

export class ArchiveProblem extends Error {}
