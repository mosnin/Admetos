// The design source and compiled private controls stay outside the public Git history.
// Read exactly the approved commit, even when the designer has other changes checked out.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
      "packages/orbit/bencho", "packages/ui/src/components/ui/radio-group.tsx", "packages/ui/src/lib/utils.ts", "apps/orbit/src/styles/globals.css", "apps/orbit/public/fonts",
      "apps/orbit/src/components/chart-recipes/workspace.tsx", "apps/orbit/src/components/charts", "apps/orbit/src/components/shimmering-text.tsx"]);
    run("tar", ["-xf", "-", "-C", root], { input: snapshot });
  } finally {
    if (remote) rmSync(git, { recursive: true });
  }
}

exportDesign();
// The dashboard uses the SVG glyphs directly. Avoid bringing the showcase's
// separate Material UI compatibility package into the production bundle.
const icons = join(orbit, "src/icons/index.ts");
write(icons, read(icons).split("\n").filter(line => !line.includes("mui.generated")).join("\n"));

// Resolve the design workspace's aliases inside the local build snapshot.
const radio = join(root, "packages/ui/src/components/ui/radio-group.tsx");
write(radio, read(radio)
  .replace("'@orbit/core/icons'", "'../../../../orbit/src/icons/index'")
  .replace("'@/lib/utils'", "'../../lib/utils'"));

// A complex row may contain full-size file artwork, a chart or a folder.
// Keep Orbit's 16px glyph rule on ordinary controls and outside those previews.
const action = join(orbit, "src/components/ui/button.tsx");
write(action, read(action).replace("[&_svg]:size-4!", "[&:not([data-orbit-row])_svg]:size-4!"));

// The two supplied transfer primitives take a file and a percentage. Keep the
// demo, its timer, placeholder files and 5 MB limit out of the application.
const upload = join(orbit, "bencho-pro/upload-dropzone.tsx");
const folder = join(orbit, "bencho-pro/folder.tsx");
const readScope = path => JSON.parse(read(path).match(/^const orbitCss = (".*");$/m)[1]);
const scopes = [upload, folder].map(readScope);
write(upload, read(upload) + "\nexport { Page as TransferFile, Roll as TransferProgress };\n");
// Embed the original Bencho folder in a single interactive row. Its fan only
// contains the caller's authorized previews. The row owns keyboard and pointer input.
const liveFolder = read(folder)
  .replace(/const SHOTS = .*;/, "")
  .replace(/const NAMES = .*;\nconst PICS = .*;/, "")
  .replace("function Folder({", "export function Folder({\n  pictures: PICS = [],")
  .replace("color?: string;", "color?: string; pictures?: {name:string;src:string}[];")
  .replace("k / mid", "k / (mid || 1)")
  .replaceAll("<div", "<span").replaceAll("</div>", "</span>")
  .replace("<button", "<span").replace("</button>", "</span>")
  .replace(/type="button"|tabIndex=\{open \? 0 : -1\}/g, "")
  .replace(/aria-label=\{.*\}/, 'aria-hidden="true"');
write(folder, liveFolder);

// Route entered text to Admetos search. Never send a document name to a demo assistant.
const commands = join(orbit, "screens/command-menu-clean.tsx");
write(commands, read(commands)
  .replace("groups = defaultGroups,", "groups = [],")
  .replace('import { Bot as OrbitSymbolBot }', 'import { FolderOpen, Search, Bot as OrbitSymbolBot }')
  .replace(/    if \(needle\) result\.unshift\(.*;/, [
    '    if (needle) result.push({ key: "ask", id: "find", label: "Search", commands: [',
    '      { key: "ask", n: 0, id: "find-files", label: `Search Files for “${q}”`, icon: <FolderOpen size={16} /> },',
    '      ...(groups.some(g => g.commands.some(c => c.id === "/work")) ? [{ key: "work", n: 0, id: "find-work", label: `Search work for “${q}”`, icon: <Search size={16} /> }] : []),',
    '    ] });',
  ].join("\n"))
  .replace(/setRan\(\{ id: cmd\.key, label: cmd\.key === "ask".*;/, "setRan({ id: cmd.key, label: cmd.label });")
  .replace('if (cmd.key === "ask") onRun?.("ask", q);\n    else onRun?.(cmd.id);', 'onRun?.(cmd.id, q);')
  .replace('aria-label="Command"', 'aria-label="Search Admetos"')
  .replace('value={query}', 'maxLength={200} value={query}'));

const entry = join(root, "controls.ts");
write(entry, read(join(web, "scripts/controls.ts")));
// Use the workspace recipe for both Accounts activity and Files storage history.
// Keep charting out of the library entry chunk.
const trend = join(root, "trend.ts");
write(join(orbit, "screens/workspace-plots.tsx"),
  'export { WorkspaceTrend } from "../../../apps/orbit/src/components/chart-recipes/workspace";\n');
write(trend, 'export { TrendChart } from "./packages/orbit/screens/trend-chart-clean";\n');
await build({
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
  entryPoints: [entry], outfile: join(output, "controls.js"),
  bundle: true, format: "esm", packages: "external", jsx: "automatic", target: "es2022",
  legalComments: "none", logLevel: "warning",
  plugins: [{
    name: "apollo-stylex",
    setup(builder) {
      builder.onLoad({ filter: /\.tsx?$/ }, async ({path}) => {
        const code = read(path);
        const loader = path.endsWith("tsx") ? "tsx" : "ts";
        if (path.endsWith(".generated.tsx")) {
          return { contents: code.replace(/= (jiggicon|compatibleIcon)\(/g, "= /* @__PURE__ */ $1("), loader };
        }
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
const theme = globals.match(/^\s*--color-orbit-[\w-]+:[^;]+;/gm).join("\n");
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
write(join(output, "surfaces.css"), [css, ...scopes].join("\n"));
write(join(output, "controls.css"), [
  fonts, "@theme {\n"+theme+"\n}", motion, css, workspace, ...scopes,
].join("\n"));

// Type the application against the same component props that ship.
ts.createProgram([entry, trend], {
  noCheck: true, declaration: true, emitDeclarationOnly: true, rootDir: root, outDir: output,
  jsx: ts.JsxEmit.ReactJSX, moduleResolution: ts.ModuleResolutionKind.Bundler,
  module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, types: ["react"],
}).emit();
console.log("Admetos · Apollo Design " + revision.slice(0, 12));
