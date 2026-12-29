#!/usr/bin/env node
// Node 22+, no dependency installation or network needed.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

import { renderClients } from "./render.mjs";
import { includePrivateGuides } from "./client-guides.mjs";
export { version, skills, target } from "./render.mjs";

export async function render(options) {
  const input = { ...options };
  const files = await renderClients(input, file => readFile(new URL(file, import.meta.url), file.endsWith(".png") ? undefined : "utf8"));
  return includePrivateGuides(files, input);
}

export async function build(options) {
  if (!options.out) throw new Error("Choose --out with a new directory");
  const root = resolve(options.out);
  const files = await render(options);
  await mkdir(dirname(root), { recursive: true });
  await mkdir(root, { mode: 0o700 }); // Never merge into an existing bundle.
  for (const [name, contents] of files) {
    const file = join(root, name);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(file, contents, { flag: "wx", mode: 0o600 });
  }
  return root;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { values, tokens } = parseArgs({ strict: true, tokens: true, options: {
      guides: { type: "string" }, "expect-guides": { type: "string" },
      product: { type: "string", multiple: true }, profile: { type: "string" },
      workspace: { type: "string" }, out: { type: "string" }, base: { type: "string" },
      issuer: { type: "string" }, surface: { type: "string" }, help: { type: "boolean" },
    } });
    const single = tokens.filter(t => t.kind === "option" && t.name !== "product").map(t => t.name);
    if (new Set(single).size !== single.length) throw new Error("Choose each build option once.");
    if (values.help) console.log("node build.mjs --workspace <slug> --out <new-directory> [--base <https-url>] [--issuer <https-url>] [--surface core|all] [--profile standard|ticketed] [--product drive] [--product ...] [--guides FILE --expect-guides sha256:...]");
    else console.log("Wrote Admetos clients to " + await build(values));
  } catch (error) {
    console.error(error.code === "EEXIST" ? "Destination already exists. Choose a new directory." :
      error.code ? "Build failed. Check command flags and filesystem access." : error.message);
    process.exitCode = 1;
  }
}
