import {createRequire} from "node:module";
// Build the consumer with Apollo's own installation and stylesheets.
import {resolve,dirname,join} from "node:path";
import {pathToFileURL, fileURLToPath} from "node:url";
import {readFile,writeFile,mkdir,cp,rm,symlink,realpath,lstat,unlink,readdir} from "node:fs/promises";
import {execFileSync} from "node:child_process";
process.env.NODE_ENV = "production";
const here=dirname(fileURLToPath(import.meta.url));
const root=resolve(process.env.APOLLO_DESIGN_DIR || join(here,"../../../apollo-design"));
const git=(...args)=>execFileSync("git",["-C",root,...args],{encoding:"utf8"}).trim();
if(git("rev-parse","HEAD")!=="00bdc7e274839dd0cff95ba7bc5956a25bcf8652" || git("status","--porcelain","--untracked-files=no")) throw Error("Use the pinned clean Apollo Design build checkout");
const app=join(root,"apps/orbit");
const require=createRequire(join(app,"package.json"));
const {build}=require("esbuild");
const babel=createRequire(require.resolve("@stylexjs/postcss-plugin"))("@babel/core");
const config=require("./babel.config.js");
const target=process.argv[2] || "accounts";
if (target==="lint") {
  const sources = async (dir,pattern) => (await readdir(resolve(here,'..',dir))).filter(name=>pattern.test(name)).map(name=>join(dir,name))
  execFileSync(join(root,'node_modules/.bin/oxlint'),[
    '--config',join(app,'.oxlintrc.json'),'--disable-nested-config','--deny-warnings',
    ...await sources('apollo',/\.tsx?$/),'apps/web/src',...await sources('company/src',/\.tsx$/),'company/account/view.tsx'
  ],{cwd:resolve(here,'..'),stdio:'inherit'})
  process.exit(0)
}
if (target==="typecheck") {
  const link=join(here,'node_modules/apollo-design')
  await mkdir(dirname(link),{recursive:true})
  const current=await lstat(link).catch(e=>{if(e.code!=="ENOENT") throw e})
  if(current && !current.isSymbolicLink())throw Error("Expected a link to the build checkout")
  if(current && (await realpath(link).catch(()=>null))!==await realpath(root))await unlink(link)
  if (!await lstat(link).catch(()=>null)) await symlink(root,link,"dir")
  execFileSync(process.execPath,[join(here,'../node_modules/typescript/bin/tsc'),'-p',here,'--pretty','false'],{stdio:'inherit'})
  process.exit(0)
}
const webBase=process.argv.find(arg=>arg.startsWith('--base='))?.slice(7) ?? '/'
if(!['/','/dashboard/'].includes(webBase))throw Error('Use / or /dashboard/ for the dashboard mount')
const destinations={
  accounts:"../apps/accounts/public", web:"../apps/web/dist",
  company:"../apps/accounts/public", owner:"../company/dist/owner", site:"../../public",
};
if (!Object.hasOwn(destinations,target)) throw Error("Expected accounts, company, owner, site or web");
const base=resolve(here,destinations[target]);
const dest=join(base,target==="company"?"assets":target==="site"?"_astro/orbit":"assets/orbit",target);
const entry=join(here,target+".tsx");
if (target==='web') {
  await rm(base,{recursive:true,force:true})
  await cp(join(here,'../apps/web/public'),base,{recursive:true})
  const html=await readFile(join(here,'../apps/web/index.html'),'utf8')
  await writeFile(join(base,'index.html'),html.replace(/(src|href)="\//g,'$1="'+webBase))
} else await rm(dest,{recursive:true,force:true});
await mkdir(dest,{recursive:true});
process.chdir(app);
const {default:postcssConfig}=await import(pathToFileURL(resolve("postcss.config.mjs")).href);
const postcss=require("postcss");
const plugins=Object.entries(postcssConfig.plugins).map(([name,options])=>require(name)(options));
const from=resolve("src/styles/globals.css");
{
 const result=await postcss(plugins).process(await readFile(from,"utf8"), {from,to:join(dest,"globals.css"),map:false});
 await writeFile(join(dest,"globals.css"),result.css);
 for (const folder of ["fonts","sounds"]) {
   await cp(join(app,"public",folder),join(base,folder),{recursive:true});
 }
}
const site=target==="site";
const orbit={
 name:"orbit",
 setup(b) {
   if (site) {
     const examples=["src/app/page.tsx","src/components/AppShell.tsx","src/components/Sidebar.tsx"].map(f=>resolve(f));
     b.onResolve({filter:/^@\/lib\/(registry|source-paths)$/},()=>({path:join(here,"site-registry.ts")}));
     b.onResolve({filter:/^next\/(link|navigation)$/},()=>({path:join(here,"site-links.ts")}));
     b.onLoad({filter:/\.tsx$/},async ({path})=>{
       if(!examples.includes(path))return;
       const {siteCopy}=await import(pathToFileURL(join(here,"site-copy.mjs")).href);
       const source=await readFile(path,"utf8");
       const output=babel.transformSync(source,{filename:path,babelrc:false,configFile:false,parserOpts:{plugins:["typescript","jsx"]},plugins:[siteCopy]});
       return {contents:output.code,loader:"tsx"};
     });
   }
   b.onLoad({filter:/\.[jt]sx?$/}, async ({path})=>{
     if(!path.startsWith(join(root,"packages/orbit/src/")))return;
     const source=await readFile(path,"utf8");
     if(!source.includes("@stylexjs/stylex"))return;
     const output=babel.transformSync(source,{filename:path,sourceType:"module",babelrc:false,configFile:false,parserOpts:{plugins:["typescript","jsx"]},plugins:config.plugins});
     return {contents:output.code,loader:"tsx"};
   });
 }
};
const result=await build({
 absWorkingDir:app, entryPoints:{[target==="company"?"company":"app"]:entry},outdir:dest,
 alias:{"@":resolve("src"),"@apollo":app,react:resolve("node_modules/react"),"react-dom":resolve("node_modules/react-dom")}, nodePaths:[resolve("node_modules"),join(root,"node_modules")],
 bundle:true,minify:true,splitting:true,format:"esm",treeShaking:true,platform:"browser",jsx:"automatic",
 loader:{".css":"css",".woff2":"file",".png":"file",".svg":"file"}, define:{"process.env.NODE_ENV":'"production"', "import.meta.env.DEV":"false", "import.meta.env.PROD":"true",
  "import.meta.env.MODE":'"production"', "import.meta.env.BASE_URL":JSON.stringify(webBase)},
 plugins:[orbit], target:["safari17.4","chrome123"],legalComments:"linked",metafile:true,write:false
});
// The showcase barrel also declares lazy demos. Only ship outputs reachable
// from this application, including its dynamic imports, CSS and legal notices.
const outputs = result.metafile.outputs
const used = new Set()
function include(name) {
  if(!name || used.has(name) || !outputs[name])return
  used.add(name)
  include(name+'.LEGAL.txt')
  include(outputs[name].cssBundle)
  for(const dependency of outputs[name].imports)if(!dependency.external)include(dependency.path)
}
for(const [name,meta] of Object.entries(outputs)){
  if(meta.entryPoint && resolve(app,meta.entryPoint)===entry)include(name)
}
if (!used.size)throw Error("No Apollo entry point for "+target)
const emit=new Set([...used].map(name=>resolve(app,name)))
for (const file of result.outputFiles) if(emit.has(file.path))await writeFile(file.path,file.contents)
console.log(target,used.size,"outputs")
