// Native Accounts pages share the React app's interaction code. Build independent entry points so ordinary navigation never loads React or WebGL.
import { build } from "esbuild";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const web = fileURLToPath(new URL("../", import.meta.url));
const accounts = resolve(web, "../accounts");
const folder = resolve(accounts, "public/assets");
const assets = {};
const source = path => readFile(resolve(web, path), "utf8");
for (const [name, entry, licenses] of [
  ["floor","floor-entry.ts",[]],
  ["feedback","accounts.ts",["web-haptics"]],
  ["signup-wave","wave.tsx",["distortion-waves","react","react-dom"]],
]) {
  const notices = await Promise.all(licenses.map(pkg => source("node_modules/"+pkg+"/LICENSE")));
  const result = await build({
    entryPoints: [resolve(web, "src/lib/feedback",entry)], bundle:true, format:name==="floor" ? "iife" : "esm", target:"es2022",
    minify:true, legalComments:"inline", jsx:"automatic", write:false,
    banner: {js:"/*!\n" + notices.join("\n") + "\n*/"},
    define: {"process.env.NODE_ENV":'"production"'},
  });
  assets[name+".js"] = result.outputFiles[0].text;
}
assets["progressive-blur.css"] = await source("src/styles/progressive-blur.css");
assets["navigation.css"] = await readFile(resolve(accounts,"src/navigation.css"),"utf8");
assets["floor.css"] = await source("src/lib/feedback/floor.css");
assets["feedback.css"] = await source("src/lib/feedback/accounts.css");

// Wrangler ships public/ by default. Existing asset manifests can instead be
// retained when deploying a single Worker module with the same asset routes.
if (process.argv[2] === "--worker") {
  const outfile = resolve(process.argv[3]);
  await mkdir(dirname(outfile),{recursive:true});
  await build({
    stdin: { resolveDir:accounts, sourcefile:"with-feedback.ts", loader:"ts", contents: `
      import worker from "./src/index.ts";
      export * from "./src/index.ts";
      const files = ${JSON.stringify(assets)};
      export default { ...worker, fetch(request, env, ctx) {
        const path = new URL(request.url).pathname;
        const file = path.slice(8);
        if (path.startsWith("/assets/") && Object.hasOwn(files,file) && ["GET","HEAD"].includes(request.method)) {
          return new Response(request.method === "HEAD" ? null : files[file], { headers: {
            "Content-Type": (file.endsWith(".js") ? "text/javascript" : "text/css") + "; charset=utf-8",
            "Cache-Control":"public, max-age=300", "X-Content-Type-Options":"nosniff"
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
  await Promise.all(Object.entries(assets).map(([name, text]) => writeFile(resolve(folder,name),text)));
}
