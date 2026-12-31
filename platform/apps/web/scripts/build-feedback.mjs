// Embed the same native Accounts assets when deploying a single module.
import { build } from "esbuild";
import { readFile, mkdir, readdir, access } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const accounts = fileURLToPath(new URL("../../accounts/", import.meta.url));
const entries = ["apollo.css","account.css","account.js","identity.css","identity.js","tabs.js",
  "fonts/inter-latin-opsz.woff2","fonts/Inter-LICENSE.txt"];
// A module upload may have no Workers Assets binding. Package the public
// dependencies of both Accounts and the dashboard with the generated assets.
if (process.argv[2] === "--worker") {
  const outfile = resolve(process.argv[3]);
  await mkdir(dirname(outfile),{recursive:true});
  const types = {css:"text/css",js:"text/javascript",txt:"text/plain",woff2:"font/woff2",png:"image/png",svg:"image/svg+xml",webp:"image/webp"};
  const files = {};
  const paths = entries.map(name=>"/assets/"+name);
  paths.push("/brand-mark-96.png");
  if (process.argv.includes("--company")) {
    // Only ship the application and its public design assets. No preview entry points.
    const names = ["company.js","company.css","chart.css","poggle.png","admetos.png","inter.woff2",
      "squircle-LICENSE.txt","Bklit-LICENSE.txt","Inter-LICENSE.txt"];
    for (const [folder, ext] of [["marks",".svg"],["src",".webp"]]) {
      const entries = await readdir(resolve(accounts,"../../company",folder));
      names.push(...entries.filter(name=>name.endsWith(ext)).sort());
    }
    paths.push(...names.map(name=>"/assets/company/"+name));
  }
  for (const path of paths) {
    const ext=path.split(".").at(-1);
    const binary=["woff2","png","webp"].includes(ext);
    const data=await readFile(resolve(accounts,"public",path.slice(1)));
    if (!types[ext] || !data.length) throw new Error("Missing public asset " + path);
    files[path]=[types[ext]+(binary?"":"; charset=utf-8"),binary,data.toString(binary?"base64":"utf8")];
  }
  await build({
    stdin: { resolveDir:accounts, sourcefile:"accounts-assets.ts", loader:"ts", contents: `
      import worker from "./src/index.ts";
      export * from "./src/index.ts";
      const files = ${JSON.stringify(files)};
      export default { ...worker, fetch(request, env, ctx) {
        const path = new URL(request.url).pathname;
        if (Object.hasOwn(files,path) && ["GET","HEAD"].includes(request.method)) {
          const [mime,binary,data]=files[path];
          return new Response(request.method === "HEAD" ? null : binary ? Uint8Array.from(atob(data), ch => ch.charCodeAt(0)) : data, { headers: {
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
  await Promise.all(entries.map(name=>access(resolve(accounts,"public/assets",name))));
}
