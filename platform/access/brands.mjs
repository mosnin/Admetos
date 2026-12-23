// HeatRay has an Astro website and a separate Next application on the same host.
// All application traffic retains its original host, body, cookies and security policy.
const website="https://overkill-team-site.vercel.app"
const root="https://heatray.si"
const page=/^\/(?:$|(?:product|solutions|learn|legal|changelog|pricing|contact|integrations|security|about|agents)(?:\/[a-z0-9-]+)*\/?$|_astro\/[a-z0-9._-]+$|(?:[a-z0-9-]+\/)*[a-z0-9-]+\.md$|llms\.txt$)/
const access=/^\/(?:sign-in|sign-up|reset-password|forgot-password)\/?$/
const rays="M8 174 98 18h42L50 174Zm60 0L158 18h42L110 174Zm60 0 67-116 21 36-46 80Z"
const icon='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 224 224"><rect width="224" height="224" rx="50" fill="#e34b22"/><path transform="translate(18 18) scale(.84)" fill="#fff" d="'+rays+'"/></svg>'
const css=`
.sys-auth{display:grid!important;grid-template-columns:minmax(0,1fr)!important;place-items:center;min-height:100svh!important;height:auto!important;overflow:visible!important;background:#f5f6f8!important;color:#17191d;box-sizing:border-box;padding:24px 16px}
.sys-auth .sys-auth-form{display:block!important;box-sizing:border-box;width:min(100%,476px)!important;min-height:0!important;height:auto!important;margin:0 auto!important;border:1px solid rgb(26 33 43/.1);border-radius:26px!important;padding:44px 46px 40px!important;background:white}
.sys-auth .sys-auth-art,.sys-auth .sys-auth-brand>span:not(.brand-mark),.sys-auth .sys-auth-brand .brand-mark:before,.sys-auth .sys-auth-brand .brand-mark:after{display:none!important}
.sys-auth .sys-auth-brand{display:block!important;width:32px!important;height:32px;margin:0 0 34px!important;position:static!important}
.sys-auth .sys-auth-brand .brand-mark{display:block!important;background:url(/brand.svg) center/contain no-repeat!important;mask:none!important;width:30px;height:30px}
.sys-auth .sys-auth-main,.sys-auth .sys-auth-column{margin:0!important;padding:0!important;width:100%!important;max-width:none!important;display:block!important;min-height:0!important;height:auto!important}
.sys-auth .sys-auth-foot{position:static!important;margin:28px 0 0!important}
.sys-auth .auth-step-root{min-height:0!important;height:auto!important;overflow:visible!important}
.sys-auth h1{font:580 30px/1.13 system-ui,sans-serif!important;letter-spacing:-.043em!important}
.sys-auth input{font-size:16px!important;min-height:48px}
html.dark .sys-auth{background:#101113!important;color:#f5f5f5}
html.dark .sys-auth .sys-auth-form{background:#1b1c1f;border-color:rgb(255 255 255/.12)}
@media(max-width:540px){.sys-auth{padding:0;place-items:start center;background:white!important}.sys-auth .sys-auth-form{max-width:446px;width:100%!important;border-radius:0!important;padding:clamp(32px,9svh,82px) 28px 40px!important;border:0!important;box-shadow:none!important}html.dark .sys-auth{background:#1b1c1f!important}}
`
const label=`function labelHeatRay(){
 const el=document.querySelector(".sys-auth-brand")
 if(el)el.setAttribute("aria-label","HeatRay home")
}
if(document.readyState==="complete")labelHeatRay()
else addEventListener("load",labelHeatRay,{once:true})`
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
 if(path==="/heat-auth.css")return asset(css,"text/css; charset=utf-8")
 if(path==="/heat-auth.js")return asset(label,"application/javascript; charset=utf-8")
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
   const out=html(r,(await r.text()).replaceAll('https://admetos.org','https://admetos.si')
    .replace(/<span class="\[text-box:trim-both_cap_alphabetic\]">HeatRay<\/span>/g,'<span class="sr-only">HeatRay</span>'))
   out.headers.delete("set-cookie")
   return out
 }
 if(!access.test(path))return upstream(req)
 const r=await upstream(req)
 if(!r.ok||!r.body||!r.headers.get("content-type")?.includes("text/html"))return r
 const tags='<link rel="icon" href="/brand.svg" type="image/svg+xml"><link rel="stylesheet" href="/heat-auth.css"><script defer src="/heat-auth.js"></script>'
 const body=(await r.text()).replace(/<meta\b[^>]*>|<link\b[^>]*>/gi,tag=>{
   if(/^<meta/i.test(tag))return tag.replaceAll("Everest","HeatRay")
   return tag.replace('href="/chip-avatar.png"','href="/brand.svg"')
 })
 return html(r,body.replace('</head>',tags+'</head>'))
}
export default {fetch:req=>dispatch(req)}
