import { readFile } from "node:fs/promises";
import { MANIFEST_WELL_KNOWN_PATH } from "@admetos/contracts";
import { checkManifest, fetchManifest, type ManifestResult } from "@admetos/sdk";

export const USAGE = `usage: admetos-conformance [<manifest>]

<manifest> is a file (default: admetos.app.json), an app origin such as
https://app.example (fetches ${MANIFEST_WELL_KNOWN_PATH}), or the full URL of a
manifest. Exits 0 when the manifest is valid, 1 when it is not, 2 when it
could not be read.`;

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

/** The CLI without the process: returns the exit code. */
export async function runCli(args: string[], io: CliIo): Promise<number> {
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
