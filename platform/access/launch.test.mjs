import {dispatch} from './brands.mjs'
import {personal,render} from './accounts.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

test('Poggle can only offer a personal membership already presented by Admetos',()=>{
 const choice=(id,label)=>'<li><form method="post" action="/select-org"><input type="hidden" name="oauth_query" value="signed"><input type="hidden" name="organizationId" value="'+id+'"><button type="submit">'+label+'</button></form></li>'
 const org=choice("company","Company"),user=choice("me","User <small>Personal</small>")
 const html='<h1>Choose a workspace</h1><ul>'+org+user+'</ul>'
 assert.ok(personal(html).includes(user));assert.ok(!personal(html).includes(org))
 assert.equal(personal(org),org)
 const other='<body data-layout="auth">'+html
 assert.equal(render(other,new URL('https://admetos.si/select-org?client_id=o'),'x'),other)
})
test('public site uses the new identity and never sends credentials to marketing',async()=>{
 let sent
 const r=await dispatch(new Request('https://heatray.si/?private=true',{headers:{cookie:'test',authorization:'example'}}),req=>{
   sent=req;return new Response('<title>HeatRay</title><a href="/sign-up">Get started</a>',{headers:{'content-type':'text/html'}})
 })
 assert.equal(sent.url,'https://overkill-team-site.vercel.app/')
 assert.equal(sent.headers.has('cookie')||sent.headers.has('authorization'),false)
 assert.equal(await r.text(),'<title>HeatRay</title><a href="/sign-up">Get started</a>')
})
test('callbacks, API, private pages and post bodies pass through unchanged',async()=>{
 for(const p of ['api/health','api/auth/callback','dashboard','editor','login','sign-in']){
 const req=new Request("https://heatray.si/"+p,p.includes("sign-in")?{method:"POST",body:"form"}:{})
 const r=await dispatch(req,q=>{assert.equal(req,q);return new Response("original")})
 assert.equal(await r.text(),"original")
 }
})
test('the account page keeps its forms and client data intact',async()=>{
 const content='<body><form action="/sign-in"><input name="email"></form><script>const id="Everest"</script></body>'
 const r=await dispatch(new Request('https://heatray.si/sign-in'),()=>new Response('<head></head>'+content,{headers:{'content-type':'text/html','cache-control':'private, no-store'}}))
 const html=await r.text()
 assert.ok(html.endsWith(content)&&html.includes('heat-auth.css'))
 assert.equal(r.headers.get('cache-control'),'private, no-store')
 const js=await dispatch(new Request('https://heatray.si/heat-auth.js'))
 const script=await js.text();assert.doesNotThrow(()=>new Function(script))
})

test("all visits use the site even with stale application cookies or client navigation headers",async()=>{
 for(const headers of [{cookie:'mode=mobile'},{rsc:'1'},{accept:'text/x-component'},{}]){
 const r=await dispatch(new Request("https://heatray.si/?_rsc=l",{headers}),q=>{
   assert.equal(q.url,"https://overkill-team-site.vercel.app/")
   assert.deepEqual([...q.headers],[])
   return new Response("HeatRay")
 })
 assert.equal(await r.text(),"HeatRay")
 }
})
test("retired application homepages never reach Next",async()=>{
 for(const path of ["/en","/es/","/ar","/ru","/everest","/heat-ray","/index.html"]){
 const r=await dispatch(new Request("https://heatray.si"+path),()=>assert.fail("old origin requested"))
 assert.equal(r.status,308);assert.equal(r.headers.get("location"),"https://heatray.si/")
 }
})
test("one accessible mark without an adjacent wordmark",()=>{
 const src='<body data-layout="auth"><a class="ac-brand" href="/"><img alt="">Admetos</a><main><h1>Welcome to Admetos</h1></main>'
 const html=render(src,new URL("https://admetos.si/login"),"x")
 assert.ok(html.includes('aria-label="Admetos"')&&!html.includes('>Admetos</a>'))
})
import {catalog} from './catalog.mjs'
test('the public catalog links the current apps and keeps a single accessible logo',()=>{
 const card='<div class="flex flex-col justify-between p-4 bg-muted gap-16 group"><div><h3 class="title">Overkill Teams</h3><p class="copy">Team workspace.</p></div></div>'
 const out=catalog(card+card.replace('Overkill Teams','Pipes')+'<a href="/"><img src="/admetos-mark-96.png" alt="">Admetos</a>')
 for(const host of ['heatray.si','fabric1.si'])assert.ok(out.includes('href="https://'+host+'"'))
 assert.ok(out.includes('alt="Admetos"'))
 assert.doesNotMatch(out,/Overkill Teams|>Pipes<|>Admetos<\/a>/)
 assert.equal(catalog(out),out)
})
test('HeatRay account previews and icons use its current brand and preserve scripts',async()=>{
 const res=await dispatch(new Request("https://heatray.si/sign-in"),()=>new Response('<head><meta name="apple-mobile-web-app-title" content="Everest"/><link rel="icon" href="/chip-avatar.png"/></head><script>const app="Everest"</script>',{headers:{'content-type':'text/html'}}))
 const body=await res.text()
 assert.match(body,/content="HeatRay"/)
 assert.match(body,/icon" href="\/brand.svg"/)
 assert.match(body,/const app="Everest"/)
})
