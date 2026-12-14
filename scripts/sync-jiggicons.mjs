#!/usr/bin/env node
// Builds the Jiggicons components this app uses from jiggicons.icons.json.
//
// Public repositories may not hold the paid Jiggicons drawings (they are licensed
// to the key holder), so the output folder is gitignored and rebuilt here:
//   - with JIGGICONS_LICENSE_KEY set (hosts, CI with the secret, a maintainer's
//     machine after `npx jiggicons login`), every icon is fetched with the CLI;
//   - without a key (a fork, a contributor, offline CI), free icons come from the
//     runtime package and paid ones become a neutral placeholder of the same size,
//     so the app still builds, types and tests the same way.
// Runs before dev, build, typecheck and test. Never prints the key.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const root = process.cwd();
const manifest = JSON.parse(readFileSync(join(root, "jiggicons.icons.json"), "utf8"));
const dir = resolve(root, manifest.dir ?? "src/components/jiggicons");
const runtime = manifest.runtime ?? "jiggicons-react";
const variants = manifest.variants ?? ["outline", "solid"];
const ids = [...new Set(manifest.icons)].sort();
const pascal = (id) => id.split("-").map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join("");
const ext = manifest.typescript === false ? "js" : "tsx";

const require = createRequire(join(root, "package.json"));
const free = new Set();
try {
  const listed = require("jiggicons/icons.json");
  for (const icon of listed.icons ?? listed) free.add(icon.id);
} catch {
  // The runtime is not installed yet: every icon is treated as paid.
}

const storedKey = () => {
  const path = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "jiggicons", "config.json");
  try {
    return Boolean(JSON.parse(readFileSync(path, "utf8")).key);
  } catch {
    return false;
  }
};
const licensed = Boolean(process.env.JIGGICONS_LICENSE_KEY?.trim()) || storedKey();
const stamp = join(dir, ".jiggicons-stamp");
// `placeholder` versions the stand-in markup, so a build made before a change to it is rebuilt.
const wanted = JSON.stringify({ ids, variants, runtime, licensed, placeholder: 2 });
if (existsSync(stamp) && readFileSync(stamp, "utf8") === wanted) process.exit(0);

rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });

if (licensed) {
  const bin = join(dirname(require.resolve("jiggicons/package.json")), "bin", "jiggicons.js");
  execFileSync(
    process.execPath,
    [bin, "add", ...ids, "--dir", dir, "--variants", variants.join(","), "--overwrite", "--format", manifest.format ?? "react"],
    { stdio: ["ignore", "ignore", "inherit"], env: { NODE_USE_ENV_PROXY: "1", ...process.env } },
  );
} else if (manifest.format === "js" || manifest.format === "ts") {
  // Plain icon data for toSvg() and <jigg-icon> (pages without React).
  const dataName = (id) => { const n = pascal(id); return n.charAt(0).toLowerCase() + n.slice(1); };
  // data-icon-placeholder marks the stand-in, so a benchmark can tell a placeholder build from the real icons.
  const square = '<rect data-icon-placeholder="" x="4.75" y="4.75" width="14.5" height="14.5" rx="3.25" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.35"/>';
  const lines = ["// Placeholders: no Jiggicons licence key here. Free icons are real; paid ones are a neutral square."];
  for (const id of ids) {
    lines.push(free.has(id)
      ? `export { default as ${dataName(id)} } from "${runtime}/icons/${id}";`
      : `export const ${dataName(id)} = ${JSON.stringify({ v: 1, id, name: id, svg: { outline: { markup: square } } })};`);
  }
  writeFileSync(join(dir, `index.${manifest.format}`), lines.join("\n") + "\n");
} else {
  const lines = [
    "// Placeholders: no Jiggicons licence key here. Free icons are real; paid ones are a neutral square.",
    "/* eslint-disable */",
    `import * as Free from "${runtime}";`,
    `import { forwardRef } from "react";`,
    `import type { JiggiconComponent } from "${runtime}";`,
    "",
    "const Shape = forwardRef<SVGSVGElement, { size?: number | string; className?: string; title?: string }>(",
    "  function Placeholder({ size = 24, className, title }, ref) {",
    "    return (",
    '      <svg ref={ref} width={size} height={size} viewBox="0 0 24 24" className={className} aria-hidden={title ? undefined : true} role={title ? "img" : undefined}>',
    "        {title ? <title>{title}</title> : null}",
    '        <rect data-icon-placeholder="" x="4.75" y="4.75" width="14.5" height="14.5" rx="3.25" fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.35" />',
    "      </svg>",
    "    );",
    "  },",
    ");",
    "const Placeholder = Shape as unknown as JiggiconComponent;",
    "",
  ];
  for (const id of ids) {
    const name = pascal(id);
    lines.push(free.has(id) ? `export const ${name} = (Free as unknown as Record<string, JiggiconComponent | undefined>).${name} ?? Placeholder;` : `export const ${name}: JiggiconComponent = Placeholder;`);
  }
  writeFileSync(join(dir, `index.${ext}`), lines.join("\n") + "\n");
}
writeFileSync(stamp, wanted);
console.log(`jiggicons: ${ids.length} icons (${licensed ? "licensed" : "placeholders for paid icons"})`);
