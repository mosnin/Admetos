// Run the actual gateway and a fresh installation of the client and contracts against local transports.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

assert(process.argv[2], "Pass the path to an installed packed consumer");
const resolveDir = resolve(process.argv[2]);
const work = await mkdtemp(join(tmpdir(), "admetos-discovery-"));
try {
  const outfile = join(work, "gateway.mjs");
  const { metafile } = await build({
    entryPoints: [fileURLToPath(new URL("../test/discovery.ts", import.meta.url))],
    bundle: true, format: "esm", target: "es2022", platform: "node", outfile, metafile: true,
    plugins: [{
      name: "packed-client",
      setup(builder) {
        builder.onResolve({ filter: /^@admetos\/(sdk|contracts)(\/|$)/ }, (args) => {
          if (args.pluginData === "packed") return;
          return builder.resolve(args.path, { resolveDir, kind: args.kind, pluginData: "packed" });
        });
      },
    }],
  });
  const inputs = Object.keys(metafile.inputs).map((path) => resolve(path));
  for (const file of ["sdk/dist/discovery.js", "sdk/dist/gateway.js", "contracts/dist/index.js"]) {
    assert(inputs.includes(join(resolveDir, "node_modules/@admetos", file)), file + " must come from the installed build");
  }
  const sources = fileURLToPath(new URL("../../packages/", import.meta.url));
  assert(!inputs.some((path) => path.startsWith(sources) && path.includes(sep + "src" + sep)));
  const { report } = await import(pathToFileURL(outfile).href);
  console.log(JSON.stringify(await report(), null, 2));
} finally {
  await rm(work, { recursive: true, force: true });
}
