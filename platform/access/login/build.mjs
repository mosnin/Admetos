import {build} from 'esbuild';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
await mkdir('dist',{recursive:true});
// The Accounts CSP requires external styles. Ship the three scoped preview
// rules in the existing login stylesheet instead of injecting a style element.
let replaced=false;
const externalCSS={name:'same-origin-player-css',setup(b){
 b.onLoad({filter:/@remotion\/player\/dist\/esm\/index\.mjs$/},async({path})=>{
  const contents=await readFile(path,'utf8');
  const stripped=contents.replace(/Internals\d*\.CSSUtils\.injectCSS\(Internals\d*\.CSSUtils\.makeDefaultPreviewCSS\([^\n]+;/,'');
  replaced=stripped!==contents;
  return {contents:stripped,loader:'js'};
 })
}};
const result=await build({entryPoints:['player.tsx'],bundle:true,platform:'browser',write:false,format:'iife',
  plugins:[externalCSS],target:['safari16','chrome109'],minify:true,legalComments:'eof',define:{'process.env.NODE_ENV':'"production"'}});
if(!replaced)throw Error('Check player CSS before publishing this version');
const js=result.outputFiles[0].text;
await writeFile('dist/orb.js',js);
const entry=await readFile('../accounts.mjs','utf8');
if(!entry.includes('/*__ORB__*/""'))throw Error('Missing Player entry');
const css=await readFile('login.css','utf8');
if(!entry.includes('/*__ORB_CSS__*/""'))throw Error('Missing Player styles');
if(!entry.includes('/*__PIXEL__*/""'))throw Error('Missing shader entry');
const background=await build({entryPoints:['shaders/background.js'],bundle:true,platform:'browser',
  loader:{'.glsl':'text'},format:'iife',write:false,target:['safari16','chrome109']});
await writeFile('dist/worker.mjs',entry
  .replace('/*__PIXEL__*/""',()=>JSON.stringify(background.outputFiles[0].text))
  .replace('/*__ORB__*/""',()=>JSON.stringify(js))
  .replace('/*__ORB_CSS__*/""',()=>JSON.stringify(css)));
console.log('Player bytes',js.length,'gzip',gzipSync(js).length);
