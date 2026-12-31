#!/usr/bin/env node
// Build a single local HTML file for a trusted operator. Pin the gateway
// and issuer here. The page accepts a workspace slug and offline product review files.
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { decisionTopics } from "./decision-topics.mjs";
import { products, renderClients, target } from "../render.mjs";
import release from "../discovery.lock.json" with { type: "json" };

const require = createRequire(import.meta.url);
const local = path => new URL(path, import.meta.url);
const text = async path => (await readFile(path, "utf8")).replace(/\r\n/g, "\n");
const tags = value => value.replaceAll("`", "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
const hash = value => "'sha256-" + createHash("sha256").update(value).digest("base64") + "'";

// Use the same registry parser in the CLI and offline page. Carry just
// the scalar evidence it checks. Per-tool definitions and signed-case
// observations can be much larger than the reviewed guide set.
const pinsOnly = {
  name: "reviewed-guides",
  setup(api) {
    api.onLoad({ filter: /discovery\.lock\.json$/ }, args => {
      if (args.path !== fileURLToPath(local("../discovery.lock.json"))) throw Error("Unexpected guide registry");
      const { format, version } = release;
      const compact = release.products.filter(item => item.guide !== undefined).map(item => {
        const { app, ok, version, approved, callsChecked, registeredBinding, listingDigest, tools, guide } = item;
        const { size, mode, digest, reviewId } = guide;
        return { app, ok, version, approved, callsChecked, registeredBinding, listingDigest, tools,
          guide: { size, mode, digest, reviewId } };
      });
      return { loader: "json", contents: JSON.stringify({ format, version, products: compact }) };
    });
  },
};

async function references() {
  const root = "../../../docs/";
  const { format, tools } = JSON.parse(await text(local("../inventory.json")));
  const validSet = (values, valid) => Array.isArray(values) && values.length > 0 &&
    new Set(values).size === values.length && values.every(valid);
  if (format !== "admetos.mcp-inventory/v1" || !Array.isArray(tools) ||
      new Set(tools.map(t => t.name)).size !== tools.length ||
      tools.some(t => !t.name.startsWith(t.id + "_") || !t.app ||
        !["read", "write", "destructive", "external"].includes(t.effect) ||
        typeof t.readList !== "boolean" || (t.readList && t.effect !== "read") ||
        !validSet(t.audiences, a => ["admin", "owner", "member", "agent"].includes(a)) ||
        !validSet(t.scopes, s => typeof s === "string" && s.length > 0))) {
    throw Error("Regenerate the inventory from the reviewed declarations");
  }
  const overview = await text(local(root + "mcp.md"));
  const decisions = [];
  for (const [, first, last, filename, question] of overview.matchAll(/^\| \[D(\d+)–D(\d+)\]\(adr\/([a-z0-9-]+\.md)\) \| ([^|]+) \|/gm)) {
    const source = await text(local(root + "adr/" + filename));
    for (const [, number, choice, reason] of source.matchAll(/^\| D(\d+) \| ([^|]+) \| ([^|]+) \|$/gm)) {
      if (+number < +first || +number > +last) continue;
      if (+number !== decisions.length + 1) throw Error("Incomplete decision map");
      decisions.push({ id: "D" + number, adr: filename.slice(0,4), question, choice: tags(choice), reason: tags(reason) });
    }
  }
  if (!overview.includes("**" + tools.length + " tools**") || decisions.length < 1964) throw Error("Review source inventory and decisions");
  const evidence = await text(local(root + "testing/mcp-evidence.md"));
  const measurements = Array.from(evidence.split("### Installation count")[0].matchAll(/^\| ([^|]+) \| ([0-9 /]+) \| ([0-9,]+) \| ([0-9.]+) \| ([0-9.]+) \|$/gm),
    ([, name, requests, bytes, p50, p95]) => ({ name, requests, bytes, p50, p95 }));
  if (measurements.length < 9) throw Error("Review the measurements table");
  return { tools, decisions, areas: decisionTopics(decisions), measurements };
}

export async function consoleData({ base, issuer } = {}) {
  const pinned = target({ base, issuer, workspace: "sample" });
  const settings = { base: pinned.url.slice(0, -"/sample".length), issuer: pinned.issuer };
  const loaded = new Map();
  const asset = async path => {
    const bytes = await readFile(local("../" + path));
    loaded.set(path, bytes.toString(path.endsWith(".png") ? "base64" : "utf8"));
    return path.endsWith(".png") ? bytes : bytes.toString("utf8");
  };
  await renderClients({ ...settings, workspace: "sample", product: products }, asset);
  await renderClients({ ...settings, workspace: "sample", profile: "ticketed" }, asset);
  // Parallel guide reads finish in arbitrary order. Only the keys need
  // sorting, so preserve the reviewed asset bytes and keep reads concurrent.
  const assets = Object.create(null);
  for (const path of [...loaded.keys()].sort()) assets[path] = loaded.get(path);
  return { assets, settings, ...await references() };
}

async function licenses() {
  const jszip = createRequire(require.resolve("jszip/package.json"));
  const notices = [
    ["JSZip", (await text(require.resolve("jszip/LICENSE.markdown"))).split("GPL version 3")[0]],
    ["pako", await text(jszip.resolve("pako/LICENSE"))],
    ["lie", await text(jszip.resolve("lie/license.md"))],
    ["setImmediate", await text(jszip.resolve("setimmediate/LICENSE.txt"))],
    ["readable-stream", await text(jszip.resolve("readable-stream/LICENSE"))],
    ["Zod", await text(resolve(require.resolve("zod/package.json"), "../LICENSE"))],
    ["Apollo Design · Orbit, adapted for Admetos", await text(local("../../../apps/web/src/apollo/LICENSE"))],
  ];
  return notices.map(([name, body]) => name + "\n" + body.trim()).join("\n\n");
}

export async function consoleHtml(options = {}) {
  const [data, notices, zip, bundled, theme, sheet, markup] = await Promise.all([
    consoleData(options), licenses(), text(require.resolve("jszip/dist/jszip.min.js")),
    build({ entryPoints: [fileURLToPath(local("page.mjs"))], platform: "browser", format: "iife", target: "es2022",
      // The public site installs with npm, while the platform uses pnpm.
      // Resolve the same four source entries without needing workspace symlinks.
      alias: {
        "@admetos/contracts": fileURLToPath(local("../../../packages/contracts/src/index.ts")),
        "@admetos/sdk/manifest": fileURLToPath(local("../../../packages/sdk/src/manifest.ts")),
        "@admetos/sdk/ssrf": fileURLToPath(local("../../../packages/sdk/src/ssrf.ts")),
        "@admetos/sdk/mcp-wire": fileURLToPath(local("../../../packages/sdk/src/mcp-wire.ts")),
      },
      plugins: [pinsOnly], bundle: true, write: false, legalComments: "inline", minify: true, charset: "utf8" }),
    text(local("../../../apps/accounts/public/assets/apollo.css")), text(local("page.css")), text(local("index.html")),
  ]);
  const script = zip + "\n" + bundled.outputFiles[0].text;
  // Offline means no font fetch, even from the directory beside this file.
  const style = theme.replace(/@font-face\s*\{[^}]*\}/gu, "") + "\n" + sheet;
  const fields = JSON.stringify({ ...data, notices }).replaceAll("<", "\\u003c");
  if (/<\/script/i.test(script) || /<\/style/i.test(style)) throw Error("Unexpected closing tag");
  const policy = "default-src 'none'; connect-src 'none'; img-src data:; script-src " + hash(script) +
    "; style-src " + hash(style) + "; object-src 'none'; base-uri 'none'; form-action 'none'";
  return markup.replace("@@POLICY@@", () => policy).replace("@@STYLES@@", () => style)
    .replace("@@DATA@@", () => fields).replace("@@SCRIPT@@", () => script);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ strict: true, options: {
    base: { type: "string" }, issuer: { type: "string" }, out: { type: "string" },
  } });
  if (!values.out?.endsWith(".html")) throw Error("Use --out with a new .html file");
  await writeFile(values.out, await consoleHtml(values), { flag: "wx", mode: 0o600 });
  console.log("Wrote the offline client builder to " + values.out);
}
