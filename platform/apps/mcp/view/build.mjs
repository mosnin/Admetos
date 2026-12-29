// Bind one self-contained, auditable page to a new URI on every edit.
// All bytes are fixed before deployment. No per-request interpolation.
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
const local = name => new URL(name, import.meta.url);
const file = local("../src/search-view.json");
const read = async name => (await readFile(local(name), "utf8")).replaceAll("\r\n", "\n");
const template = await read("search.html");
const root = fileURLToPath(local("../../../"));
const programBuild = await build({
  absWorkingDir: root, entryPoints: ["apps/mcp/view/search.js"], bundle: true, write: false,
  format: "iife", target: "es2022", charset: "utf8", minify: true, metafile: true,
  legalComments: "none", logLevel: "silent",
});
// The artifact may contain only first-party, build-time sources. A new
// import requires explicit review here, even if it would tree shake away.
const sources = ["apps/mcp/view/search.js", "apps/mcp/src/view-tickets.ts", "packages/contracts/src/credential-prefixes.ts"];
const inputs = Object.keys(programBuild.metafile.inputs).map(p => p.replaceAll("\\", "/"));
if (inputs.length !== sources.length || inputs.some(p => !sources.includes(p)) ||
    programBuild.outputFiles.length !== 1 || Object.values(programBuild.metafile.outputs).some(o => o.imports.length))
  throw Error("Unexpected MCP App dependency.");
const program = programBuild.outputFiles[0].text;
const styles = template.match(/<style>([^]*?)<\/style>/)?.[1];
if (!styles || /<\/script/i.test(program) || (template.match(/<script/gi)?.length !== 1) ||
    (template.match(/<style/gi)?.length !== 1)) throw Error("Expected one inline script and style.");
const hash = (text, format) => createHash("sha256").update(text).digest(format);
const policy = [
  "default-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-src 'none'", "connect-src 'none'",
  "script-src 'sha256-" + hash(program, "base64") + "'", "style-src 'sha256-" + hash(styles, "base64") + "'",
].join("; ");
const text = template.replace("{{policy}}", () => policy).replace("{{program}}", () => program);
const size = Buffer.byteLength(text, "utf8");
if (size > 24 * 1024 || !text.includes(program) || !text.includes(policy)) throw Error("Invalid view or exceeds 24 KiB.");
const uri = "ui://admetos/search-" + hash(text, "hex").slice(0, 32) + ".html";
const artifact = JSON.stringify({ uri, text }, null, 2) + "\n";
if (process.argv.length === 3 && process.argv[2] === "--write") {
  await writeFile(file, artifact);
} else if (process.argv.length !== 2 || artifact !== await readFile(file, "utf8")) {
  throw Error("Run pnpm mcp:view and review the regenerated MCP App.");
}
console.log("Checked " + uri + " (" + size + " bytes).");
