import { ArchiveProblem, maxTar, packedLimit, packedType, safePath } from "./archive-path";
import type { TarData, TarRequest } from "./tar-data";
import { tarIndex, type TarItem } from "./tar-index";

type Kind = NonNullable<ReturnType<typeof packedType>>;
type Decoder = {
  memory: WebAssembly.Memory;
  _initialize(): void;
  reserve(length: number): number;
  start(kind: number, maximum: number): number;
  next(): number;
  path(): number;
  buffer(): number;
  pull(): number;
  finish(): number;
};

const bad = "This archive is incomplete or uses an unsupported format. Download the original to open it in a compatible app.";
const large = "Open up to 24 MiB compressed, 64 MiB expanded, 10,000 entries and 96 MiB across nested archives.";
const invalidPath = "This archive contains an unsafe or unsupported path. Check the original on your device.";
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const blockSize = 64 * 1024;
const protectedArchive = "Protected archives require a compatible app on your device.";

function check(result: number) {
  if (result < 0) throw new ArchiveProblem(result === -3 ? large : result === -2 ? protectedArchive : bad);
  return result;
}
function kindOf(type: Kind, data: Uint8Array) {
  const starts = (...signature: number[]) => signature.every((b, i) => b === data[i]);
  if (type === "7Z" && starts(0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c)) return 1;
  if (type === "RAR" && starts(0x52, 0x61, 0x72, 0x21, 0x1a, 0x07)) {
    if (data[6] === 0) return 2;
    if (data[6] === 1 && data[7] === 0) return 3;
  }
  if ((type === "BZIP2" || type === "TAR.BZ2") && starts(0x42, 0x5a, 0x68)) return 4;
  if ((type === "XZ" || type === "TAR.XZ") && starts(0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00)) return 5;
  throw new ArchiveProblem(bad);
}

// Only the shipped decoder is compiled. A fresh instance per request has
// no handles, host environment, disk, network, callbacks or output streams.
function decoder(module: WebAssembly.Module) {
  const badDescriptor = () => 8;
  const wasi = {
    fd_prestat_get: badDescriptor,
    fd_prestat_dir_name: badDescriptor,
    fd_close: badDescriptor,
    fd_write: badDescriptor,
    fd_seek: badDescriptor,
    environ_get: () => 0,
    environ_sizes_get: (count: number, length: number) => {
      const view = new DataView(machine.memory.buffer);
      view.setUint32(count, 0, true);
      view.setUint32(length, 0, true);
      return 0;
    },
    proc_exit: () => {
      throw new ArchiveProblem(bad);
    },
  };
  const machine: Decoder = new WebAssembly.Instance(module, { wasi_snapshot_preview1: wasi }).exports as unknown as Decoder;
  machine._initialize();
  return machine;
}

function validName(path: string) {
  if (!safePath(path) || path.split("/").some((level) => level.trim() !== level)) throw new ArchiveProblem(invalidPath);
  return path;
}
function getPath(machine: Decoder, directory: boolean) {
  const addr = machine.path();
  const bytes = machine.memory.buffer;
  if (!addr || addr >= bytes.byteLength) throw new ArchiveProblem(invalidPath);
  const field = new Uint8Array(bytes, addr, Math.min(4097, bytes.byteLength - addr));
  const end = field.indexOf(0);
  if (end <= 0) throw new ArchiveProblem(invalidPath);
  let path: string;
  try {
    path = utf8.decode(field.subarray(0, end));
  } catch {
    throw new ArchiveProblem(invalidPath);
  }
  if (directory && !path.endsWith("/")) path += "/";
  if (!directory && path.endsWith("/")) throw new ArchiveProblem(invalidPath);
  return validName(path);
}

export function unpackData(module: WebAssembly.Module, request: TarRequest): TarData {
  const type = packedType(request.name);
  if (!type) throw new ArchiveProblem(bad);
  const data = new Uint8Array(request.bytes);
  const maximum = Math.min(request.remaining, maxTar);
  if (data.length > packedLimit || maximum < 0 || !Number.isSafeInteger(maximum)) throw new ArchiveProblem(large);
  const mode = kindOf(type, data);
  const stream = mode >= 4;
  const machine = decoder(module);
  const address = machine.reserve(data.length);
  if (!address) throw new ArchiveProblem(large);
  new Uint8Array(machine.memory.buffer, address, data.length).set(data);
  check(machine.start(mode, maximum));
  const blocks: Uint8Array[] = [];
  const items: TarItem[] = [];
  let size = 0;
  while (true) {
    const kind = check(machine.next());
    if (kind === 0) break;
    if (kind > 5 || (stream && items.length)) throw new ArchiveProblem(bad);
    if (items.length >= 10000) throw new ArchiveProblem(large);
    const filename = stream ? validName(request.name.replace(/\.(?:xz|bz2)$/i, "") || "Contents") : getPath(machine, kind === 2);
    const offset = size;
    while (true) {
      const length = check(machine.pull());
      if (!length) break;
      if (kind !== 1 || length > blockSize || size + length > maximum) throw new ArchiveProblem(large);
      // A WASM allocation can replace the old ArrayBuffer. Never hold a
      // borrowed view across calls or pass a decoder buffer to a viewer.
      const part = new Uint8Array(machine.memory.buffer, machine.buffer(), length);
      let at = 0;
      while (at < length) {
        const position = size % blockSize;
        if (position === 0) blocks.push(new Uint8Array(blockSize));
        const n = Math.min(length - at, blockSize - position);
        blocks[blocks.length - 1]!.set(part.subarray(at, at + n), position);
        at += n;
        size += n;
      }
    }
    items.push({
      filename,
      directory: kind === 2,
      offset,
      size: size - offset,
      issue: kind === 3 ? "Symbolic link" : kind === 4 ? "Hard link" : kind === 5 ? "Special file" : undefined,
    });
  }
  check(machine.finish());
  const bytes = new Uint8Array(size);
  blocks.forEach((part, i) => bytes.set(part.subarray(0, size - i * blockSize), i * blockSize));
  return { bytes: bytes.buffer, items: type === "TAR.BZ2" || type === "TAR.XZ" ? tarIndex(bytes) : items };
}
