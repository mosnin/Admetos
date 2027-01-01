// Package the private owner snapshot and the separate, explicitly marked sample.
// Neither entry bundles a snapshot, credentials or product records.
import { execFileSync } from 'node:child_process'
import { readFileSync as read, readdirSync, writeFileSync as write, mkdirSync } from 'node:fs'
import { resolve, extname, dirname } from 'node:path'
import { gzipSync } from 'node:zlib'
const out=resolve(process.argv[2]||'owner-preview/worker/index.js')
execFileSync(process.execPath,['../apollo/build.mjs','owner'],{stdio:'inherit'})
const types={'.css':'text/css','.js':'text/javascript','.html':'text/html; charset=utf-8','.woff2':'font/woff2','.wav':'audio/wav','.txt':'text/plain','.png':'image/png'}
const assets={}
function include(name,body){
  const mime=types[extname(name)]
  if(!mime)throw Error(name)
  assets[name]=[mime,gzipSync(body,{level:9}).toString('base64')]
}
for (const name of readdirSync('preview')) {
  if (/^(?:[\w.-]+\.(?:css|js|txt)|index\.html|admetos\.png)$/.test(name))include(name,read('preview/'+name))
}
for(const folder of ['assets/orbit/owner','fonts','sounds']){
  for(const file of readdirSync('dist/owner/'+folder,{recursive:true,withFileTypes:true})){
    if(!file.isFile()||!Object.hasOwn(types,extname(file.name)))continue
    const path=resolve(file.parentPath,file.name)
    include(path.slice(resolve('dist/owner').length+1),read(path))
  }
}
include('account.html',read('example/index.html','utf8')
  .replace('<script defer data-company-preview src="example.js"></script>','')
  .replace('src="company.js"','src="/assets/orbit/owner/app.js"')
  .replace('href="company.css"','href="/assets/orbit/owner/app.css"')
  .replace('href="globals.css"','href="/assets/orbit/owner/globals.css"'))
mkdirSync(dirname(out),{recursive:true})
write(out,read('account/server.mjs','utf8').replace('/* ASSETS */ {}',()=>JSON.stringify(assets)))
console.log('Packaged',Object.keys(assets).length,'UI assets')
