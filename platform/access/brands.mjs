// HeatRay has an Astro website and a separate Next application on the same host.
// All application traffic retains its original host, body, cookies and security policy.
const website="https://overkill-team-site.vercel.app"
const root="https://heatray.si"
const page=/^\/(?:$|(?:product|solutions|learn|legal|changelog|pricing|contact|integrations|security|about|agents)(?:\/[a-z0-9-]+)*\/?$|_astro\/[a-z0-9._-]+$|(?:[a-z0-9-]+\/)*[a-z0-9-]+\.md$|llms\.txt$)/
const access=/^\/(?:sign-in|sign-up|reset-password|forgot-password)\/?$/
const rays="M8 174 98 18h42L50 174Zm60 0L158 18h42L110 174Zm60 0 67-116 21 36-46 80Z"
const icon='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 224 224"><rect width="224" height="224" rx="50" fill="#e34b22"/><path transform="translate(18 18) scale(.84)" fill="#fff" d="'+rays+'"/></svg>'
function asset(body,type){
 return new Response(body,{headers:{"content-type":type,"cache-control":"public, max-age=300","x-content-type-options":"nosniff"}})
}
function html(r,body){
 const head=new Headers(r.headers)
 for(const k of ["content-length","content-encoding","etag","last-modified","content-md5"])head.delete(k)
 return new Response(body,{status:r.status,headers:head})
}
export async function dispatch(req,upstream=fetch){
 const u=new URL(req.url),path=u.pathname
 if(u.origin!==root||!["GET","HEAD"].includes(req.method))return upstream(req)
 if(["/brand.svg","/icon.svg","/favicon.ico"].includes(path))return asset(icon,"image/svg+xml")
 if(/^\/(?:everest|heat-ray|index\.html|(?:es|en|ru|ar)(?:\/index\.html)?)\/?$/.test(path))return Response.redirect(root+"/",308)
 if(/^\/(?:es|en|ru|ar)\/pricing\/?$/.test(path))return Response.redirect(root+"/pricing",308)
 if(/^\/teams\/?$/.test(path))return Response.redirect(root+"/product",308)
 if(/^\/logo-(?:white|black)\.png$/.test(path))return asset(icon,"image/svg+xml")
 if(page.test(path)||path==="/manifest.webmanifest"){
   // Only the public path goes to the site. Drop all app headers, cookies and query strings.
   const r=await upstream(new Request(website+path,{method:req.method,redirect:"manual"}))
   if(r.status>=300&&r.status<400&&r.headers.has("location")){
     const dest=new URL(r.headers.get("location"),website+path)
     if(dest.origin!==website)return new Response("Unavailable",{status:502})
     return Response.redirect(root+dest.pathname+dest.search,302)
   }
   if(!r.body||!r.headers.get("content-type")?.includes("text/html"))return r
   const out=html(r,(await r.text()).replaceAll('https://admetos.org','https://admetos.si'))
   out.headers.delete("set-cookie")
   return out
 }
 if(!access.test(path))return upstream(req)
 const r=await upstream(req)
 if(!r.ok||!r.body||!r.headers.get("content-type")?.includes("text/html"))return r
 const tags='<link rel="icon" href="/brand.svg" type="image/svg+xml">'
 const body=(await r.text()).replace(/<meta\b[^>]*>|<link\b[^>]*>/gi,tag=>{
   if(/^<meta/i.test(tag))return tag.replaceAll("Everest","HeatRay")
   return tag.replace('href="/chip-avatar.png"','href="/brand.svg"')
 })
 return html(r,body.replace('</head>',tags+'</head>'))
}
export default {fetch:req=>dispatch(req)}
