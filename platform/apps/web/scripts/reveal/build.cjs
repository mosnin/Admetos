// Pass a private shadcn project with @snapcn/manifesto and @snapcn/word-settle installed.
// Only the bundle belongs in the preview. Never copy the registry or a credential.
const path=require('node:path'), privateRoot=path.resolve(process.argv[2])
const build=require(path.join(privateRoot,'node_modules/esbuild'))
const components=path.join(privateRoot,'components/snap-cn')
const output=path.resolve(process.argv[3])
build.build({entryPoints:[path.join(__dirname,'titles.tsx')],bundle:true,tsconfigRaw:{compilerOptions:{jsx:'react-jsx',verbatimModuleSyntax:false}},format:'esm',minify:true,jsx:'automatic',target:'es2021',
 alias:{'react':path.join(privateRoot,'node_modules/react'),'react-dom':path.join(privateRoot,'node_modules/react-dom'),'@snap':components,'@/lib/snap-cn-ui':path.join(privateRoot,'lib/snap-cn-ui/theme.ts')},
 nodePaths:[path.join(privateRoot,'node_modules')],
 plugins:[{name:'account-page',setup(b){
   b.onResolve({filter:/^remotion$/},args=>args.resolveDir===components?{path:path.join(__dirname,'screen-clock.tsx')}:undefined)
   b.onResolve({filter:/^@remotion\/google-fonts\//},()=>({path:'type',namespace:'account'}))
   b.onLoad({filter:/.*/,namespace:'account'},()=>({contents:'export const loadFont=()=>({fontFamily:"InterDisplay, sans-serif"})'}))
 }}],
 define:{'process.env.NODE_ENV':'"production"'},outfile:output}).catch(()=>process.exit(1))
