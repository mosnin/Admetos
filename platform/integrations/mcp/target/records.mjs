// Internal, offline child of records.py. Generate only the repository's
// pinned starter. No filesystem paths or executable text come from input.
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { scaffoldMcp } from "../../../packages/conformance/src/scaffold.ts";
import { composeMcpServices } from "../../../packages/conformance/src/mcp-services.ts";

const core = fileURLToPath(new URL("../../../packages/conformance/", import.meta.url));
const files = [
  "worker.mjs", "issuer.mjs", "product.mjs", "records.mjs",
  "migrations/0001_records.sql", "migrations/0002_redemptions.sql",
];
try {
  const source = readFileSync(0);
  if (source.length > 18 * 1024 * 1024) throw Error();
  const { issuer, registry, workers, review } = JSON.parse(source.toString("utf8"));
  const root = mkdtempSync(join(tmpdir(), "worker-target-"));
  const deps = join(root, "node_modules");
  mkdirSync(join(deps, "@admetos"), { recursive: true, mode: 0o700 });
  for (const name of ["@admetos/sdk", "zod"]) {
    symlinkSync(join(core, "node_modules", name), join(deps, name), "dir");
  }
  const generated = [];
  for (const [i, { app, origin }] of workers.entries()) {
    const path = join(root, "service-" + i);
    await scaffoldMcp(app, origin, path, { workerIssuer: issuer });
    const read = file => readFileSync(join(path, file), "utf8");
    // Only the trusted, freshly materialized template can execute here.
    const { definitions } = await import(pathToFileURL(join(path, "records.mjs")).href);
    const { manifest, listing } = definitions();
    if (manifest.id !== app || JSON.stringify(manifest) !== JSON.stringify(JSON.parse(read("admetos.app.json")))) throw Error();
    generated.push({ app, manifest, listing, files: Object.fromEntries(files.map(f => [f, read(f)])) });
  }
  const result = { generated };
  if (review !== null) {
    const reviews = generated.map(({ manifest, listing }) => ({ manifest, listing }));
    const combined = await composeMcpServices(review.pins, { registry, reviews });
    if (!combined.ok || combined.report.proposalId !== review.proposalId) throw Error();
    result.combined = combined.candidate;
    result.report = combined.report;
  }
  process.stdout.write(JSON.stringify(result));
} catch {
  process.exitCode = 1;
}
