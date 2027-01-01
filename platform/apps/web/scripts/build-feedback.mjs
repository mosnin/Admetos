// Embed the same Apollo theme, symbols and native pages as a service or a single Worker module.
import { build } from "esbuild";
import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import "./apollo.mjs";

const web = fileURLToPath(new URL("../", import.meta.url));
const accounts = resolve(web, "../accounts");
const folder = resolve(accounts, "public/assets");
const assets = {};
const source = path => readFile(resolve(web, path), "utf8");

// Server-rendered pages get the same Apollo font, palette and navigation symbols.
// Keep sign-in functional without hydration and without relaxing its script policy.
const design = await import("../.apollo/build/controls.js");
const theme = await source(".apollo/build/theme.css");
// On the Accounts origin the same original font files live with the CSS.
assets["apollo/theme.css"] = theme.replaceAll("/fonts/", "/assets/apollo/");
for (const file of await readdir(resolve(web, ".apollo/apps/orbit/public/fonts"))) {
  if (file.endsWith(".woff2")) assets["apollo/" + file] = await readFile(resolve(web, ".apollo/apps/orbit/public/fonts",file));
}
const symbols = {
  overview: "House", team: "Layers2", key: "Code", person: "User", shield: "ShieldCheck",
  files: "FolderOpen", products: "Grid2x2", agents: "Bot", approvals: "CircleCheck",
  activity: "Activity", menu: "PanelLeft", close: "X", exit: "WorkspaceLogout",
  globe: "Globe", eye: "Eye", conceal: "EyeOff", lock: "Lock", down: "ChevronDown",
};
for (const [name, component] of Object.entries(symbols)) {
  const svg = renderToStaticMarkup(createElement(design[component], { size: 18, "aria-hidden": true }));
  assets["apollo/" + name + ".svg"] = svg.includes("xmlns=") ? svg : svg.replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ');
}
assets["navigation.css"] = [
  ".ad-symbol{display:inline-flex;flex:none;width:18px;height:18px;background:currentColor;mask:center/contain no-repeat}",
  ...Object.keys(symbols).map(name => `.ad-symbol[data-symbol="${name}"]{mask-image:url(/assets/apollo/${name}.svg)}`),
].join("\n");


// A module upload may have no Workers Assets binding. Package the public
// dependencies of both Accounts and the dashboard with the generated assets.
if (process.argv[2] === "--worker") {
  const outfile = resolve(process.argv[3]);
  await mkdir(dirname(outfile),{recursive:true});
  const types = {css:"text/css",js:"text/javascript",txt:"text/plain",woff2:"font/woff2",png:"image/png",svg:"image/svg+xml",webp:"image/webp"};
  const files = {};
  const paths = ["apollo.css","account.css","account.js","identity.css","identity.js","tabs.js",
    ...Object.keys(assets),"fonts/Inter-LICENSE.txt"].map(name=>"/assets/"+name);
  paths.push("/brand-mark-96.png");
  if (process.argv.includes("--company")) {
    // Only ship the application and its public design assets. No preview entry points.
    const names = ["company.js","company.css","poggle.png","admetos.png",
      "Bklit-LICENSE.txt","Inter-LICENSE.txt","Bencho-MIT.txt"];
    for (const [folder, ext] of [["marks",".svg"]]) {
      const entries = await readdir(resolve(accounts,"../../company",folder));
      names.push(...entries.filter(name=>name.endsWith(ext)).sort());
    }
    paths.push(...names.map(name=>"/assets/company/"+name));
  }
  for (const path of paths) {
    const ext=path.split(".").at(-1);
    const name=path.slice(8);
    const binary=["woff2","png","webp"].includes(ext);
    const data=Object.hasOwn(assets,name) ? Buffer.from(assets[name]) : await readFile(resolve(accounts,"public",path.slice(1)));
    if (!types[ext] || !data.length) throw new Error("Missing public asset " + path);
    files[path]=[types[ext]+(binary?"":"; charset=utf-8"),binary,data.toString(binary?"base64":"utf8")];
  }
  await build({
    stdin: { resolveDir:accounts, sourcefile:"with-feedback.ts", loader:"ts", contents: `
      import { Buffer } from "node:buffer";
      import worker from "./src/index.ts";
      export * from "./src/index.ts";
      const files = ${JSON.stringify(files)};
      export default { ...worker, fetch(request, env, ctx) {
        const path = new URL(request.url).pathname;
        if (Object.hasOwn(files,path) && ["GET","HEAD"].includes(request.method)) {
          const [mime,binary,data]=files[path];
          return new Response(request.method === "HEAD" ? null : binary ? new Uint8Array(Buffer.from(data,"base64")) : data, { headers: {
            "Content-Type":mime,"Cache-Control":"public, max-age=300, must-revalidate","X-Content-Type-Options":"nosniff",
            "Cross-Origin-Resource-Policy":"same-origin","Strict-Transport-Security":"max-age=63072000; includeSubDomains"
          }});
        }
        return worker.fetch(request, env, ctx);
      }};
    ` },
    bundle:true,format:"esm",platform:"node",conditions:["workerd","worker","browser"],
    external:["cloudflare:*"],minify:true,target:"es2022",outfile,
  });
} else {
  await mkdir(folder,{recursive:true});
  await mkdir(resolve(folder,"apollo"), {recursive:true});
  await Promise.all(Object.entries(assets).map(([name, text]) => writeFile(resolve(folder,name),text)));
}
