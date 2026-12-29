import { mkdir, opendir, realpath, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { localBytes } from "./mcp-files.js";
import {
  controlFiles, invalid, measureOwner, ownerInputs, OwnerIssue, packageOwner, snapshotFiles, type FileSet,
} from "./mcp-owner.js";
import type { CliIo } from "./run.js";

type Limits = Readonly<Record<string, number>>;
async function exactFiles(path: string, limits: Limits) {
  if (await realpath(path) !== path) throw Error();
  const expected = new Set(Object.keys(limits));
  for await (const file of await opendir(path)) {
    if (!file.isFile() || !expected.delete(file.name)) throw Error();
  }
  if (expected.size) throw Error();
}

async function read(path: string, limits: Limits) {
  await exactFiles(path, limits);
  const data: Record<string, Buffer> = {};
  for (const [name, size] of Object.entries(limits)) data[name] = await localBytes(resolve(path, name), size, true);
  return data;
}

async function verify(path: string, limits: Limits, bytes: FileSet) {
  await exactFiles(path, limits);
  for (const [name, size] of Object.entries(limits)) {
    const copy = await localBytes(resolve(path, name), size, true);
    if (!copy.equals(bytes[name]!)) invalid("The owner materials or snapshot changed.");
  }
  await exactFiles(path, limits);
}

export async function ownerPackage(args: string[], io: CliIo, usage: string) {
  const measure = args.length === 6;
  const checking = args[8] === "--check";
  const flags = ["--package-mcp-worker", "--expect", "--materials"];
  if (!measure) flags.push("--controls", ...(checking ? ["--check", "--artifact"] : ["--out"]));
  if (args.length !== flags.length * 2 || flags.some((flag, i) =>
    args[2 * i] !== flag || !args[2 * i + 1] || args[2 * i + 1]!.startsWith("-"))) {
    io.err(usage);
    return 2;
  }
  try {
    const request = resolve(args[1]!);
    const materials = resolve(args[5]!);
    const requestBytes = await localBytes(request, 16384, true);
    const source = await read(materials, ownerInputs);
    const measured = await measureOwner(requestBytes, args[3]!, source);
    const unchanged = async () => {
      if (!(await localBytes(request, 16384, true)).equals(requestBytes)) throw Error();
      await verify(materials, ownerInputs, source);
    };
    if (measure) {
      await unchanged();
      io.out(JSON.stringify(measured.report, null, 2));
      return 0;
    }

    const controls = resolve(args[7]!);
    const records = await read(controls, controlFiles);
    const result = await packageOwner(measured, records);
    const { "build.json": _, ...publicFiles } = source;
    const snapshot = { ...publicFiles, "service.json": result.bytes };
    const path = resolve(args[9]!);
    if (checking) {
      if (args[11] !== result.report.artifactId) invalid("Reproduce the independently recorded artifact pin.");
    } else {
      const parent = dirname(path);
      if (await realpath(parent) !== parent ||
          [materials, controls].some(dir => path === dir || path.startsWith(dir + sep))) throw Error();
    }
    await unchanged();
    await verify(controls, controlFiles, records);
    if (!checking) {
      await mkdir(path, { mode: 0o700 });
      // Write the deployment descriptor last. An incomplete set is
      // ineligible for admission. Never delete an existing path.
      for (const [file, bytes] of Object.entries(snapshot)) {
        await writeFile(resolve(path, file), bytes, { flag: "wx", mode: 0o600 });
      }
    }
    await verify(path, snapshotFiles, snapshot);
    io.out(JSON.stringify({ ...result.report, reproduced: checking, written: !checking }, null, 2));
    return 0;
  } catch (error) {
    if (error instanceof OwnerIssue) {
      io.err(error.message);
      return 1;
    }
    io.err("Check the private request, exact material and control files, and a separate physical output location.");
    return 2;
  }
}
