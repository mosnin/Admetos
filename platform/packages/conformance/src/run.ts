import { open, readFile, stat } from "node:fs/promises";
import { compareAppContracts, MAX_CONTRACT_BYTES, readAppContract, type ContractChange } from "./review.js";
import { MANIFEST_WELL_KNOWN_PATH } from "@admetos/contracts";
import { checkManifest, fetchManifest, type ManifestResult } from "@admetos/sdk";

export const USAGE = `usage: admetos-conformance [<manifest>]
       admetos-conformance --compare <baseline> <candidate> [--json]

<manifest> is a file (default: admetos.app.json), an app origin such as
https://app.example (fetches ${MANIFEST_WELL_KNOWN_PATH}), or the full URL of a
manifest. Exits 0 when the manifest is valid, 1 when it is not, 2 when it
could not be read.

--compare reads two private local contract files. Exits 0 for unchanged
build declarations, 1 for any change, 2 for invalid or incomparable files.
This command never approves changes or reads a live installation.`;

export interface CliIo {
  out: (line: string) => void;
  err: (line: string) => void;
  fetch?: typeof fetch;
}

/** Where a manifest comes from: a file, an app origin, or a manifest URL. */
export async function loadManifest(target: string, doFetch: typeof fetch = fetch): Promise<ManifestResult> {
  if (!/^https?:\/\//i.test(target)) return checkManifest(JSON.parse(await readFile(target, "utf8")));
  const url = new URL(target);
  if (url.pathname === "/" && !url.search) return fetchManifest(url.origin, doFetch);
  const res = await doFetch(url, { redirect: "error", signal: AbortSignal.timeout(10000) });
  if (!res.ok) return { ok: false, problems: [`GET ${url.href} returned ${res.status}`] };
  return checkManifest(await res.json());
}

async function localContract(path: string) {
  if (!path || path.startsWith("-") || /^[a-z][\w+.-]*:\/\//i.test(path) || !(await stat(path)).isFile()) {
    throw new TypeError("Expected a local contract file");
  }
  const file = await open(path, "r");
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > MAX_CONTRACT_BYTES) throw new TypeError("Expected a bounded application contract");
    const bytes = new Uint8Array(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size) throw new TypeError("The contract changed during the read");
    return readAppContract(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, offset)));
  } finally {
    await file.close();
  }
}

function describe(change: ContractChange): string {
  switch (change.area) {
    case "manifest": return "manifest." + change.field + " " + change.kind;
    case "policy":
      return change.tool + " policy " + change.kind + " (" + change.fields.join(", ") + ")" +
        (change.pendingIfPinned ? " • pending if the baseline is pinned" : "");
    case "tool": return change.tool + " " + change.field + " " + change.kind;
    case "schema": return change.tool + " " + change.field + " • upgrade " + change.upgrade + " • rollback " + change.rollback;
  }
}

async function compare(args: string[], io: CliIo) {
  const json = args[3] === "--json";
  if (args.length !== (json ? 4 : 3)) { io.err(USAGE); return 2; }
  try {
    const report = await compareAppContracts(await localContract(args[1]!), await localContract(args[2]!));
    if (json) io.out(JSON.stringify(report));
    else {
      io.out(report.appId + " declarations " + report.status);
      for (const change of report.changes) io.out("  " + describe(change));
    }
    return report.status === "changed" ? 1 : 0;
  } catch {
    io.err("Could not compare the two local files. Use complete contract v1 builds of the same app.");
    return 2;
  }
}

/** The CLI without the process: returns the exit code. */
export async function runCli(args: string[], io: CliIo): Promise<number> {
  if (args[0] === "--compare") return compare(args, io);
  if (args.includes("-h") || args.includes("--help")) {
    io.out(USAGE);
    return 0;
  }
  const positional = args.filter((a) => !a.startsWith("-"));
  if (positional.length > 1 || positional.length !== args.length) {
    io.err(USAGE);
    return 2;
  }
  const target = positional[0] ?? "admetos.app.json";
  let result: ManifestResult;
  try {
    result = await loadManifest(target, io.fetch);
  } catch (e) {
    io.err(`err ${target}: ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
  if (result.ok) {
    io.out(`ok  ${result.manifest.id}: manifest valid`);
    return 0;
  }
  for (const p of result.problems) io.err(`err ${p}`);
  return 1;
}
