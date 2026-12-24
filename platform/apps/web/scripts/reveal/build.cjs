// Install privately with shadcn. Build only the browser entry, never the distribution files.
const path=require('node:path'), root=path.resolve(process.argv[2])
const esbuild=require(path.join(root,'node_modules/esbuild'))
const components=path.join(root,'components/snap-cn')
const output=process.argv[3]?path.resolve(process.argv[3]):path.resolve(__dirname,'../../dist/first/titles.js')
const modules=['glow-pullback','glow-map','task-stream','ember-reveal']
const clock=path.join(__dirname,'screen-clock.tsx')
async function bundle(){
 const result=await esbuild.build({
   entryPoints:[path.join(__dirname,'titles.tsx')],bundle:true,minify:true,metafile:true,
   tsconfigRaw:{compilerOptions:{jsx:'react-jsx',verbatimModuleSyntax:false}},format:'esm',jsx:'automatic',target:'es2021',
   alias:{'react':path.join(root,'node_modules/react'),'react-dom':path.join(root,'node_modules/react-dom'),
     '@snap':components,'@/lib/snap-cn-ui':path.join(root,'lib/snap-cn-ui/fonts.ts')},
   nodePaths:[path.join(root,'node_modules')],
   plugins:[{name:'accounts',setup(b){
     b.onResolve({filter:/^remotion$/},arg=>arg.resolveDir.startsWith(components)?{path:clock}:undefined)
     b.onResolve({filter:/^@remotion\/google-fonts\//},()=>({path:'font',namespace:'accounts'}))
     b.onLoad({filter:/.*/,namespace:'accounts'},()=>({contents:'export const loadFont=()=>({fontFamily:"InterDisplay, sans-serif",waitUntilDone:()=>document.fonts.ready})'}))
   }}],define:{'process.env.NODE_ENV':'"production"'},outfile:output
 })
 const inputs=Object.values(result.metafile.outputs)[0].inputs
 for (const id of modules) {
   const entry=Object.entries(inputs).find(([p])=>{
     const file=path.resolve(p)
     return [path.join(components,id+'.tsx'),path.join(components,id,'index.tsx')].includes(file)
   })
   if(!entry?.[1]?.bytesInOutput) throw Error('Missing scene '+id)
   console.log('@snapcn/'+id,entry[1].bytesInOutput,'bytes in production bundle')
 }
}
bundle().catch(error=>{console.error(error);process.exitCode=1})
