import { open, stat } from "node:fs/promises";
import { compareAppContracts, MAX_CONTRACT_BYTES, readAppContract, reviewCatalog, reviewManifestRoutes, type ContractChange } from "./review.js";
import { MANIFEST_WELL_KNOWN_PATH } from "@admetos/contracts";
import {
  MANIFEST_DOCUMENT_BYTES, fetchManifest, fetchManifestAt, readManifest, type ManifestResult,
} from "@admetos/sdk/manifest";
import { manifestFetch } from "./node-manifest.js";

export const USAGE = `usage: admetos-conformance [<manifest>]
       admetos-conformance --compare <baseline> <candidate> [--json]
       admetos-conformance --compare-routes <baseline-manifest> <candidate-manifest> [--json]
       admetos-conformance --review-catalog <manifest> <listing> [<candidate>] [--inventory] [--json]

<manifest> is a file (default: admetos.app.json), an app origin such as
https://app.example (fetches ${MANIFEST_WELL_KNOWN_PATH}), or the full URL of a
manifest. Exits 0 when the manifest is valid, 1 when it is not, 2 when it
could not be read.

--compare reads two private local contract files. Exits 0 for unchanged
build declarations, 1 for any change, 2 for invalid or incomparable files.
This command never approves changes or reads a live installation.

--compare-routes reads two local v1 manifests for the same app. Exits 0 for
unchanged routes, 1 for any route change, 2 for invalid or incomparable files.
Review grants, handlers and policy independently.

--review-catalog reads local manifest and tools/list JSON files. An optional
SDK contract adds a comparison. Use --inventory only for a complete product
inventory. Exits 0 when a report was produced, 2 for invalid input. A report
is for review and cannot approve an upgrade.`;

export interface CliIo {
  out: (line: string) => void;
  err: (line: string) => void;
  fetch?: typeof fetch;
}

/** Where a manifest comes from: a file, an app origin, or a manifest URL. */
export async function loadManifest(target: string, doFetch: typeof fetch = manifestFetch): Promise<ManifestResult> {
  if (!/^https?:\/\//i.test(target)) return readManifest(await localText(target, MANIFEST_DOCUMENT_BYTES));
  const url = new URL(target);
  return url.pathname === "/" ? fetchManifest(target, doFetch) : fetchManifestAt(target, doFetch);
}

async function localText(path: string, limit = MAX_CONTRACT_BYTES) {
  if (!path || path.startsWith("-") || /^[a-z][\w+.-]*:\/\//i.test(path) || !(await stat(path)).isFile()) {
    throw new TypeError("Expected a local contract file");
  }
  const file = await open(path, "r");
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > limit) throw new TypeError("Expected a bounded application contract");
    const bytes = new Uint8Array(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size) throw new TypeError("The contract changed during the read");
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, offset));
  } finally {
    await file.close();
  }
}

async function localContract(path: string) {
  return readAppContract(await localText(path));
}

// Existing products can format JSON differently. After parsing, compare
// member counts across every object with the number of separators outside
// strings. Even two differently escaped spellings of one key count twice.
async function localJson(path: string): Promise<unknown> {
  const text = await localText(path);
  let fields = 0, quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted && c === "\\") i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted && c === ":") fields++;
  }
  const value: unknown = JSON.parse(text, (_key, v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) fields -= Object.keys(v).length;
    return v;
  });
  if (fields) throw new TypeError("Duplicate JSON member");
  return value;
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

async function catalog(args: string[], io: CliIo) {
  const flags = args.filter(k => k.startsWith("-"));
  const paths = args.filter(k => !k.startsWith("-"));
  if (paths.length < 2 || paths.length > 3 || new Set(flags).size !== flags.length ||
      flags.some(k => k !== "--json" && k !== "--inventory")) {
    io.err(USAGE);
    return 2;
  }
  try {
    const report = await reviewCatalog({
      manifest: await localJson(paths[0]!), listing: await localJson(paths[1]!),
      coverage: flags.includes("--inventory") ? "inventory" : "view",
    }, paths.length === 3 ? await localContract(paths[2]!) : undefined);
    if (flags.includes("--json")) io.out(JSON.stringify(report));
    else {
      io.out(report.appId + " catalog • " + report.coverage);
      for (const change of report.candidate?.declarationChanges ?? []) io.out("  " + describe(change));
      for (const row of report.tools) {
        const fields: string[] = [row.tool, row.observation, row.declared ? "declared" : "undeclared"];
        if (row.needs.length) fields.push("review " + row.needs.join(", "));
        const target = row.candidate;
        if (target?.present) {
          fields.push("description " + target.description, "annotations " + target.annotations, "scopes " + target.scopes);
          for (const key of ["input", "output"] as const) {
            const info = target[key];
            fields.push(key + " " + info.schema + " (upgrade " + info.upgrade + ", rollback " + info.rollback + ")");
          }
        } else if (target) fields.push("absent from candidate");
        io.out("  " + fields.join(" • "));
      }
      io.out("Check manually • " + report.manual.join(", "));
    }
    return 0;
  } catch {
    io.err("Could not review the local manifest, complete list result and optional SDK contract.");
    return 2;
  }
}

async function routes(args: string[], io: CliIo) {
  const json = args[3] === "--json";
  if (args.length !== (json ? 4 : 3)) { io.err(USAGE); return 2; }
  try {
    const report = await reviewManifestRoutes(
      await localText(args[1]!, MANIFEST_DOCUMENT_BYTES),
      await localText(args[2]!, MANIFEST_DOCUMENT_BYTES),
    );
    if (json) io.out(JSON.stringify(report));
    else {
      io.out(report.appId + " routes " + report.status);
      for (const row of report.changes) {
        const counts = row.reorderedOnly ? "reordered" : "-" + row.removed + " +" + row.added;
        io.out("  " + row.field + " " + counts + (row.authoritiesChanged ? " • authorities changed" : ""));
      }
    }
    return report.status === "changed" ? 1 : 0;
  } catch {
    io.err("Could not compare the routes. Use complete local v1 manifests of the same app.");
    return 2;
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
  if (args[0] === "--compare-routes") return routes(args, io);
  if (args[0] === "--compare") return compare(args, io);
  if (args[0] === "--review-catalog") return catalog(args.slice(1), io);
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
  } catch {
    io.err("err Could not read a complete UTF-8 manifest. Use a local file or a public HTTPS URL, up to 64 KiB.");
    return 2;
  }
  if (result.ok) {
    io.out(`ok  ${result.manifest.id}: manifest valid`);
    return 0;
  }
  const remote = /^https?:\/\//i.test(target);
  for (const p of result.problems.slice(0, 100)) {
    // A remote document can supply arbitrary property names and messages.
    if (remote && !/^Manifest request returned [0-9]{3}$/.test(p)) {
      io.err("err Invalid remote manifest. Review a local copy for field diagnostics.");
      break;
    }
    io.err("err " + p.replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, "?").slice(0, 512));
  }
  return 1;
}
