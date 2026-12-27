#!/usr/bin/env node
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { Slug, isReservedAppId } from "@admetos/contracts";

const help = `admetos-create <new-directory> [--id <app-id>] [--origin <https-origin>] [--packs <directory>]

Creates a private TypeScript app with a typed client, server, local test and discovery manifest.
The app id defaults to the directory name. The origin defaults to https://<app-id>.example.com.
Use --packs for a local directory containing this version of the three Admetos tarballs.
When it includes the developer kit's vendor directory, npm can also install offline.
This command never installs dependencies, changes an existing directory or registers an app.`;

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" },
      id: { type: "string" }, origin: { type: "string" }, packs: { type: "string" },
    },
  });
  const { version, dependencies } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as {
    version: string; dependencies: { zod: string };
  };
  if (values.version) { console.log(version); return; }
  if (values.help) { console.log(help); return; }
  if (positionals.length !== 1 || !positionals[0]) throw new Error(help);
  const root = resolve(positionals[0]);
  const id = values.id ?? basename(root);
  if (!Slug.safeParse(id).success || isReservedAppId(id, false)) throw new Error("Choose a non-reserved app id of 2–40 lowercase letters, digits and hyphens, starting with a letter.");
  const url = new URL(values.origin ?? "https://" + id + ".example.com");
  if (url.protocol !== "https:" || url.href !== url.origin + "/") throw new Error("Use an HTTPS origin without credentials, path, query or fragment.");
  const name = id.split("-").filter(Boolean).map((s) => s.charAt(0).toUpperCase() + s.slice(1)).join(" ");
  const tarball = async (file: string) => {
    if (!(await stat(file)).isFile()) throw new Error("Expected a package tarball");
    return "file:" + relative(root, file).split(sep).join("/");
  };
  const spec = (part: string) => values.packs === undefined ? version
    : tarball(resolve(values.packs, "admetos-" + part + "-" + version + ".tgz"));
  const vendor = values.packs && resolve(values.packs, "vendor");
  const offline = vendor && (await stat(vendor).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  }))?.isDirectory() ? vendor : undefined;
  const pkg = {
    name: id, private: true, type: "module", version: "0.0.0", engines: { node: ">=22" },
    scripts: {
      build: "tsc -p . && node manifest.mjs",
      dev: "npm run build && node dev.mjs",
      "test:owners": "npm run build && node owners.mjs",
      "test:ranges": "npm run build && node ranges.mjs",
      "demo:agent": "npm run build && node agent-demo.mjs",
      "demo:graph": "npm run build && node graph-demo.mjs",
      "demo:worker": "npm run build && node worker-demo.mjs",
      "demo:web": "npm run build && node web-demo.mjs",
      test: "npm run build && node dist/smoke.js && admetos-conformance dist/admetos-app.json",
    },
    dependencies: {
      "@admetos/contracts": await spec("contracts"), "@admetos/sdk": await spec("sdk"),
      ...(offline ? { jose: await tarball(join(offline, "jose.tgz")), zod: await tarball(join(offline, "zod.tgz")) } : { zod: dependencies.zod }),
    },
    devDependencies: {
      "@admetos/conformance": await spec("conformance"),
      typescript: offline ? await tarball(join(offline, "typescript.tgz")) : "5.9.3",
    },
  };
  const files = new Map<string, string>([
    ["package.json", JSON.stringify(pkg, null, 2) + "\n"],
    [".gitignore", "node_modules/\ndist/\n.admetos/\n.env\n.env.*\n.dev.vars*\n"],
  ]);
  for (const file of ["src/contract.ts", "src/server.ts", "src/owner.ts", "src/client.ts", "src/agent.ts", "src/graph.ts", "src/worker.ts", "src/web.ts", "src/local-web.ts", "src/smoke.ts", "src/local.ts", "dev.mjs", "manifest.mjs", "owners.mjs", "ranges.mjs", "agent-demo.mjs", "graph-demo.mjs", "worker-demo.mjs", "web-demo.mjs", "tsconfig.json", "README.md"]) {
    const text = await readFile(new URL("../templates/notes/" + file, import.meta.url), "utf8");
    files.set(file, text.replaceAll("https://fieldnotes.example.com", () => url.origin)
      .replaceAll('"fieldnotes"', () => JSON.stringify(id)).replaceAll("Field Notes", () => name));
  }
  // mkdir is the exclusive claim. No prior existence check or shell interpolation.
  await mkdir(root);
  await mkdir(join(root, "src"));
  for (const [path, text] of files) await writeFile(join(root, path), text, { flag: "wx" });
  console.log("Created " + name + ". Run npm install" + (offline ? " --offline" : "") + " and npm test inside the new directory.");
}

try {
  await main();
} catch (error) {
  const code = (error as NodeJS.ErrnoException).code;
  const reason = code === "EEXIST" ? "Choose a new directory. Existing files were left alone."
    : code === "ENOENT" ? "Check the parent directory and supplied local packages."
    : code === "ERR_INVALID_URL" ? "Specify a valid HTTPS origin."
    : error instanceof Error ? error.message : "Could not create the project.";
  console.error(reason);
  process.exitCode = 1;
}
