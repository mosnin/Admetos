import { ArchiveProblem, maxTar, safePath } from "./archive-path";

export type TarItem = {
  filename: string;
  directory: boolean;
  offset: number;
  size: number;
  issue?: "Symbolic link" | "Hard link" | "Special file";
};
const block = 512;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const malformed = "This TAR is incomplete or has an invalid header. Download a fresh copy to continue.";
const unsupported = "This TAR uses unsupported paths, names or extensions. Download it to open with a compatible app.";
const tooMany = "This TAR exceeds 10,000 entries or the directory metadata limit.";
function requireValue(value: unknown, message = malformed): asserts value {
  if (!value) throw new ArchiveProblem(message);
}
function empty(data: Uint8Array, start: number, end: number) {
  for (let i = start; i < end; i++) if (data[i] !== 0) return false;
  return true;
}
function string(data: Uint8Array, at: number, length: number) {
  const field = data.subarray(at, at + length);
  const end = field.indexOf(0);
  return decoder.decode(end < 0 ? field : field.subarray(0, end));
}
function octal(bytes: Uint8Array, offset: number, count: number, allowEmpty = false) {
  // Reject base-256 numbers and partially parsed strings. These sizes
  // exceed the limits of the in-memory reader or make the next offset ambiguous.
  const value = decoder.decode(bytes.subarray(offset, offset + count));
  requireValue(/^ *[0-7]+[ \0]*$/.test(value) || (allowEmpty && /^[ \0]+$/.test(value)));
  return parseInt(value, 8) || 0;
}
type Extra = { path?: string; size?: number; link?: boolean };
function pax(data: Uint8Array, global: boolean): Extra {
  const extra: Extra = {};
  for (let i = 0; i < data.length;) {
    // POSIX record lengths include the decimal length, space, key,
    // equals sign, UTF-8 value and newline. Count bytes before decoding.
    let space = i;
    while (space < i + 8 && data[space]! >= 48 && data[space]! <= 57) space++;
    requireValue(space > i && data[space] === 32);
    const n = Number(decoder.decode(data.subarray(i, space)));
    const end = i + n;
    requireValue(end <= data.length && end >= space + 4 && data[end - 1] === 10);
    const line = decoder.decode(data.subarray(space + 1, end - 1));
    const eq = line.indexOf("=");
    requireValue(eq > 0 && !line.includes("\0"));
    const key = line.slice(0, eq),
      value = line.slice(eq + 1);
    if (key === "path") {
      requireValue(!global && !extra.path && value, unsupported);
      extra.path = value;
    } else if (key === "linkpath") {
      requireValue(!global && !extra.link && value, unsupported);
      extra.link = true;
    } else if (key === "size") {
      requireValue(!global && extra.size === undefined && /^\d{1,10}$/.test(value), unsupported);
      extra.size = Number(value);
    } else if (
      /sparse/i.test(key) ||
      key === "SCHILY.realsize" ||
      key === "SCHILY.filetype" ||
      key === "SUN.holesdata" ||
      (key === "hdrcharset" && value !== "ISO-IR 10646 2000 UTF-8")
    )
      throw new ArchiveProblem(unsupported);
    i = end;
  }
  return extra;
}

export function checkTarPath(name: string) {
  requireValue(name.length <= 8192 && safePath(name) && name.split("/").every((p) => p.trim() === p), unsupported);
}

// Read only contiguous regular files. Do not materialize modes, owners,
// links, devices or extended attributes in Files. Keep blocked entries
// visible so extracting a folder can never silently omit its contents.
export function tarIndex(data: Uint8Array) {
  requireValue(data.length <= maxTar && data.length >= 2 * block && data.length % block === 0);
  const items: TarItem[] = [];
  let at = 0,
    metadata = 0,
    names = 0,
    count = 0;
  let expected: Extra | undefined;
  while (at + block <= data.length) {
    if (empty(data, at, at + block)) {
      requireValue(!expected && at + 2 * block <= data.length && empty(data, at + block, data.length));
      return items;
    }
    requireValue(++count <= 30000, tooMany);
    const header = data.subarray(at, at + block);
    let sum = 0;
    for (let i = 0; i < block; i++) sum += i >= 148 && i < 156 ? 32 : header[i]!;
    requireValue(sum === octal(header, 148, 8), "TAR header checksum failed. Download a fresh copy before opening this archive.");
    const magic = string(header, 257, 6);
    requireValue(magic === "ustar" || magic === "ustar " || !magic, unsupported);
    // An extended UTF-8 name can be truncated mid-character in the legacy
    // fallback field. Only decode the name used for this entry.
    const raw = expected?.path ? "" : string(header, 0, 100),
      prefix = !expected?.path && magic === "ustar" ? string(header, 345, 155) : "";
    const type = String.fromCharCode(header[156] || 48);
    const size = octal(header, 124, 12, true);
    const offset = at + block;
    at = offset + Math.ceil(size / block) * block;
    requireValue(at <= data.length && empty(data, offset + size, at));
    if (["x", "g", "L", "K"].includes(type)) {
      requireValue(size > 0 && size <= 65536 && (metadata += size) <= 4 * 1024 * 1024, tooMany);
      const payload = data.subarray(offset, offset + size);
      if (type === "g") {
        requireValue(!expected, unsupported);
        pax(payload, true);
      } else if (type === "x") {
        requireValue(!expected, unsupported);
        expected = pax(payload, false);
      } else {
        // GNU long names are terminated by one NUL. Long link targets
        // are never followed, even when they point to a regular file.
        requireValue(size <= 8193 && payload.indexOf(0) === size - 1, unsupported);
        expected ??= {};
        if (type === "L") {
          requireValue(!expected.path && size > 1, unsupported);
          expected.path = decoder.decode(payload.subarray(0, size - 1));
        } else {
          requireValue(!expected.link, unsupported);
          expected.link = true;
        }
      }
      continue;
    }
    requireValue("01234567".includes(type), unsupported);
    const link = type === "1" || type === "2";
    requireValue((!expected?.link || link) && (expected?.size === undefined || expected.size === size), unsupported);
    let filename = expected?.path ?? (prefix ? prefix + "/" : "") + raw;
    expected = undefined;
    const directory = type === "5" || (type === "0" && filename.endsWith("/"));
    requireValue(!directory || !size);
    requireValue(!link || !size);
    requireValue((names += filename.length) <= 1048576 && items.length < 10000, tooMany);
    if (directory && (filename === "." || filename === "./")) continue;
    if (filename.startsWith("./")) filename = filename.slice(2);
    if (directory && !filename.endsWith("/")) filename += "/";
    requireValue(directory || !filename.endsWith("/"), unsupported);
    checkTarPath(filename);
    items.push({
      filename,
      directory,
      offset,
      size,
      issue: directory || type === "0" ? undefined : type === "1" ? "Hard link" : type === "2" ? "Symbolic link" : "Special file",
    });
  }
  throw new ArchiveProblem(malformed);
}
