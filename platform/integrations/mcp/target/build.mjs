// Internal child of build.py in the freshly reconstructed tree. Compile
// locally with no application secrets. Retain only CycloneDX on stdout.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { confirmMaterials, workerMaterials } from "../../../e2e/workerd/components.mjs";

const platform = fileURLToPath(new URL("../../../", import.meta.url));
const resolve = createRequire(join(platform, "e2e/package.json")).resolve;
const manifest = resolve("wrangler/package.json");
const compiler = JSON.parse(readFileSync(manifest)).version;
const wrangler = join(dirname(manifest), "bin/wrangler.js");
const [bundles, targetId, ...apps] = process.argv.slice(2);

for (const app of apps) {
  if (!/^[a-z][a-z0-9-]*$/.test(app)) throw Error("Unexpected local application");
  const step = spawnSync(process.execPath, [
    wrangler, "deploy", "--dry-run", "--env", "", "--outdir", join(bundles, app),
    "--metafile", join(bundles, app + ".json"),
  ], {
    cwd: join(platform, "apps", app), timeout: 90_000, stdio: "pipe", maxBuffer: 2 * 1024 * 1024,
  });
  if (step.error || step.status !== 0) throw Error("Local bundle failed");
}
const measure = () => workerMaterials({ apps, bundles, platform, compiler, targetId });
const first = measure();
confirmMaterials(first, measure());
process.stdout.write(first.json);
