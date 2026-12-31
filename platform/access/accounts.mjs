// Accounts owns sign-in, presentation, form destinations and session cookies.
// Poggle only offers the personal choice on its registered callback.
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

function personalPicker(url, client) {
  return !!client && url.pathname === "/select-org" &&
    url.searchParams.get("redirect_uri") === pg &&
    url.searchParams.get("client_id") === client
}

export function render(html, url, client) {
  return personalPicker(url, client) && html.includes('data-layout="auth"') ? personal(html) : html
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const response = await env.EDGE.fetch(request)
    if (request.method !== "GET" || !personalPicker(url, env.CLIENT_ID) ||
        response.status !== 200 || !response.headers.get("content-type")?.startsWith("text/html")) return response
    const headers = new Headers(response.headers)
    for (const key of ["etag", "last-modified", "content-length", "content-encoding"]) headers.delete(key)
    headers.set("cache-control", "no-store")
    return new Response(render(await response.text(), url, env.CLIENT_ID), {headers})
  },
}
