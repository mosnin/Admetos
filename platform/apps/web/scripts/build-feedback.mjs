// Native Accounts pages share the React app's interaction code. Build independent entry points so ordinary navigation never loads React or WebGL.
import { build } from "esbuild";
import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const web = fileURLToPath(new URL("../", import.meta.url));
const accounts = resolve(web, "../accounts");
const folder = resolve(accounts, "public/assets");
const assets = {};
if (process.argv[2] === "--worker" && process.argv.includes("--reveal") && !process.argv.includes("--company")) {
  throw Error("The Orbit reveal requires the company dashboard");
}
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

if (process.argv[2] !== "--worker" || process.argv.includes("--company")) {
  // Orbit uses the same face, swatches, login styles and display fonts as Accounts.
  const orbit = resolve(web,"src/onboarding");
  const face = await build({
    entryPoints:[resolve(orbit,"agent.tsx")],bundle:true,format:"esm",target:"es2021",minify:true,
    jsx:"automatic",write:false,legalComments:"inline",
    plugins:[{name:"production-tuning",setup(b){
      b.onResolve({filter:/^\.\/dev$/},args=>args.resolveDir.endsWith("/lib/tuning")
        ?{path:resolve(args.resolveDir,"stand-in.ts")}:undefined);
    }}],
    define:{"process.env.NODE_ENV":'"production"',"import.meta.env.DEV":"false"},
  });
  assets["orbit/agent.js"] = "/*!\n" + await source("src/onboarding/NOTICES.txt") + "\n*/\n" + face.outputFiles[0].text;
  for (const name of ["start.js","account.js","sky.js","marks.js","welcome.css","night.js","night.webp","night-still.webp"]) {
    assets["orbit/"+name] = await readFile(resolve(orbit,name));
  }
  if (process.argv.includes("--reveal")) {
    const media = process.env.ADMETOS_REVEAL_DIR;
    if (!media) throw Error("Set ADMETOS_REVEAL_DIR to the private directory containing titles.js and arrival.m4a");
    const mix = await readFile(resolve(media, "arrival.m4a"));
    const titles = await readFile(resolve(media, "titles.js"), "utf8");
    if (mix.toString("ascii",4,8)!=="ftyp" || !titles.includes("mountTitles") || /SNAPCN_API_KEY|sk_[A-Za-z0-9_-]{22}/.test(titles))
      throw Error("Check the licensed motion build and AAC mix");
    assets["orbit/arrival.m4a"] = mix;
    assets["orbit/titles.js"] = titles;
    for (const name of ["arrival.js","greeting.js","reveal.css","constellation.js","reveal.mjs"]) {
      assets["orbit/"+name] = await readFile(resolve(orbit,name));
    }
    assets["orbit/start.js"] = assets["orbit/start.js"].toString().replace("const withReveal=false", "const withReveal=true");
    assets["orbit/welcome.css"] = '@import "./reveal.css";\n' + assets["orbit/welcome.css"].toString();
  }
}

// A module upload may have no Workers Assets binding. Package the public
// dependencies of both Accounts and the dashboard with the generated assets.
if (process.argv[2] === "--worker") {
  const outfile = resolve(process.argv[3]);
  await mkdir(dirname(outfile),{recursive:true});
  const types = {mjs:"text/javascript",m4a:"audio/mp4",css:"text/css",js:"text/javascript",txt:"text/plain",woff2:"font/woff2",png:"image/png",svg:"image/svg+xml",webp:"image/webp"};
  const files = {};
  const paths = ["auth.css","base.css","console.css","auth.js","squircles.js","tabs.js",
    ...Object.keys(assets),"fonts/inter-latin-opsz.woff2","fonts/Inter-LICENSE.txt"].map(name=>"/assets/"+name);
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
    const name=path.slice(8);
    const binary=["m4a","woff2","png","webp"].includes(ext);
    const data=Object.hasOwn(assets,name) ? Buffer.from(assets[name]) : await readFile(resolve(accounts,"public",path.slice(1)));
    if (!types[ext] || !data.length) throw new Error("Missing public asset " + path);
    files[path]=[types[ext]+(binary?"":"; charset=utf-8"),binary,data.toString(binary?"base64":"utf8")];
  }
  await build({
    stdin: { resolveDir:accounts, sourcefile:"with-feedback.ts", loader:"ts", contents: `
      import { Buffer } from "node:buffer";
      import worker from "./src/index.ts";
      import { mediaResponse } from "../web/scripts/reveal/media-response.mjs";
      export * from "./src/index.ts";
      const files = ${JSON.stringify(files)};
      export default { ...worker, fetch(request, env, ctx) {
        const path = new URL(request.url).pathname;
        if (Object.hasOwn(files,path) && ["GET","HEAD"].includes(request.method)) {
          const [mime,binary,data]=files[path];
          const headers = {
            "Content-Type":mime,"Cache-Control":"public, max-age=300, must-revalidate","X-Content-Type-Options":"nosniff",
            "Cross-Origin-Resource-Policy":"same-origin","Strict-Transport-Security":"max-age=63072000; includeSubDomains"
          };
          if (mime === "audio/mp4") return mediaResponse(request,new Uint8Array(Buffer.from(data,"base64")),headers);
          return new Response(request.method === "HEAD" ? null : binary ? new Uint8Array(Buffer.from(data,"base64")) : data,{headers});
        }
        return worker.fetch(request, env, ctx);
      }};
    ` },
    bundle:true,format:"esm",platform:"node",conditions:["workerd","worker","browser"],
    external:["cloudflare:*"],minify:true,target:"es2022",outfile,
  });
} else {
  // The public host routes these to Access and the brand assets at the edge.
  // Only copy the same resources for local dev and the Accounts asset tests.
  const access = (await import("../../../access/accounts.mjs")).default;
  for (const path of ["/assets/account-v1.css","/login/admetos-v5.css","/login/admetos-prism-v5.js",
      "/login/field-v3.webp","/login/field-wide-v3.webp"]) {
    const response = await access.fetch(new Request("https://admetos.si"+path),{});
    if (!response.ok) throw Error("Access asset missing "+path);
    const file = resolve(accounts,"public",path.slice(1));
    await mkdir(dirname(file),{recursive:true});
    await writeFile(file,new Uint8Array(await response.arrayBuffer()));
  }
  await writeFile(resolve(accounts,"public/admetos-mark-96.png"),await readFile(resolve(accounts,"public/brand-mark-96.png")));
  await mkdir(resolve(folder,"orbit"),{recursive:true});
  await Promise.all(Object.entries(assets).map(([name, text]) => writeFile(resolve(folder,name),text)));
}
