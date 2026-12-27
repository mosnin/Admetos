#!/usr/bin/env node
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { target } from "../render.mjs";

const source = fileURLToPath(new URL("./", import.meta.url));
const root = resolve(source, "../../..");
const text = async (...paths) => (await readFile(join(root, ...paths), "utf8")).replace(/\r\n/g, "\n");
const digest = content => createHash("sha256").update(content).digest("hex");

export async function compile(options = {}) {
  const site = target({ workspace: "workspace", base: options.base, issuer: options.issuer });
  if (new URL(site.issuer).origin !== site.issuer) throw new Error("Expected the Accounts origin");
  const anchors = { issuer: site.issuer, gatewayBase: site.url.slice(0, -"/workspace".length) };
  const result = await build({
    entryPoints: [join(source, "host.mjs")], absWorkingDir: root,
    platform: "node", target: "node22", format: "esm", bundle: true, minify: true,
    define: { __ADMETOS_SITE__: JSON.stringify(anchors) },
    logLevel: "silent", charset: "utf8", write: false, metafile: true,
  });
  const node = Object.values(result.metafile.outputs).flatMap(file => file.imports);
  if (result.outputFiles.length !== 1 || node.some(item => !item.external || !item.path.startsWith("node:"))) {
    throw new Error("Unexpected dependency in OAuth host");
  }
  const names = new Set(Object.keys(result.metafile.inputs).filter(s => s.includes("node_modules/"))
    .map(s => s.split("node_modules/").at(-1).split("/")[0]));
  const libraries = [["jose", "LICENSE.md"], ["oauth4webapi", "LICENSE.md"], ["zod", "LICENSE"]];
  if (names.size !== libraries.length || !libraries.every(([name]) => names.has(name))) {
    throw new Error("Review embedded dependency licenses");
  }
  const notices = ["Admetos SDK and contracts · Apache-2.0", await text("packages/sdk/LICENSE")];
  for (const [name, license] of libraries) {
    const folder = "packages/sdk/node_modules/" + name;
    const meta = JSON.parse(await text(folder, "package.json"));
    if (meta.license !== "MIT") throw new Error("Review dependency license");
    notices.push(name + " " + meta.version + " · MIT", await text(folder, license));
  }
  const files = new Map([
    ["admetos-stdio.mjs", result.outputFiles[0].text],
    ["README.md", (await text("integrations/mcp/stdio/README.md")).replaceAll("{{gateway}}", anchors.gatewayBase)
      .replaceAll("{{issuer}}", anchors.issuer)],
    ["NOTICES.txt", notices.join("\n\n") + "\n"],
    ["TERMS.txt", await text("integrations/mcp/TERMS.txt")],
  ]);
  files.set("SHA256SUMS", [...files].map(([name, content]) => digest(content) + "  " + name + "\n").join(""));
  return files;
}

export async function bundle({ out, ...options }) {
  if (!out) throw new Error("Choose --out with a new directory");
  const files = await compile(options);
  const location = resolve(out);
  await mkdir(dirname(location), { recursive: true });
  await mkdir(location, { mode: 0o700 });
  for (const [name, content] of files) {
    await writeFile(join(location, name), content, { flag: "wx", mode: 0o600 });
  }
  return location;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { values } = parseArgs({ options: {
      out: { type: "string" }, base: { type: "string" }, issuer: { type: "string" },
    } });
    await bundle(values);
    console.log("Standalone OAuth stdio host built. Verify the digest and both addresses before registration.");
  } catch {
    console.error("Build failed. Check the frozen install, canonical gateway and issuer, and a new --out directory.");
    process.exitCode = 1;
  }
}
