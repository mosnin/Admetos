#!/usr/bin/env node
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { createViteServer } from "vitest/node";

const source = fileURLToPath(new URL("./", import.meta.url));
const root = resolve(source, "../../..");
const read = async path => (await readFile(join(root, path), "utf8")).replace(/\r\n/g, "\n");
const digest = content => createHash("sha256").update(content).digest("hex");

async function snapshot() {
  // Load the same workspace sources as the conformance suite. No port,
  // watchers, user config, dependency downloads or client code generation.
  const vite = await createViteServer({
    root, configFile: false, envFile: false, logLevel: "silent",
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] }, ssr: { noExternal: [/^@admetos\//] },
  });
  try {
    const { practiceData } = await vite.ssrLoadModule("/e2e/test/mcp-practice-data.ts");
    return await practiceData(JSON.parse(await read("apps/mcp/definitions.json")),
      JSON.parse(await read("integrations/mcp/discovery.lock.json")));
  } finally {
    await vite.close();
  }
}

export async function compile() {
  const data = await snapshot();
  const { outputFiles, metafile } = await build({
    entryPoints: [join(source, "host.mjs")], absWorkingDir: root, target: "node22",
    platform: "node", format: "esm", bundle: true, minify: true, write: false, metafile: true,
    logLevel: "silent", charset: "utf8", define: { __ADMETOS_PRACTICE_JSON__: JSON.stringify(JSON.stringify(data)) },
  });
  const [output] = Object.values(metafile.outputs);
  const builtins = new Set(["node:async_hooks", "node:events", "node:util"]);
  if (outputFiles.length !== 1 || output.imports.some(i => !i.external || !builtins.has(i.path))) {
    throw Error("Unexpected practice runtime dependency");
  }
  const zod = JSON.parse(await read("node_modules/zod/package.json"));
  const modules = Object.entries(output.inputs).filter(([, v]) => v.bytesInOutput > 0).map(([name]) => name);
  if (zod.license !== "MIT" || modules.some(name =>
    name.includes("node_modules/") ? !name.split("node_modules/").at(-1).startsWith("zod/") :
      !/^(apps\/mcp\/src|packages\/(contracts|sdk)\/src|integrations\/mcp\/(practice|runtime))\//.test(name))) {
    throw Error("Review bundled source and licensing");
  }
  const report = {
    format: "admetos.mcp-practice/v1", offline: true,
    products: data.products.map(({ product, release }) => ({ id: product.id, tools: product.tools.length, release })),
  };
  const files = new Map([
    ["admetos-practice.mjs", outputFiles[0].text],
    ["snapshot.json", JSON.stringify(report, null, 2) + "\n"],
    ["README.md", await read("integrations/mcp/practice/README.md")],
    ["SKILL.md", await read("integrations/mcp/practice/SKILL.md")],
    ["NOTICES.txt", ["Admetos SDK and contracts · Apache-2.0", await read("packages/sdk/LICENSE"),
      "Zod " + zod.version + " · MIT", await read("node_modules/zod/LICENSE")].join("\n\n") + "\n"],
    ["TERMS.txt", await read("integrations/mcp/TERMS.txt")],
  ]);
  files.set("SHA256SUMS", [...files].map(([name, content]) => digest(content) + "  " + name + "\n").join(""));
  return files;
}

export async function bundle(out) {
  if (!out) throw Error("Choose a new directory");
  const location = resolve(out);
  const files = await compile();
  await mkdir(dirname(location), { recursive: true });
  await mkdir(location, { mode: 0o700 });
  for (const [name, content] of files) {
    await writeFile(join(location, name), content, { flag: "wx", mode: 0o600 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { values } = parseArgs({ options: { out: { type: "string" } } });
    await bundle(values.out);
    console.log("Offline practice server built. Verify the directory against a trusted checksum.");
  } catch {
    console.error("Practice build failed. Check the frozen install, current release pins and a new --out directory.");
    process.exitCode = 1;
  }
}
