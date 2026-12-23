// Only anonymous public site documents are presented here. Account screens,
// application routes, data and form submissions stay with their original services.
const sites = {
  "Overkill Teams": ["HeatRay","heatray.si"],
  "Pipes": ["Fabric1","fabric1.si"]
}
export function catalog(html) {
  const card=/<div (class="flex flex-col justify-between p-4 bg-muted gap-16 group")><div>(<h3 [^>]+>)(Overkill Teams|Pipes)(<\/h3><p [^>]+>[^<]+<\/p><\/div>)<\/div>/g
  html=html.replace(card,(_,cls,heading,original,rest)=>{
    const [name,domain]=sites[original]
    return '<a href="https://'+domain+'" '+cls+'><div>'+heading+name+rest+'<p class="text-xs font-mono text-muted-foreground">'+domain+'</p></a>'
  })
  if(!html.includes('>Poggle</h3>'))html=html.replace(/(<a href="https:\/\/stored\.to" class="flex flex-col [^>]*><div><h3 [^>]*>Stored<\/h3>[^]*?<\/a>)/,card=>card+
   card.replaceAll("stored.to","poggle.xyz").replace(">Stored</h3>",">Poggle</h3>").replace("Shared memory for agents and teams.","Organize project spaces, track plans and verify work."))
  if(!html.includes('>Poggle</a>'))html=html.replace(/<li><a href="https:\/\/stored\.to" class="hover:text-foreground">Stored<\/a><\/li>/,item=>
    item+["HeatRay","Fabric1","Poggle"].map((label,i)=>item.replace('https://stored.to','https://'+['heatray.si','fabric1.si','poggle.xyz'][i]).replace('>Stored<','>'+label+'<')).join(""))
  return html.replaceAll("href=\"https://stored.to\"","href=\"https://www.stored.to\"")
    .replaceAll(">Overkill Teams<",">HeatRay<").replaceAll(">Pipes<",">Fabric1<")
    .replace(/(<img src="\/admetos-mark-96.png"[^>]*>)Admetos<\/a>/g,(_,img)=>img.replace('alt=""','alt="Admetos"')+'</a>')
}
export default {async fetch(req,env){
  const u=new URL(req.url)
  const r=await env.EDGE.fetch(req)
  if(u.origin!=="https://admetos.si"||req.method!=="GET"||!["/","/products","/products/"].includes(u.pathname)||!r.ok||!r.body||!r.headers.get("content-type")?.includes("text/html"))return r
  const h=new Headers(r.headers)
  for(const name of ["etag","last-modified","content-length","content-encoding"])h.delete(name)
  return new Response(catalog(await r.text()),{status:r.status,headers:h})
}}
