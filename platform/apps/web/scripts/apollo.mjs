// The design source and compiled private controls stay outside the public Git history.
// Read exactly the approved commit, even when the designer has other changes checked out.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { transformAsync } from "@babel/core";
import stylex from "@stylexjs/babel-plugin";
import { build } from "esbuild";
import ts from "typescript";

const revision = "00bdc7e274839dd0cff95ba7bc5956a25bcf8652";
const web = fileURLToPath(new URL("..", import.meta.url));
const root = join(web, ".apollo");
const orbit = join(root, "packages/orbit");
const output = join(root, "build");
const read = (p) => readFileSync(p, "utf8");
const write = (p, text) => writeFileSync(p, text);
const source = resolve(process.env.APOLLO_DESIGN_DIR ?? join(web, "../../../../apollo-design"));
const repository = "https://github.com/mosnin/apollo-design.git";
const run = (name, args, options) => execFileSync(name, args, { maxBuffer: 32 * 1024 * 1024, ...options });
mkdirSync(output, { recursive: true });

function exportDesign() {
  const remote = !existsSync(source);
  if (remote && process.env.APOLLO_DESIGN_DIR) throw new Error("APOLLO_DESIGN_DIR must point to the Apollo Design checkout.");
  const git = remote ? mkdtempSync(join(tmpdir(), "admetos-design-")) : source;
  try {
    if (remote) {
      run("git", ["init", "--quiet", "--bare", git]);
      run("git", ["-C", git, "fetch", "--quiet", "--depth=1", repository, revision], { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
    }
    const snapshot = run("git", ["-C", git, "archive", revision, "--",
      "packages/orbit/src", "packages/orbit/screens", "packages/orbit/bencho-pro",
      "packages/orbit/effects/issue.css", "packages/orbit/effects/LICENSE",
      "packages/orbit/bencho", "packages/ui/src", "apps/orbit/src/styles", "apps/orbit/public/fonts", "apps/orbit/public/sounds",
      "packages/oxlint-config", "apps/orbit/.oxlintrc.json", "packages/orbit/.oxlintrc.json",
      "apps/orbit/src/components/chart-recipes/workspace.tsx", "apps/orbit/src/components/charts", "apps/orbit/src/components/shimmering-text.tsx"]);
    run("tar", ["-xf", "-", "-C", root], { input: snapshot });
  } finally {
    if (remote) rmSync(git, { recursive: true });
  }
}

exportDesign();
// The private Orbit build copies the issue effect verbatim to this import path.
mkdirSync(join(orbit, ".compiled-effects"), {recursive:true});
cpSync(join(orbit, "effects"), join(orbit, ".compiled-effects"), {recursive:true});
// Only read the exported design. Package aliases and styles are resolved at build time.
for (const path of ["fonts", "sounds"]) {
  cpSync(join(root, "apps/orbit/public", path), join(web, "public", path), {recursive:true});
}
const entry = join(root, "controls.ts");
write(entry, read(join(web, "scripts/controls.ts")));
// Use the workspace recipe for both Accounts activity and Files storage history.
// Keep charting out of the library entry chunk.
const trend = join(root, "trend.ts");
write(trend, 'export { TrendChart } from "./packages/orbit/screens/trend-chart-clean";\nexport { defaultPieColors } from "./apps/orbit/src/components/charts/pie-context";\n');
await build({
  plugins: [{ name: "orbit-charts", setup(builder) {
    builder.onResolve({filter:/^\.\/workspace-plots$/}, () => ({path:join(root,"apps/orbit/src/components/chart-recipes/workspace.tsx")}));
  }}],
  entryPoints: [trend], outfile: join(output, "trend.js"),
  alias: {
    "@orbit/core": join(orbit, "src/tokens/motion.ts"),
    "@/components/charts": join(root, "apps/orbit/src/components/charts"),
    "@/lib/utils": join(root, "packages/ui/src/lib/utils.ts"),
  },
  bundle: true, format: "esm", packages: "external", jsx: "automatic", target: "es2022",
  banner: { js: "/*!\n" + read(join(root, "apps/orbit/src/components/charts/LICENSE")) + "\n*/" },
  legalComments: "inline", logLevel: "warning",
});

const rules = [];
await build({
  alias: {
    "@orbit/core/icons": join(orbit,"src/icons/index.ts"),
    "@/lib/utils": join(root,"packages/ui/src/lib/utils.ts"),
  },
  entryPoints: [entry], outfile: join(output, "controls.js"),
  bundle: true, format: "esm", packages: "external", jsx: "automatic", target: "es2022",
  legalComments: "none", logLevel: "warning",
  plugins: [{
    name: "apollo-stylex",
    setup(builder) {
      builder.onLoad({ filter: /\.tsx?$/ }, async ({path}) => {
        const code = read(path);
        const loader = path.endsWith("tsx") ? "tsx" : "ts";
        if (!code.includes("@stylexjs/stylex")) return;
        const transformed = await transformAsync(code, {
          filename: path, babelrc: false, configFile: false,
          parserOpts: { plugins: ["typescript", "jsx"] },
          plugins: [[stylex, {
            dev: false, runtimeInjection: false, treeshakeCompensation: true,
            unstable_moduleResolution: {type: "commonJS", rootDir: root},
          }]],
        });
        rules.push(...(transformed.metadata.stylex ?? []));
        return { contents: transformed.code, loader };
      });
    },
  }],
});
const globals = read(join(root, "apps/orbit/src/styles/globals.css"));
const fonts = globals.match(/@font-face\s*\{[^}]*\}/g)
  .filter(rule => /Inter|GeistMono/.test(rule)).join("\n")
  .replaceAll("/fonts/", "../apps/orbit/public/fonts/");

const motion = read(join(orbit, "src/styles/motion.css"));
const css = stylex.processStylexRules(rules, true);
// Resolve the same tokens at build time for the React dashboard and server-rendered Accounts.
// Both can paint the correct surface before their first script executes.
const themeModule = join(output, "theme.js");
await build({
  entryPoints: [join(web, "scripts/theme.ts")], outfile: themeModule, bundle: true,
  packages: "external", platform: "node", format: "esm", target: "node22",
});
const { tokens } = await import(pathToFileURL(themeModule));
const variables = Object.entries(tokens).map(([key, value]) => {
  if (!value || value.includes("undefined")) throw new Error("Missing Apollo token for " + key);
  return "  --" + key + ":" + value + ";";
}).join("\n");
const workspace = ":root {\n" + variables + "\n}";
const designVariables = css.match(/^@layer priority1\{[\s\S]*?^\}$/m)?.[0];
if (!designVariables) throw new Error("Apollo token declarations are unavailable.");
write(join(output, "theme.css"), [
  fonts.replaceAll("../apps/orbit/public/fonts/", "./"), motion, designVariables, workspace,
].join("\n"));
write(join(output, "surfaces.css"), css);
write(join(output, "controls.css"), css);

// Type the application against the same component props that ship.
ts.createProgram([entry, trend], {
  paths: {"@orbit/core/icons":[join(orbit,"src/icons/index.ts")], "@/lib/utils":[join(root,"packages/ui/src/lib/utils.ts")]},
  noCheck: true, declaration: true, emitDeclarationOnly: true, rootDir: root, outDir: output,
  jsx: ts.JsxEmit.ReactJSX, moduleResolution: ts.ModuleResolutionKind.Bundler,
  module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, types: ["react"],
}).emit();
console.log("Admetos · Apollo Design " + revision.slice(0, 12));
