// Accounts owns the Apollo presentation and all sign-in forms. Keep the dedicated
// Spaces workspace selection restricted to the registered Poggle callback.
const pg="https://www.poggle.xyz/app/spaces/callback"
export function personal(html){
 // Only include choices the identity service already offered to this account.
 const ul=/<ul>((?:<li><form method="post" action="\/select-org">[\s\S]*?<\/form><\/li>)+)<\/ul>/
 const match=ul.exec(html)
 if(!match)return html
 const rows=match[1].match(/<li>[\s\S]*?<\/li>/g)||[]
 const allowed=rows.filter(row=>row.includes("<small>Personal</small>"))
 if(allowed.length!==1)return html
 return html.replace(match[0],()=>'<ul>'+allowed[0]+'</ul>').replace(/<details[^>]*><summary>Create a workspace<\/summary>[\s\S]*?<\/details>/,'').replace('<h1>Choose a workspace</h1>','<h1>Open your Spaces</h1><p>Poggle stores your private Spaces in your personal workspace.</p>')
}
export function render(html,url,client){
 if(url.pathname!=="/select-org" || !html.includes('data-layout="auth"'))return html
 const p=url.searchParams
 return client && p.get('redirect_uri')===pg && p.get('client_id')===client ? personal(html) : html
}
export default {async fetch(req,env){
 const r=await env.EDGE.fetch(req)
 const url=new URL(req.url)
 if(url.pathname!=="/select-org"||!r.ok||!r.body||!r.headers.get("content-type")?.includes("text/html"))return r
 const headers=new Headers(r.headers)
 for(const k of ["etag","last-modified","content-length","content-encoding"])headers.delete(k)
 headers.set("cache-control","private, no-store")
 return new Response(render(await r.text(),url,env.CLIENT_ID),{status:r.status,statusText:r.statusText,headers})
}}
